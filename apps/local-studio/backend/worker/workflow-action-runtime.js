import { createLocalStudioPluginRuntime, loadPluginRegistry } from './plugin-registry.js';
import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants } from './account-policy.js';
import { workflowMembership, canRunWorkflow } from './workflow-account.js';
import { resolvePluginDispatchTarget } from '@inneranimalmedia/agentsam-sdk/plugins';

const RISK_RANK = Object.freeze({ low: 0, medium: 1, high: 2, critical: 3 });
const BLOCKED_HEALTH = new Set(['degraded', 'unhealthy', 'unreachable', 'auth_error', 'disabled']);

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function parseJson(value, fallback) {
  try { return JSON.parse(String(value ?? '')); } catch { return fallback; }
}

function parseStringArray(value) {
  const parsed = Array.isArray(value) ? value : parseJson(value, []);
  return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [];
}

function highestRisk(...values) {
  return values.map(value => clean(value).toLowerCase()).filter(value => Object.hasOwn(RISK_RANK, value))
    .sort((a, b) => RISK_RANK[b] - RISK_RANK[a])[0] || 'low';
}

function pluginOwner(plugins, tool) {
  const candidates = (plugins || []).filter(row => row.plugin_key === tool.plugin_key && row.is_enabled === 1);
  return candidates.find(row => row.installation_key === 'catalog-v1')
    || candidates.find(row => row.setup_status === 'connected')
    || candidates[0]
    || null;
}

function pluginReady(plugin) {
  if (!plugin || plugin.is_enabled !== 1 || BLOCKED_HEALTH.has(clean(plugin.health_status))) return false;
  const status = clean(plugin.setup_status);
  const auth = clean(plugin.auth_type);
  if (auth === 'oauth') return status === 'connected';
  if (['api_key_secret', 'bearer_secret', 'api_key', 'secret'].includes(auth)) {
    return Boolean(plugin.secret_ref) || ['configured', 'connected'].includes(status);
  }
  return ['configured', 'connected'].includes(status);
}

function supportsLocalStudioDispatch(tool, plugin) {
  if (!plugin || !tool?.plugin_key) return false;
  const target = resolvePluginDispatchTarget({
    ...tool,
    plugin_transport: plugin.transport,
    plugin_kind: plugin.plugin_kind,
  });
  if (target === 'mcp') {
    return (plugin.installation_key === 'catalog-v1' && plugin.plugin_kind === 'mcp' && plugin.auth_type === 'oauth')
      || plugin.plugin_key === 'cloudflare-api-runtime';
  }
  if (target === 'plugin' || target === 'codemode') {
    return plugin.plugin_key === 'cloudflare-api-runtime';
  }
  if (target === 'native' || target === 'internal') {
    return tool.handler_key === 'completeful'
      || tool.handler_key === 'primetech_procedure'
      || tool.handler_key === 'vectorize'
      || tool.handler_config?.executor === 'vectorize';
  }
  return false;
}

async function loadActionRegistry(env, accountId, loadRegistry = loadPluginRegistry) {
  if (!env?.DB?.prepare || !accountId) throw new Error('Workflow tool registry is unavailable.');
  const registry = await loadRegistry(env, accountId);
  if (!registry?.toolsVerified) throw new Error('The installed AgentSam tool registry could not be verified.');
  const tools = (registry.tools || []).filter(tool => tool?.id && tool?.tool_key
    && Number(tool.is_active) === 1 && Number(tool.is_degraded || 0) === 0);
  const plugins = registry.plugins || [];
  const ids = tools.map(tool => tool.id);
  const mappings = [];
  for (let offset = 0; offset < ids.length; offset += 60) {
    const batch = ids.slice(offset, offset + 60);
    if (!batch.length) continue;
    const placeholders = batch.map(() => '?').join(',');
    const sql = 'SELECT m.tool_id,m.capability_key,m.requirement_type,m.is_primary,m.operations_json,' +
      'c.domain,c.verb,c.description,c.is_mutating,c.is_active AS capability_active,' +
      'p.risk_level AS policy_risk_level,p.requires_approval AS policy_requires_approval,' +
      'p.requires_confirmation AS policy_requires_confirmation,p.connector_access_class AS policy_connector_access_class,' +
      'p.dispatch_target AS policy_dispatch_target ' +
      'FROM agentsam_tool_capabilities m ' +
      'JOIN agentsam_capabilities c ON c.capability_key=m.capability_key ' +
      'LEFT JOIN agentsam_tool_policy p ON p.tool_id=m.tool_id ' +
      'WHERE m.tool_id IN (' + placeholders + ") AND m.requirement_type='required'";
    const result = await env.DB.prepare(sql).bind(...batch).all();
    mappings.push(...(result.results || []));
  }
  const policy = await accountPolicyFor(env.DB, accountId);
  const grantResult = await env.DB.prepare(
    "SELECT tool_key,is_allowed,preference,agent_id,requires_approval,max_calls_per_day,risk_level_override FROM agentsam_mcp_allowlist WHERE user_id=? AND workspace_id=''",
  ).bind(accountId).all();
  const grantsByTool = new Map();
  for (const grant of grantResult.results || []) {
    const list = grantsByTool.get(grant.tool_key) || [];
    list.push(grant);
    grantsByTool.set(grant.tool_key, list);
  }
  const mappingsByTool = new Map();
  for (const mapping of mappings) {
    const list = mappingsByTool.get(mapping.tool_id) || [];
    list.push(mapping);
    mappingsByTool.set(mapping.tool_id, list);
  }
  return { tools, plugins, policy, grantsByTool, mappings, mappingsByTool };
}

function effectiveTool(tool, mapping, plugin) {
  const policyRisk = mapping?.policy_risk_level;
  const accessClass = mapping?.policy_connector_access_class === 'write' || tool.connector_access_class === 'write'
    ? 'write' : 'read';
  return {
    ...tool,
    plugin_kind: plugin?.plugin_kind || tool.plugin_kind,
    plugin_transport: plugin?.transport || tool.plugin_transport,
    risk_level: highestRisk(tool.risk_level, policyRisk),
    requires_approval: Boolean(Number(tool.requires_approval) || Number(mapping?.policy_requires_approval)),
    requires_confirmation: Boolean(Number(tool.requires_confirmation) || Number(mapping?.policy_requires_confirmation)),
    connector_access_class: accessClass,
  };
}

function actionAvailability(registry, tool, mapping) {
  const plugin = pluginOwner(registry.plugins, tool);
  if (!mapping || Number(mapping.capability_active) !== 1) return { ready: false, reason: 'No active required capability is registered for this tool.', plugin };
  if (!plugin) return { ready: false, reason: 'The owning plugin is not installed and enabled for this account.', plugin: null };
  if (!supportsLocalStudioDispatch(tool, plugin)) return { ready: false, reason: 'This registered tool does not yet have a Local Studio execution adapter.', plugin };
  if (!pluginReady(plugin)) return { ready: false, reason: 'Connect and verify the owning plugin before using this action.', plugin };
  const effective = effectiveTool(tool, mapping, plugin);
  const grants = registry.grantsByTool.get(tool.tool_key) || [];
  const decision = evaluateAccountToolPolicy(registry.policy, effective, grants);
  if (!decision.allowed) return { ready: false, reason: 'The account tool policy blocks this tool or its required provider lane.', plugin, effective, decision };
  if (!mapping.policy_risk_level) return { ready: false, reason: 'The registered tool has no persisted tool policy.', plugin, effective, decision };
  return { ready: true, reason: '', plugin, effective, decision };
}

function primaryMapping(rows = []) {
  return [...rows].sort((a, b) => Number(b.is_primary) - Number(a.is_primary))[0] || null;
}

function validateOperation(tool, mapping, operation) {
  if (!operation) return;
  const allowed = parseStringArray(mapping.operations_json);
  if (allowed.length ? !allowed.includes(operation) : ![tool.tool_key, tool.handler_key].includes(operation)) {
    throw new Error('The requested operation is not registered for this tool capability.');
  }
}

function readPath(value, rawPath) {
  const path = clean(rawPath).replace(/^\$\.?/, '');
  if (!path || path.split('.').some(part => !/^[A-Za-z0-9_-]{1,80}$/.test(part))) return undefined;
  return path.split('.').reduce((current, key) => current && typeof current === 'object' ? current[key] : undefined, value);
}

export function workflowActionResourceContext(node, args) {
  const config = node.config || {};
  const resourceType = clean(config.resource_type);
  const idPath = clean(config.resource_id_path);
  const revisionPath = clean(config.resource_revision_path);
  if (!resourceType && (idPath || revisionPath)) throw new Error('Choose a resource type before adding resource paths.');
  if (resourceType && !idPath) throw new Error('A resource ID path is required when a resource type is set.');
  if (!resourceType) return null;
  const resourceId = readPath(args, idPath);
  if (!['string', 'number'].includes(typeof resourceId) || !String(resourceId).trim()) {
    throw new Error('The action input did not contain the configured resource ID.');
  }
  const resourceRevision = revisionPath ? readPath(args, revisionPath) : null;
  if (revisionPath && !['string', 'number'].includes(typeof resourceRevision)) {
    throw new Error('The action input did not contain the configured resource revision.');
  }
  return { type: resourceType, id: String(resourceId), revision: resourceRevision == null ? null : String(resourceRevision) };
}

async function authorizeToolRecord(db, accountId, tool, capabilityKey, operation) {
  const sql = 'SELECT t.id,t.tool_key,t.account_id,t.is_global,t.is_active,t.is_degraded,t.risk_level,t.requires_approval,' +
    't.requires_confirmation,t.connector_access_class,t.plugin_key,' +
    'm.capability_key,m.operations_json,m.is_primary,' +
    'c.domain,c.verb,c.description,c.is_mutating,c.is_active AS capability_active,' +
    'p.risk_level AS policy_risk_level,p.requires_approval AS policy_requires_approval,' +
    'p.requires_confirmation AS policy_requires_confirmation,p.connector_access_class AS policy_connector_access_class ' +
    'FROM agentsam_tools t ' +
    "JOIN agentsam_tool_capabilities m ON m.tool_id=t.id AND m.capability_key=? AND m.requirement_type='required' " +
    'JOIN agentsam_capabilities c ON c.capability_key=m.capability_key ' +
    'LEFT JOIN agentsam_tool_policy p ON p.tool_id=t.id ' +
    'WHERE t.id=? AND t.is_active=1 AND t.is_degraded=0 ' +
    'AND (t.account_id=? OR (t.account_id IS NULL AND t.is_global=1)) AND c.is_active=1 LIMIT 1';
  const row = await db.prepare(sql).bind(capabilityKey, tool.id, accountId).first();
  if (!row) throw new Error('The tool, capability, or account ownership changed after this workflow was published.');
  if (!row.policy_risk_level) throw new Error('The registered tool has no persisted tool policy.');
  const allowed = parseStringArray(row.operations_json);
  if (operation && (allowed.length ? !allowed.includes(operation) : ![tool.tool_key, tool.handler_key].includes(operation))) {
    throw new Error('The requested operation is no longer registered for this capability.');
  }
  const plugin = { plugin_kind: tool.plugin_kind, transport: tool.plugin_transport };
  const currentTool = effectiveTool({ ...tool, ...row }, {
    policy_risk_level: row.policy_risk_level,
    policy_requires_approval: row.policy_requires_approval,
    policy_requires_confirmation: row.policy_requires_confirmation,
    policy_connector_access_class: row.policy_connector_access_class,
  }, plugin);
  const [policy, grants] = await Promise.all([
    accountPolicyFor(db, accountId),
    getAccountToolGrants(db, accountId, tool.tool_key),
  ]);
  const decision = evaluateAccountToolPolicy(policy, currentTool, grants);
  if (!decision.allowed) throw new Error('The account tool policy no longer authorizes this action.');
  return {
    row,
    tool: currentTool,
    capability: { key: row.capability_key, isMutating: Number(row.is_mutating) === 1, domain: row.domain, verb: row.verb },
    decision,
    requiresApproval: Boolean(currentTool.requires_approval || currentTool.requires_confirmation
      || Number(row.is_mutating) === 1 || currentTool.connector_access_class === 'write' || decision.needsApproval),
  };
}

export async function listWorkflowActionCatalog(env, accountId, options = {}) {
  const registry = await loadActionRegistry(env, accountId, options.loadPluginRegistry || loadPluginRegistry);
  const toolOptions = registry.tools.map(tool => {
    const mappings = registry.mappingsByTool.get(tool.id) || [];
    const mapping = primaryMapping(mappings.filter(item => Number(item.capability_active) === 1));
    const state = actionAvailability(registry, tool, mapping);
    const effective = state.effective || effectiveTool(tool, mapping, state.plugin);
    return {
      id: tool.id,
      label: tool.display_name || tool.tool_key,
      description: tool.description || '',
      ready: state.ready,
      availabilityReason: state.reason || undefined,
      capabilityKey: mapping?.capability_key || tool.capability_key || null,
      operations: parseStringArray(mapping?.operations_json),
      toolKey: tool.tool_key,
      handlerType: tool.handler_type || null,
      dispatchTarget: state.plugin ? resolvePluginDispatchTarget({ ...tool, plugin_transport: state.plugin.transport, plugin_kind: state.plugin.plugin_kind }) : tool.dispatch_target || null,
      riskLevel: effective.risk_level,
      requiresApproval: Boolean(effective.requires_approval || effective.requires_confirmation
        || Number(mapping?.is_mutating) === 1 || effective.connector_access_class === 'write' || state.decision?.needsApproval),
    };
  });
  const byCapability = new Map();
  for (const mapping of registry.mappings) {
    if (Number(mapping.capability_active) !== 1) continue;
    const tool = registry.tools.find(item => item.id === mapping.tool_id);
    if (!tool) continue;
    const state = actionAvailability(registry, tool, mapping);
    const current = byCapability.get(mapping.capability_key) || {
      key: mapping.capability_key,
      label: mapping.domain + '.' + mapping.verb,
      description: mapping.description || '',
      ready: false,
      toolCount: 0,
      isMutating: Number(mapping.is_mutating) === 1,
      operations: [],
    };
    if (state.ready) current.toolCount += 1;
    current.ready ||= state.ready;
    current.operations = [...new Set([...current.operations, ...parseStringArray(mapping.operations_json)])].sort();
    byCapability.set(mapping.capability_key, current);
  }
  return { available: true, tools: toolOptions, capabilities: [...byCapability.values()].sort((a,b)=>a.label.localeCompare(b.label)) };
}

export async function resolveWorkflowAction(env, accountId, node, options = {}) {
  if (node?.kind !== 'action') throw new Error('A workflow action node is required.');
  const registry = await loadActionRegistry(env, accountId, options.loadPluginRegistry || loadPluginRegistry);
  let operation = clean(node.config?.authorized_operation || node.config?.operation);
  let tool;
  let mapping;
  if (node.resolutionMode === 'pinned') {
    tool = registry.tools.find(item => item.id === node.pinnedToolId);
    if (!tool) throw new Error('The pinned tool is no longer installed for this account.');
    const rows = registry.mappingsByTool.get(tool.id) || [];
    mapping = rows.find(item => item.capability_key === node.capabilityKey && Number(item.capability_active) === 1) || (!node.capabilityKey ? primaryMapping(rows.filter(item => Number(item.capability_active) === 1)) : null);
  } else if (node.resolutionMode === 'routed') {
    if (!node.capabilityKey) throw new Error('Choose a registered capability for this action.');
    const candidates = registry.tools.flatMap(candidate => (registry.mappingsByTool.get(candidate.id) || [])
      .filter(item => item.capability_key === node.capabilityKey)
      .map(item => ({ tool: candidate, mapping: item })));
    const filtered = candidates.filter(candidate => {
      try {
        validateOperation(candidate.tool, candidate.mapping, operation);
        return actionAvailability(registry, candidate.tool, candidate.mapping).ready;
      } catch { return false; }
    });
    if (filtered.length !== 1) {
      throw new Error(filtered.length
        ? 'This capability resolves to multiple registered tools. Pin a specific tool or provide an exact authorized operation.'
        : 'No installed and executable tool currently provides this capability.');
    }
    ({ tool, mapping } = filtered[0]);
  } else {
    throw new Error('Choose routed capability or pinned tool resolution.');
  }
  if (!mapping) throw new Error('The selected tool is not mapped to the selected active capability.');
  const registeredOperations = parseStringArray(mapping.operations_json);
  if (!operation && registeredOperations.length === 1) operation = registeredOperations[0];
  if (!operation && registeredOperations.length > 1) throw new Error('Choose one of the registered operations for this capability.');
  validateOperation(tool, mapping, operation);
  const state = actionAvailability(registry, tool, mapping);
  if (!state.ready) throw new Error(state.reason || 'The selected tool is not ready to execute.');
  const auth = await authorizeToolRecord(env.DB, accountId, tool, mapping.capability_key, operation);
  return {
    tool,
    inputSchema: typeof tool.input_schema === 'string' ? parseJson(tool.input_schema, {}) : tool.input_schema || {},
    outputSchema: typeof tool.output_schema === 'string' ? parseJson(tool.output_schema, {}) : tool.output_schema || {},
    mapping,
    plugin: state.plugin,
    effectiveTool: auth.tool,
    capability: auth.capability,
    decision: auth.decision,
    operation: operation || null,
    requiresApproval: Boolean(node.config?.requires_approval === true || auth.requiresApproval),
  };
}

export function workflowActionApprovalBinding(node, resolved, args, revision) {
  const resource = workflowActionResourceContext(node, args);
  return {
    targetNodeKey: node.nodeKey,
    toolId: resolved.tool.id,
    toolKey: resolved.tool.tool_key,
    capabilityKey: resolved.mapping.capability_key,
    authorizedOperation: resolved.operation || null,
    resourceType: resource?.type || null,
    resourceId: resource?.id || null,
    resourceRevision: resource?.revision || null,
    riskLevel: resolved.effectiveTool.risk_level || 'medium',
    revision: Number(revision),
  };
}

export function approvalMatchesWorkflowAction(approval, node, resolved, args, revision) {
  if (!approval || approval.decision !== 'approved' || approval.targetNodeKey !== node.nodeKey
      || Number(approval.revision) !== Number(revision) || approval.toolId !== resolved.tool.id
      || approval.capabilityKey !== resolved.mapping.capability_key
      || (approval.authorizedOperation || null) !== (resolved.operation || null)) return false;
  const resource = workflowActionResourceContext(node, args);
  return (approval.resourceType || null) === (resource?.type || null)
    && (approval.resourceId || null) === (resource?.id || null)
    && (approval.resourceRevision || null) === (resource?.revision || null);
}

export async function validateWorkflowActionGraph(env, accountId, graph, options = {}) {
  const errors = [];
  const resolve = options.resolveWorkflowAction || resolveWorkflowAction;
  for (const node of graph.nodes || []) {
    if (node.kind !== 'action') continue;
    try {
      const action = await resolve(env, accountId, node, options);
      if (action.inputSchema && options.supportedSchema && !options.supportedSchema(action.inputSchema)) {
        errors.push(node.title + ': the registered tool input schema uses unsupported constraints.');
      }
      if (action.outputSchema && options.supportedSchema && !options.supportedSchema(action.outputSchema)) {
        errors.push(node.title + ': the registered tool output schema uses unsupported constraints.');
      }
      const config = node.config || {};
      const resourceType = clean(config.resource_type);
      const idPath = clean(config.resource_id_path);
      const revisionPath = clean(config.resource_revision_path);
      if (!resourceType && (idPath || revisionPath)) errors.push(node.title + ': choose a resource type before adding resource paths.');
      if (resourceType && !idPath) errors.push(node.title + ': a resource ID path is required when a resource type is set.');
      if ([idPath, revisionPath].filter(Boolean).some(path => {
        const normalized = path.startsWith('$.') ? path.slice(2) : path;
        return !normalized || normalized.split('.').some(part => !/^[A-Za-z0-9_-]{1,80}$/.test(part));
      })) {
        errors.push(node.title + ': resource paths must use simple dot notation such as $.campaign.id.');
      }
    } catch (error) {
      errors.push(node.title + ': ' + String(error?.message || error).slice(0, 240));
    }
  }
  return { runnable: errors.length === 0, errors };
}

export async function executeWorkflowAction(env, input = {}, options = {}) {
  const { accountId, actorId, node, args, runId, revision, callIndex, approval, executionStepId, attempt = 1 } = input;
  const resolved = await resolveWorkflowAction(env, accountId, node, options);
  const membership = await workflowMembership(env.DB, actorId, accountId);
  if (!membership || !canRunWorkflow(membership.role)) throw new Error('The initiating user can no longer run workflows for this account.');
  const resource = workflowActionResourceContext(node, args);
  const needsApproval = resolved.requiresApproval;
  if (needsApproval && !approvalMatchesWorkflowAction(approval, node, resolved, args, revision)) {
    throw new Error('This action requires an approved decision for the exact tool, operation, resource and workflow revision.');
  }
  if (typeof options.matchesSchema === 'function' && !options.matchesSchema(args, resolved.inputSchema || {})) {
    throw new Error('Action input does not match the registered tool schema.');
  }
  const createRuntime = options.createPluginRuntime || createLocalStudioPluginRuntime;
  let runtime;
  runtime = await createRuntime(env, accountId, {
    toolKey: resolved.tool.tool_key,
    enforceAccountPolicy: true,
    materializeCloudflare: false,
    needsApproval: async entry => {
      const current = await authorizeToolRecord(env.DB, accountId, entry.tool, resolved.mapping.capability_key, resolved.operation);
      return needsApproval || current.requiresApproval;
    },
    authorizeTool: async entry => {
      if (entry.tool?.id !== resolved.tool.id) return false;
      const currentMembership = await workflowMembership(env.DB, actorId, accountId);
      if (!currentMembership || !canRunWorkflow(currentMembership.role)) return false;
      const owner = pluginOwner(runtime?.registry?.plugins || [], entry.tool);
      if (!pluginReady(owner) || !supportsLocalStudioDispatch(entry.tool, owner)) return false;
      try {
        await authorizeToolRecord(env.DB, accountId, entry.tool, resolved.mapping.capability_key, resolved.operation);
        return true;
      } catch {
        return false;
      }
    },
    requireApproval: ({ context }) => approvalMatchesWorkflowAction(context?.workflowApproval, node, resolved, args, revision),
  });
  const currentTool = runtime.resolveTool(resolved.tool.tool_key);
  if (!currentTool || currentTool.id !== resolved.tool.id) throw new Error('The selected registered tool changed before execution.');
  const result = await runtime.execute(resolved.tool.tool_key, args, {
    accountId,
    actorId,
    agentRunId: null,
    conversationId: null,
    callIndex,
    sourceClient: 'workflow-canvas',
    workflowRunId: runId,
    executionStepId: executionStepId || null,
    workflowNodeKey: node.nodeKey,
    workflowRevision: revision,
    capabilityKey: resolved.mapping.capability_key,
    authorizedOperation: resolved.operation,
    resource,
    idempotencyKey: 'workflow:' + runId + ':' + revision + ':' + node.nodeKey + ':attempt:' + attempt,
    workflowApproval: approval || null,
  });
  if (result && typeof result === 'object' && result.ok === false) {
    const error = new Error(String(result.error || result.message || 'The registered tool returned an unsuccessful result.'));
    error.code = String(result.code || 'AGENTSAM_TOOL_EXECUTION_FAILED');
    throw error;
  }
  return {
    output: result,
    tool: { id: resolved.tool.id, toolKey: resolved.tool.tool_key, label: resolved.tool.display_name || resolved.tool.tool_key },
    capabilityKey: resolved.mapping.capability_key,
    authorizedOperation: resolved.operation,
    resource,
    requiresApproval: needsApproval,
  };
}
