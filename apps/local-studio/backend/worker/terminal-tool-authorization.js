/**
 * Shared authorization and execution binding for account-registered machine tools.
 *
 * ACP and hosted Remote Control resolve the same registry, persisted tool policy,
 * required capabilities, account policy and grants. RC adds no alternate approval
 * store or execution ledger: every operation gets an agentsam_executions row and
 * agentsam_execution_steps row; terminal commands additionally get terminal_jobs.
 */
import { loadPluginRegistry } from './plugin-registry.js';
import { accountPolicyFor, evaluateAccountToolPolicy } from './account-policy.js';
import { createTerminalRuntimeHandlers } from './terminal-runtime-host.js';
import { terminalProcessStatus } from '../../../../packages/runtime-protocol/src/result.js';
import { RUNTIME_CONTAINER_OPERATIONS, RUNTIME_MACHINE_OPERATIONS } from '../../../../packages/runtime-protocol/src/operations.js';
import { reconcileContainerInstances } from './container-instances.js';
import { recordTerminalSession } from './terminal-sessions.js';
import { executeAgentSamTool } from '@inneranimalmedia/agentsam-sdk/plugins';
import { getAgentApproval, requestAgentApproval } from '@inneranimalmedia/agentsam-sdk/acp/dependencies';
import { emitStudioNotifyEvent } from './notify-host.js';
import { waitForApprovalDecision, reviewableTerminalCommand } from './rc-approval-review.js';
import { SUPERBASH_TOOL_KEY, validateSuperbashInput, hashSuperbash, assertSuperbashTarget } from '../../../../packages/agentsam-rc/src/superbash.js';

const clean = (value) => String(value ?? '').trim();
const fail = (code) => Object.assign(new Error(code), { code });
const LANES = new Set(['local', 'remote', 'sandbox']);
// Machine operations run on an explicit account-owned connection; containers are one of them.
const FILESYSTEM_HANDLERS = new Set([...RUNTIME_MACHINE_OPERATIONS, ...RUNTIME_CONTAINER_OPERATIONS]);
const CONTROL_HANDLERS = new Set([
  'terminal.machine.list',
  'terminal.machine.pair',
  'terminal.machine.update',
  'terminal.machine.rotate',
  'terminal.machine.revoke',
  'terminal.machine.remove',
  'terminal.machine.tunnel',
  'terminal.output.get',
  'terminal.sessions.create',
  'terminal.sessions.list',
  'terminal.sessions.input',
  'terminal.sessions.output',
  'terminal.sessions.signal',
  'terminal.sessions.close',
]);
const MACHINE_MANAGEMENT_HANDLERS = new Set([
  'terminal.machine.update',
  'terminal.machine.rotate',
  'terminal.machine.revoke',
  'terminal.machine.remove',
  'terminal.machine.tunnel',
]);
const CONTROL_TOOL_MAPPINGS = Object.freeze({
  'terminal.machine.list': { toolKey: 'agentsam.rc.machines.list', mcpName: 'rc.machines.list' },
  'terminal.machine.pair': { toolKey: 'agentsam.rc.machine.pair', mcpName: 'rc.machine.pair' },
  'terminal.machine.update': { toolKey: 'agentsam.rc.machine.update', mcpName: 'rc.machine.update' },
  'terminal.machine.rotate': { toolKey: 'agentsam.rc.machine.rotate', mcpName: 'rc.machine.rotate' },
  'terminal.machine.revoke': { toolKey: 'agentsam.rc.machine.revoke', mcpName: 'rc.machine.revoke' },
  'terminal.machine.remove': { toolKey: 'agentsam.rc.machine.remove', mcpName: 'rc.machine.remove' },
  'terminal.machine.tunnel': { toolKey: 'agentsam.rc.machine.tunnel', mcpName: 'rc.machine.tunnel' },
  'terminal.output.get': { toolKey: 'agentsam_terminal_output_get', mcpName: 'agentsam_terminal_output_get' },
  'terminal.sessions.create': { toolKey: 'agentsam.rc.session.start', mcpName: 'rc.session.start' },
  'terminal.sessions.list': { toolKey: 'agentsam.rc.session.list', mcpName: 'rc.session.list' },
  'terminal.sessions.input': { toolKey: 'agentsam.rc.session.input', mcpName: 'rc.session.input' },
  'terminal.sessions.output': { toolKey: 'agentsam.rc.session.output', mcpName: 'rc.session.output' },
  'terminal.sessions.signal': { toolKey: 'agentsam.rc.session.signal', mcpName: 'rc.session.signal' },
  'terminal.sessions.close': { toolKey: 'agentsam.rc.session.close', mcpName: 'rc.session.close' },
});

export const RC_SOURCE_CLIENT = 'agentsam-rc';
export const terminalToolKey = (lane) => 'agentsam_terminal_' + lane;

function parseObject(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function stableValue(value) {
  if (Array.isArray(value)) return '[' + value.map(stableValue).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map((key) =>
      JSON.stringify(key) + ':' + stableValue(value[key])).join(',') + '}';
  }
  return JSON.stringify(value);
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(typeof value === 'string' ? value : stableValue(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function changes(result) {
  return Number(result?.meta?.changes ?? result?.changes ?? 0);
}

function safeInput(tool, args, connection) {
  const input = {
    connection_id: connection?.id || args.connection_id || null,
    lane: connection?.lane || null,
    runtime_adapter: connection?.runtime_adapter || connection?.runtimeAdapter || null,
    operation: tool.handler_key,
  };
  for (const key of [
    'path', 'new_path', 'cwd', 'timeout_ms', 'max_bytes', 'depth', 'limit', 'overwrite', 'expected_sha256',
    'name', 'instance_id', 'runtime_name', 'execution_lane', 'substrate', 'is_active', 'is_default',
    'priority', 'endpoint_url', 'provider', 'public_url', 'job_id', 'stream', 'offset',
  ]) {
    if (args[key] !== undefined) input[key] = args[key];
  }
  if (args.command !== undefined) {
    input.command_chars = String(args.command).length;
    input.command_sha256 = args.command_sha256;
    const review = reviewableTerminalCommand(args.command);
    if (review) input.command = review;
  }
  if (args.content !== undefined) {
    input.content_bytes = new TextEncoder().encode(String(args.content)).byteLength;
    input.content_sha256 = args.content_sha256;
  }
  if (args.old_text !== undefined) {
    input.old_text_chars = String(args.old_text).length;
    input.old_text_sha256 = args.old_text_sha256;
    input.new_text_chars = String(args.new_text ?? '').length;
    input.new_text_sha256 = args.new_text_sha256;
  }
  return input;
}

function outputReceipt(result, tool, jobId, executionId) {
  const value = result && typeof result === 'object' ? result : { value: result };
  if (tool.handler_key === 'terminal.execute') {
    return {
      job_id: value.job_id || jobId,
      execution_id: executionId,
      connection_id: value.connection_id || null,
      exit_code: Number.isInteger(value.exit_code) ? value.exit_code : null,
      timed_out: Boolean(value.timed_out),
      stdout_bytes: new TextEncoder().encode(String(value.stdout || '')).byteLength,
      stderr_bytes: new TextEncoder().encode(String(value.stderr || '')).byteLength,
      output_available: Boolean(value.output_available),
    };
  }
  if (tool.handler_key === 'terminal.output.get') {
    return {
      execution_id: executionId,
      operation: tool.handler_key,
      job_id: value.id || value.job_id || null,
      output_available: Boolean(value.output_available),
      stream: value.stream || null,
      offset: value.offset ?? null,
      next_offset: value.next_offset ?? null,
      total_chars: value.total_chars ?? null,
      has_more: Boolean(value.has_more),
    };
  }
  if (tool.handler_key.startsWith('terminal.machine.')) {
    return {
      execution_id: executionId,
      operation: tool.handler_key,
      connection_id: value.connectionId || value.connection_id || null,
      instance_id: value.instanceId || value.instance_id || null,
      machine_count: Array.isArray(value) ? value.length : undefined,
      ok: value.ok === undefined ? true : Boolean(value.ok),
    };
  }
  if (tool.handler_key.startsWith('container.')) {
    return {
      execution_id: executionId,
      operation: tool.handler_key,
      container_id: value.id || value.container?.id || null,
      provider: value.provider || value.container?.provider || null,
      container_count: Array.isArray(value.containers) ? value.containers.length : undefined,
      ok: value.ok === undefined ? true : Boolean(value.ok),
    };
  }
  return {
    execution_id: executionId,
    operation: tool.handler_key,
    path: value.path || null,
    sha256: value.sha256 || null,
    content_bytes: typeof value.content === 'string' ? new TextEncoder().encode(value.content).byteLength : undefined,
    entry_count: Array.isArray(value.entries) ? value.entries.length : undefined,
    ok: value.ok === undefined ? true : Boolean(value.ok),
  };
}

function approvalRisk(value) {
  const risk = clean(value).toLowerCase();
  if (risk === 'moderate') return 'medium';
  return ['low', 'medium', 'high', 'critical'].includes(risk) ? risk : 'medium';
}

function sameEffectiveTool(current, original) {
  const currentCapabilities = (current.requiredCapabilities || []).slice().sort();
  const originalCapabilities = (original.required_capabilities || []).slice().sort();
  return JSON.stringify(currentCapabilities) === JSON.stringify(originalCapabilities)
    && !(current.missingScopes || []).length
    && current.tool.id === original.id
    && current.tool.tool_key === original.tool_key
    && current.tool.handler_key === original.handler_key
    && clean(current.tool.plugin_key) === clean(original.plugin_key)
    && current.tool.risk_level === original.risk_level
    && current.tool.connector_access_class === original.connector_access_class
    && current.tool.dispatch_target === original.dispatch_target
    && current.decision?.allowed === true;
}

/**
 * Resolve one active registered tool and apply persisted tool policy, required
 * capabilities, account policy and account grants. Missing policy fails closed.
 */
export async function resolveAuthorizedRegisteredTool(env, accountId, toolKey, { prefix = 'tool', pluginKey = '', principal = null } = {}) {
  const owner = clean(accountId);
  const key = clean(toolKey);
  const owningPlugin = clean(pluginKey);
  if (!owner) throw fail(prefix + '_account_required');
  if (!key) throw fail(prefix + '_tool_key_required');

  // Several installed plugins can register the same tool_key (for example the
  // account's own MCP instance and the first-party Remote Control plugin). The
  // caller names the plugin that owns the surface being invoked, so the match is
  // (plugin, tool) and never depends on registry sort order.
  const registry = await loadPluginRegistry(env, owner);
  const registryTool = registry.tools.find((row) => row.tool_key === key
    && (!owningPlugin || clean(row.plugin_key) === owningPlugin)
    && Number(row.is_active) === 1 && !Number(row.is_degraded));
  if (!registry.toolsVerified || !registryTool) throw fail(prefix + '_tool_unavailable');

  // agentsam_tool_policy is the persisted execution policy. Registry fields remain
  // defaults, but a missing policy row must never silently downgrade a tool.
  const policy = await env.DB.prepare(
    'SELECT risk_level, dispatch_target, ' +
    'connector_access_class, max_calls_per_session, oauth_visible FROM agentsam_tool_policy WHERE tool_id=? LIMIT 1'
  ).bind(registryTool.id).first();
  if (!policy || Number(policy.oauth_visible) !== 1 || policy.dispatch_target !== 'internal') {
    throw fail(prefix + '_tool_policy_unavailable');
  }
  const riskRank = { low: 0, medium: 1, high: 2, critical: 3 };
  const riskValues = [registryTool.risk_level, policy.risk_level]
    .map((value) => clean(value).toLowerCase() === 'moderate' ? 'medium' : clean(value).toLowerCase())
    .filter((value) => Object.hasOwn(riskRank, value));
  const riskLevel = riskValues.sort((a, b) => riskRank[b] - riskRank[a])[0];
  if (!riskLevel || !['read', 'write'].includes(policy.connector_access_class)) {
    throw fail(prefix + '_tool_policy_invalid');
  }
  const maxCalls = policy.max_calls_per_session ?? registryTool.max_calls_per_session ?? null;
  if (maxCalls != null) throw fail(prefix + '_tool_session_limit_requires_executor_support');
  // The account policy is the sole approval decision. Legacy registry approval
  // flags are not part of the effective executable tool contract.
  const { requires_approval: _legacyApproval, requires_confirmation: _legacyConfirmation, ...registered } = registryTool;
  const tool = {
    ...registered,
    risk_level: riskLevel,
    connector_access_class: registryTool.connector_access_class === 'write' || policy.connector_access_class === 'write' ? 'write' : 'read',
    dispatch_target: policy.dispatch_target,
    max_calls_per_session: maxCalls,
  };

  const capabilities = await env.DB.prepare(
    "SELECT c.capability_key, c.is_active FROM agentsam_tool_capabilities m " +
    "JOIN agentsam_capabilities c ON c.capability_key = m.capability_key " +
    "WHERE m.tool_id = ? AND m.requirement_type = 'required'"
  ).bind(tool.id).all();
  const rows = capabilities.results || [];
  if (!rows.length || rows.some((row) => Number(row.is_active) !== 1)) {
    throw fail(prefix + '_capability_unavailable');
  }

  const requiredCapabilities = rows.map((row) => row.capability_key).sort();
  tool.required_capabilities = requiredCapabilities;
  const decision = evaluateAccountToolPolicy(await accountPolicyFor(env.DB, owner), tool);
  if (!decision.allowed) throw fail(prefix + '_policy_denied');

  // The verified OAuth principal is built from oauth_access_tokens.scopes_json.
  // The token row is the persisted connection grant; DB capability requirements
  // are the authority for what this registered tool needs.
  const hasPersistedOAuthGrant = principal?.kind === 'oauth' && Boolean(clean(principal.client_id));
  const grantedScopes = new Set(Array.isArray(principal?.scopes) ? principal.scopes.map(clean).filter(Boolean) : []);
  const missingScopes = hasPersistedOAuthGrant
    ? requiredCapabilities.filter((capability) => !grantedScopes.has(capability))
    : [];
  // OAuth scopes and human approval are separate authorization dimensions.
  // A missing scope is an OAuth grant failure, never an approval request. The
  // caller rejects it before creating an execution or approval. Account-wide
  // Ask policy remains effective even when the OAuth grant includes the capability.
  return { tool, requiredCapabilities, decision, missingScopes };
}

/**
 * Preserve the ACP terminal resolver while sharing the generalized registry
 * authorization path used by RC filesystem and terminal operations.
 */
export async function resolveAuthorizedTerminalTool(env, accountId, lane, { prefix = 'terminal' } = {}) {
  const normalizedLane = clean(lane).toLowerCase();
  if (!LANES.has(normalizedLane)) throw fail(prefix + '_terminal_lane_invalid');
  const resolved = await resolveAuthorizedRegisteredTool(env, accountId, terminalToolKey(normalizedLane), { prefix, pluginKey: RC_SOURCE_CLIENT });
  if (resolved.tool.handler_key !== 'terminal.execute') throw fail(prefix + '_terminal_tool_unavailable');
  return resolved;
}

/**
 * Host binding for the portable RC product. Every operation has a generic
 * agentsam_executions + agentsam_execution_steps record. Only terminal.execute
 * creates terminal_jobs; filesystem operations never pollute terminal history.
 *
 * The optional deps parameter exists for focused tests; production uses the
 * platform implementations imported above.
 */
export function createRcMachineToolBinding(env, runtime, deps = {}) {
  if (!env?.DB?.prepare) throw fail('rc_machine_tool_database_unavailable');
  if (typeof runtime?.list !== 'function' || typeof runtime?.invoke !== 'function') {
    throw fail('rc_machine_tool_runtime_unavailable');
  }

  const resolveRegistered = deps.resolveRegisteredTool
    || ((accountId, toolKey, principal) => resolveAuthorizedRegisteredTool(env, accountId, toolKey, {
      prefix: 'rc', pluginKey: RC_SOURCE_CLIENT, principal,
    }));
  const requestApproval = deps.requestApproval || ((input) => requestAgentApproval(env.DB, input));
  const readApproval = deps.getApproval || ((id, accountId) => getAgentApproval(env.DB, id, accountId));
  const notify = deps.notify || ((event) => emitStudioNotifyEvent(env, event));
  // Tell the owner while the request is still open. Delivery problems never
  // fail the request, and notified_at is stamped only when something was sent.
  async function announceApproval(accountId, approval, summary) {
    try {
      const sent = await notify({
        accountId, type: 'approval_needed', title: 'Approval needed', body: summary,
        destination: '/admin/agentsam', dedupKey: `approval:${approval.id}`,
      });
      if (sent?.ok === true && sent.delivered?.length > 0) {
        await env.DB.prepare('UPDATE agentsam_approval_queue SET notified_at=unixepoch() WHERE id=? AND account_id=? AND notified_at IS NULL')
          .bind(approval.id, accountId).run();
      }
    } catch { /* the approval itself is already saved */ }
  }
  const executeTool = deps.executeTool || executeAgentSamTool;
  const createHandlers = deps.createTerminalRuntimeHandlers || createTerminalRuntimeHandlers;

  async function selectedConnection(accountId, connectionId, { lane: expectedLane = null, requireExplicit = true, operation } = {}) {
    if (!connectionId && requireExplicit) throw fail('machine_connection_id_required');
    if (!connectionId && !expectedLane) throw fail('runtime_lane_required');
    if (!clean(operation)) throw fail('runtime_operation_required');

    const target = await runtime.select({
      accountId,
      lane: expectedLane || null,
      connectionId: connectionId || null,
      operation,
    });
    const lane = clean(target.execution_lane || target.lane).toLowerCase();
    const adapter = clean(target.runtime_adapter || target.runtimeAdapter).toLowerCase();
    if (!LANES.has(lane)) throw fail('runtime_lane_unresolved');
    if (expectedLane && lane !== expectedLane) throw fail('runtime_lane_mismatch');
    if (!clean(target.instance_id)) throw fail('runtime_instance_unresolved');
    return { ...target, lane, runtime_adapter: adapter };
  }

  async function createExecutionAndStep({ accountId, principal, connection, tool, args, callId, stepId, requestHash, input, isTerminal }) {
    const now = Math.floor(Date.now() / 1000);
    const executionId = 'exec_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20);
    const jobId = isTerminal ? 'tjob_' + crypto.randomUUID().replace(/-/g, '').slice(0, 20) : null;
    const connectionId = connection?.id || args.connection_id || null;
    const cwd = clean(args.cwd || args.path) || null;
    const timeoutMs = Number.isFinite(Number(args.timeout_ms)) ? Math.max(1, Math.trunc(Number(args.timeout_ms))) : null;
    const sourceClient = clean(tool.plugin_key) || RC_SOURCE_CLIENT;

    // tenant_id/workspace_id are compatibility columns on the legacy execution
    // envelope only. Account ownership and every FK check use account_id.
    await env.DB.prepare(
      "INSERT INTO agentsam_executions (" +
      "id, tenant_id, workspace_id, user_id, execution_type, run_id, execution_key, " +
      "status, duration_ms, started_at_unix, account_id, metadata_json" +
      ") VALUES (?, ?, '', ?, 'tool', ?, ?, 'queued', 0, ?, ?, ?)"
    ).bind(
      executionId, accountId, clean(principal.sub || principal.subject || principal.user_id || principal.userId) || '',
      callId, jobId || callId, now, accountId,
      JSON.stringify({ source_client: sourceClient, client_id: clean(principal.client_id), connection_id: connectionId, lane: connection?.lane || null, tool_key: tool.tool_key, request_hash: requestHash, job_id: jobId, required_capabilities: tool.required_capabilities || [] }),
    ).run();

    if (isTerminal) {
      try {
        await env.DB.prepare(
          "INSERT INTO terminal_jobs (" +
          "id, account_id, instance_id, connection_id, tool_call_id, status, cwd, timeout_ms, " +
          "idempotency_key, attempt, max_attempts, created_at, updated_at" +
          ") VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?, 0, 1, ?, ?)"
        ).bind(
          jobId, accountId, connection?.instance_id || null, connectionId, callId,
          cwd, timeoutMs, callId, now, now,
        ).run();
      } catch (error) {
        await env.DB.prepare(
          "UPDATE agentsam_executions SET status='failed', completed_at_unix=?, duration_ms=0 WHERE id=? AND account_id=?"
        ).bind(now, executionId, accountId).run().catch(() => {});
        throw error;
      }
    }

    try {
      await env.DB.prepare(
        "INSERT INTO agentsam_execution_steps (" +
        "id, execution_id, node_key, node_type, step_type, tool_name, status, input_json, attempt, sequence_index, " +
        "account_id, capability_key, tool_id, tool_key, connection_id, metadata_json, created_at_unix, updated_at" +
        ") VALUES (?, ?, ?, 'tool', 'tool_call', ?, 'pending', ?, 1, 0, ?, ?, ?, ?, ?, ?, ?, ?)"
      ).bind(
        stepId, executionId, 'rc:' + tool.tool_key + ':' + callId,
        tool.tool_name || tool.display_name || tool.tool_key, JSON.stringify(input),
        accountId, tool.capability_key || tool.required_capabilities?.[0] || null, tool.id, tool.tool_key,
        connectionId, JSON.stringify({ source_client: sourceClient, request_hash: requestHash, execution_id: executionId, job_id: jobId, required_capabilities: tool.required_capabilities || [] }),
        now, now,
      ).run();
    } catch (error) {
      if (jobId) {
        await env.DB.prepare(
          "UPDATE terminal_jobs SET status='failed', failure_code=?, finished_at=?, updated_at=? " +
          "WHERE id=? AND account_id=? AND status='queued'"
        ).bind(clean(error?.code || 'execution_step_create_failed').slice(0, 160), now, now, jobId, accountId).run().catch(() => {});
      }
      await env.DB.prepare(
        "UPDATE agentsam_executions SET status='failed', completed_at_unix=?, duration_ms=0 WHERE id=? AND account_id=?"
      ).bind(now, executionId, accountId).run().catch(() => {});
      throw error;
    }
    return { executionId, stepId, jobId };
  }

  async function settleExecution({ accountId, executionId, stepId, jobId, jobStatus, code, message }) {
    const now = Math.floor(Date.now() / 1000);
    if (jobId) {
      const status = jobStatus === 'expired' ? 'expired' : 'cancelled';
      await env.DB.prepare(
        "UPDATE terminal_jobs SET status=?, failure_code=?, finished_at=?, updated_at=? " +
        "WHERE id=? AND account_id=? AND status='queued'"
      ).bind(status, clean(code).slice(0, 160), now, now, jobId, accountId).run();
    }
    await env.DB.prepare(
      "UPDATE agentsam_execution_steps SET status='failed', error_json=?, completed_at=?, updated_at=? " +
      "WHERE id=? AND account_id=? AND status IN ('pending','approval_pending')"
    ).bind(JSON.stringify({ code, message: clean(message).slice(0, 300) }), now, now, stepId, accountId).run();
    await env.DB.prepare(
      "UPDATE agentsam_executions SET status='failed', completed_at_unix=?, duration_ms=MAX(0,(?-started_at_unix)*1000), metadata_json=json_set(metadata_json,'$.error_code',?) " +
      "WHERE id=? AND account_id=? AND status='queued'"
    ).bind(now, now, clean(code).slice(0, 160), executionId, accountId).run();
  }

  async function execute(input = {}) {
    const accountId = clean(input.accountId);
    const principal = input.principal || {};
    const toolKey = clean(input.toolKey);
    const mcpName = clean(input.mcpName);
    let approvalId = clean(input.approvalId);
    const args = input.args && typeof input.args === 'object' && !Array.isArray(input.args) ? input.args : {};
    const connectionId = clean(input.connection?.id || input.connectionId || args.connection_id);
    if (!accountId || clean(principal.account_id) !== accountId) throw fail('account_context_mismatch');
    if (!clean(principal.client_id)) throw fail('rc_client_required');

    const resolved = await resolveRegistered(accountId, toolKey, principal);
    if (resolved.decision?.allowed !== true) throw fail('rc_policy_denied');
    if (resolved.missingScopes?.length) {
      return {
        ok: false,
        error: 'insufficient_scope',
        missing_scopes: resolved.missingScopes,
        required_capabilities: resolved.requiredCapabilities || [],
        authorization_action: 'reauthorize_connection',
      };
    }
    const tool = resolved.tool;
    const config = parseObject(tool.handler_config);
    const handler = clean(tool.handler_key);
    const isTerminal = handler === 'terminal.execute';
    const isSuperbash = tool.tool_key === SUPERBASH_TOOL_KEY;
    if (isSuperbash && (!isTerminal || mcpName !== 'sam.superbash' || config.script_mode !== 'superbash' || config.connection_selection !== 'explicit')) throw fail('superbash_registry_contract_mismatch');
    if (isSuperbash) {
      validateSuperbashInput(args);
      if (connectionId !== args.connection_id) throw fail('runtime_connection_mismatch');
    }
    const isFilesystem = FILESYSTEM_HANDLERS.has(handler);
    const isControl = CONTROL_HANDLERS.has(handler);
    // Internal hosted attachment source. Its descriptor is included in fullArgs
    // and the existing approval/request hash. Only the dispatcher may open it.
    const originalSource = input.originalSource;
    if (originalSource && (handler !== 'filesystem.write' ||
      originalSource.accountId !== accountId || originalSource.descriptor !== args.content ||
      args.overwrite !== false || !clean(args.path) || args.mode !== 0o600 ||
      !Number.isSafeInteger(originalSource.bytes) || originalSource.bytes <= 0 ||
      !/^[a-f0-9]{64}$/.test(originalSource.sha256 || '') || typeof originalSource.open !== 'function')) {
      throw fail('attachment_source_invalid');
    }
    if (originalSource) {
      const descriptor = parseObject(originalSource.descriptor);
      if (!clean(descriptor.attachment_id) || !clean(descriptor.etag) ||
        descriptor.sha256 !== originalSource.sha256 || descriptor.bytes !== originalSource.bytes) {
        throw fail('attachment_source_invalid');
      }
    }
    if (tool.plugin_key && tool.plugin_key !== 'agentsam-rc') throw fail('rc_tool_plugin_mismatch');
    if (!isTerminal && !isFilesystem && !isControl) throw fail('rc_tool_handler_unsupported');

    const needsRuntimeConnection = isTerminal || isFilesystem;
    const needsManagedConnection = MACHINE_MANAGEMENT_HANDLERS.has(handler);
    if ((isFilesystem || needsManagedConnection || isSuperbash) && !connectionId) throw fail('machine_connection_id_required');
    const connection = needsRuntimeConnection
      ? await selectedConnection(accountId, connectionId, {
        lane: isTerminal && !isSuperbash ? clean(config.execution_lane || config.lane).toLowerCase() : null,
        requireExplicit: !isTerminal || isSuperbash,
        operation: handler,
      })
      : needsManagedConnection ? { id: connectionId, lane: null, runtime_adapter: 'agentsamd' } : null;

    if (needsRuntimeConnection) {
      if (config.runtime_contract !== 'agentsam.runtime.v1'
        || config.connection_source !== 'account_registry'
        || config.allow_connection_override !== true
        || config.operation !== handler
        || !['explicit', 'account_default'].includes(config.connection_selection)) {
        throw fail('rc_tool_runtime_contract_mismatch');
      }
      if (isSuperbash) {
        assertSuperbashTarget(connection);
      } else if (isTerminal) {
        if (tool.tool_key !== terminalToolKey(connection.lane)
          || config.execution_lane !== connection.lane) throw fail('rc_terminal_lane_tool_mismatch');
      } else if (config.connection_selection !== 'explicit'
        || !config.mcp_name || config.mcp_name !== mcpName) {
        throw fail('rc_filesystem_tool_mapping_missing');
      }
    } else {
      const mapping = CONTROL_TOOL_MAPPINGS[handler];
      if (!mapping || mapping.toolKey !== tool.tool_key || mapping.mcpName !== mcpName) {
        throw fail('rc_control_tool_mapping_missing');
      }
      if (handler === 'terminal.output.get' && config.runtime_contract !== 'agentsam.terminal-output.v1') {
        throw fail('rc_terminal_output_contract_mismatch');
      }
    }

    const fullArgs = connection ? { ...args, connection_id: connection.id } : { ...args };
    const requestHash = await sha256({
      tool_key: toolKey,
      connection_id: connection?.id || null,
      lane: connection?.lane || null,
      args: fullArgs,
    });
    const inputReceipt = safeInput(tool, {
      ...fullArgs,
      command_sha256: args.command === undefined ? undefined : await sha256(String(args.command)),
      content_sha256: args.content === undefined ? undefined : await sha256(String(args.content)),
      old_text_sha256: args.old_text === undefined ? undefined : await sha256(String(args.old_text)),
      new_text_sha256: args.new_text === undefined ? undefined : await sha256(String(args.new_text)),
    }, connection);
    if (isSuperbash) {
      inputReceipt.operation = 'sam.superbash';
      inputReceipt.script_sha256 = await hashSuperbash(args.script);
      inputReceipt.script_bytes = new TextEncoder().encode(args.script).byteLength;
      const review = reviewableTerminalCommand(args.script);
      if (review) inputReceipt.command = review;
    }
    if (originalSource) {
      const descriptor = parseObject(originalSource.descriptor);
      // The request hash still seals the complete descriptor. Show the real
      // resource size/hash in the approval and ledger, not marker-string bytes.
      inputReceipt.attachment_id = descriptor.attachment_id;
      inputReceipt.content_bytes = originalSource.bytes;
      inputReceipt.content_sha256 = originalSource.sha256;
      inputReceipt.original_etag = descriptor.etag;
    }
    const summary = isTerminal
      ? (isSuperbash ? 'Run a Bash script on ' : 'Run a command on ') + (connection.name || connection.id) + ' (' + connection.lane + ')' + (clean(args.cwd) ? ' in ' + clean(args.cwd) : '')
      : isFilesystem
        ? (tool.display_name || tool.tool_key) + ' on ' + (connection.name || connection.id) + ': ' + (clean(args.path) || '/')
        : (tool.display_name || tool.tool_key) + (connection?.id ? ' for machine ' + connection.id : ' for this AgentSam account');
    const approvalRequired = Boolean(resolved.decision.needsApproval);
    const sourceClient = clean(tool.plugin_key) || RC_SOURCE_CLIENT;
    const subject = clean(principal.sub || principal.subject || principal.user_id || principal.userId);
    // Only reuse an unresolved exact operation for the same authenticated actor,
    // client, connection and tool. Completed/denied work never becomes a grant.
    // Older rows without a subject still support the explicit approval-id retry.
    if (!approvalId && approvalRequired && subject) {
      const existing = await env.DB.prepare(
        "SELECT a.id FROM agentsam_approval_queue a JOIN agentsam_execution_steps s ON s.id=a.execution_step_id AND s.account_id=a.account_id " +
        "JOIN agentsam_executions e ON e.id=s.execution_id AND e.account_id=s.account_id " +
        "WHERE a.account_id=? AND a.tool_id=? AND a.status IN ('pending','approved') AND (a.expires_at IS NULL OR a.expires_at>unixepoch()) " +
        "AND json_extract(a.metadata_json,'$.request_hash')=? AND json_extract(a.metadata_json,'$.client_id')=? " +
        "AND json_extract(a.metadata_json,'$.principal_subject')=? AND e.status='queued' AND s.status IN ('pending','approval_pending') " +
        "ORDER BY a.created_at DESC LIMIT 1"
      ).bind(accountId, tool.id, requestHash, clean(principal.client_id), subject).first();
      approvalId = clean(existing?.id);
    }
    const waitMs = deps.approvalWaitMs ?? (principal.kind === 'oauth' ? 12_000 : 0);
    const awaitDecision = (id) => waitForApprovalDecision({
      read: () => readApproval(id, accountId), maxWaitMs: waitMs,
    });

    let executionId;
    let stepId;
    let jobId = null;
    let callId;
    let approval = null;
    if (approvalId) {
      approval = await readApproval(approvalId, accountId);
      if (!approval) throw fail('approval_not_found');
      if (approval.accountId !== accountId
        || approval.toolId !== tool.id
        || approval.toolKey !== tool.tool_key
        || approval.handlerKey !== tool.handler_key
        || approval.metadata?.request_hash !== requestHash
        || approval.metadata?.client_id !== clean(principal.client_id)
        || (approval.metadata?.principal_subject && approval.metadata.principal_subject !== subject)
        || approval.metadata?.connection_id !== (connection?.id || null)
        || approval.metadata?.risk_level !== tool.risk_level
        || approval.metadata?.connector_access_class !== tool.connector_access_class
        || approval.metadata?.dispatch_target !== tool.dispatch_target
        || JSON.stringify((approval.metadata?.required_capabilities || []).slice().sort()) !== JSON.stringify((resolved.requiredCapabilities || []).slice().sort())
        || !approval.executionStepId
        || !approval.toolCallId) {
        throw fail('approval_request_mismatch');
      }
      stepId = approval.executionStepId;
      callId = approval.toolCallId;
      const linkedStep = await env.DB.prepare(
        'SELECT execution_id FROM agentsam_execution_steps WHERE id=? AND account_id=? LIMIT 1'
      ).bind(stepId, accountId).first();
      if (!linkedStep?.execution_id || approval.metadata?.execution_id !== linkedStep.execution_id) {
        throw fail('approval_execution_link_missing');
      }
      executionId = linkedStep.execution_id;
      jobId = approval.terminalJobId || null;
      if ((isTerminal && !jobId) || (!isTerminal && jobId)) throw fail('approval_job_link_mismatch');
      if (approval.metadata?.job_id !== jobId) throw fail('approval_job_link_mismatch');
      if (approval.expiresAt && Number(approval.expiresAt) <= Date.now()) {
        await settleExecution({ accountId, executionId, stepId, jobId, jobStatus: 'expired', code: 'approval_expired', message: 'The approval expired before execution.' });
        return { ok: false, error: 'approval_expired', approval_id: approvalId, execution_id: executionId, execution_step_id: stepId, job_id: jobId };
      }
      if (approval.status === 'pending') {
        // One bounded wait for this exact request; a decision made while the
        // original MCP call is open should not require a model-generated retry.
        const current = await awaitDecision(approvalId);
        if (current && current.status !== 'pending') {
          // Re-enter through the existing exact-receipt validation/claim path.
          return execute({ ...input, approvalId });
        }
        return { ok: false, error: 'approval_required', pending: true, approval_id: approvalId, execution_id: executionId, execution_step_id: stepId, job_id: jobId };
      }
      if (approval.status === 'denied' || approval.status === 'expired' || approval.status === 'cancelled') {
        await settleExecution({ accountId, executionId, stepId, jobId, jobStatus: approval.status, code: 'approval_' + approval.status, message: 'The approval was ' + approval.status + '.' });
        return { ok: false, error: 'approval_' + approval.status, approval_id: approvalId, execution_id: executionId, execution_step_id: stepId, job_id: jobId };
      }
      if (approval.status !== 'approved') throw fail('approval_invalid_state');
    } else {
      callId = 'atcl_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      stepId = 'estep_' + crypto.randomUUID().replace(/-/g, '').slice(0, 16);
      const created = await createExecutionAndStep({
        accountId, principal, connection, tool, args: fullArgs, callId, stepId, requestHash, input: inputReceipt, isTerminal,
      });
      executionId = created.executionId;
      stepId = created.stepId;
      jobId = created.jobId;
      if (approvalRequired) {
        try {
          approval = await requestApproval({
            account_id: accountId,
            tool_call_id: callId,
            terminal_job_id: jobId,
            execution_step_id: stepId,
            capability_key: tool.capability_key || resolved.requiredCapabilities[0] || null,
            tool_name: tool.tool_name || tool.display_name || tool.tool_key,
            tool_id: tool.id,
            tool_key: tool.tool_key,
            handler_key: tool.handler_key,
            action_summary: summary,
            sanitized_input: inputReceipt,
            metadata: {
              request_hash: requestHash,
              client_id: clean(principal.client_id),
              principal_subject: subject || null,
              connection_id: connection?.id || null,
              lane: connection?.lane || null,
              source_client: sourceClient,
              operation: tool.handler_key,
              execution_id: executionId,
              job_id: jobId,
              risk_level: tool.risk_level,
              connector_access_class: tool.connector_access_class,
              dispatch_target: tool.dispatch_target,
              required_capabilities: resolved.requiredCapabilities,
            },
            risk_level: approvalRisk(tool.risk_level),
            approval_type: isTerminal ? 'terminal' : 'tool',
          });
        } catch (error) {
          await settleExecution({ accountId, executionId, stepId, jobId, jobStatus: 'cancelled', code: error?.code || 'approval_request_failed', message: error?.message || error });
          throw error;
        }
        await announceApproval(accountId, approval, summary);
        const current = await awaitDecision(approval.id);
        if (current && current.status !== 'pending') {
          return execute({ ...input, approvalId: approval.id });
        }
        return {
          ok: false,
          error: 'approval_required',
          approval_id: approval.id,
          execution_id: executionId,
          job_id: jobId,
          execution_step_id: stepId,
          instructions: 'The request is saved. Repeat this exact call with approval_id to read or resume its recorded decision; do not create a new request.',
        };
      }
    }

    const now = Math.floor(Date.now() / 1000);
    if (isTerminal) {
      const jobClaim = await env.DB.prepare(
        "UPDATE terminal_jobs SET status='running', started_at=COALESCE(started_at, ?), updated_at=?, attempt=1 " +
        "WHERE id=? AND account_id=? AND connection_id=? AND status='queued'"
      ).bind(now, now, jobId, accountId, connection.id).run();
      if (changes(jobClaim) !== 1) {
        const existing = await env.DB.prepare('SELECT status FROM terminal_jobs WHERE id=? AND account_id=? LIMIT 1')
          .bind(jobId, accountId).first();
        return { ok: false, error: 'terminal_job_not_runnable', job_id: jobId, execution_id: executionId, job_status: existing?.status || 'missing' };
      }
    }

    const executionClaim = await env.DB.prepare(
      "UPDATE agentsam_executions SET status='running', started_at_unix=? WHERE id=? AND account_id=? AND status='queued'"
    ).bind(now, executionId, accountId).run();
    if (changes(executionClaim) !== 1) {
      const existing = await env.DB.prepare('SELECT status FROM agentsam_executions WHERE id=? AND account_id=? LIMIT 1')
        .bind(executionId, accountId).first();
      if (jobId) {
        await env.DB.prepare(
          "UPDATE terminal_jobs SET status='failed', failure_code='execution_not_runnable', finished_at=?, updated_at=? WHERE id=? AND account_id=? AND status='running'"
        ).bind(now, now, jobId, accountId).run();
      }
      return { ok: false, error: 'execution_not_runnable', execution_id: executionId, job_id: jobId, execution_status: existing?.status || 'missing' };
    }

    const stepClaim = await env.DB.prepare(
      "UPDATE agentsam_execution_steps SET status='running', started_at=COALESCE(started_at, ?), updated_at=? " +
      "WHERE id=? AND account_id=? AND status IN ('pending','approval_pending')"
    ).bind(now, now, stepId, accountId).run();
    if (changes(stepClaim) !== 1) {
      if (jobId) {
        await env.DB.prepare(
          "UPDATE terminal_jobs SET status='failed', failure_code='execution_step_not_claimable', finished_at=?, updated_at=? " +
          "WHERE id=? AND account_id=? AND status='running'"
        ).bind(now, now, jobId, accountId).run();
      }
      await env.DB.prepare(
        "UPDATE agentsam_executions SET status='failed', completed_at_unix=?, duration_ms=0 WHERE id=? AND account_id=? AND status='running'"
      ).bind(now, executionId, accountId).run();
      throw fail('execution_step_not_claimable');
    }

    const startedAt = Date.now();
    const isApproved = async () => {
      if (!approvalId || !approval) return false;
      const current = await readApproval(approvalId, accountId);
      return Boolean(current
        && current.status === 'approved'
        && current.accountId === accountId
        && current.toolId === tool.id
        && current.toolKey === tool.tool_key
        && current.handlerKey === tool.handler_key
        && clean(current.terminalJobId) === clean(jobId)
        && current.executionStepId === stepId
        && current.toolCallId === callId
        && current.metadata?.request_hash === requestHash
        && current.metadata?.client_id === clean(principal.client_id)
        && (!current.metadata?.principal_subject || current.metadata.principal_subject === subject)
        && current.metadata?.connection_id === (connection?.id || null)
        && current.metadata?.execution_id === executionId
        && current.metadata?.job_id === jobId
        && current.metadata?.risk_level === tool.risk_level
        && current.metadata?.connector_access_class === tool.connector_access_class
        && current.metadata?.dispatch_target === tool.dispatch_target
        && JSON.stringify((current.metadata?.required_capabilities || []).slice().sort()) === JSON.stringify((resolved.requiredCapabilities || []).slice().sort())
        && (!current.expiresAt || Number(current.expiresAt) > Date.now()));
    };

    try {
      const result = await executeTool({
        tool,
        args: fullArgs,
        db: env.DB,
        accountId,
        callId,
        context: {
          accountId,
          sourceClient,
          clientId: clean(principal.client_id),
          toolCallId: callId,
          executionStepId: stepId,
          executionId,
          terminalJobId: jobId,
          connectionId: connection?.id || null,
        },
        authorizeTool: async ({ tool: candidate, context }) => {
          if (candidate?.id !== tool.id || clean(context?.accountId) !== accountId
            || clean(context?.connectionId) !== clean(connection?.id)) return false;
          const current = await resolveRegistered(accountId, toolKey, principal);
          if (current.missingScopes?.length) throw fail('insufficient_scope');
          return sameEffectiveTool(current, tool);
        },
        needsApproval: async () => {
          const current = await resolveRegistered(accountId, toolKey, principal);
          if (current.decision?.allowed !== true) throw fail('rc_policy_denied');
          if (current.missingScopes?.length) throw fail('insufficient_scope');
          return Boolean(current.decision.needsApproval);
        },
        requireApproval: async ({ tool: candidate, context }) => candidate?.id === tool.id
          && clean(context?.accountId) === accountId
          && clean(context?.connectionId) === clean(connection?.id)
          && isApproved(),
        resolveDispatcher: () => async ({ tool: dispatchTool, args: dispatchArgs, context }) => {
          const current = await resolveRegistered(accountId, toolKey, principal);
          if (current.missingScopes?.length) throw fail('insufficient_scope');
          if (!sameEffectiveTool(current, tool)) throw fail('rc_tool_policy_changed');
          // A policy update between authorization and dispatch cannot create an
          // unapproved execution. All existing receipt/ownership checks remain.
          if (current.decision.needsApproval && !(await isApproved())) throw fail('AGENTSAM_TOOL_NOT_APPROVED');
          if (dispatchTool.handler_key === 'terminal.execute') {
            const handlers = createHandlers(env, { accountId, sourceClient, remoteControl: true });
            return handlers['terminal.execute']({
              tool: dispatchTool,
              args: { ...dispatchArgs, connection_id: connection.id },
              context: { ...context, accountId, sourceClient, toolCallId: callId, executionStepId: stepId, executionId, terminalJobId: jobId },
            });
          }
          const operation = clean(dispatchTool.handler_key);
          if (CONTROL_HANDLERS.has(operation)) {
            const handlers = createHandlers(env, { accountId, sourceClient, remoteControl: true });
            const handler = handlers[operation];
            if (typeof handler !== 'function') throw fail('rc_control_handler_unavailable');
            return handler({
              tool: dispatchTool,
              args: dispatchArgs,
              context: {
                ...context,
                accountId,
                sourceClient,
                toolCallId: callId,
                executionStepId: stepId,
                executionId,
                terminalJobId: jobId,
                connectionId: connection?.id || null,
              },
            });
          }
          if (!FILESYSTEM_HANDLERS.has(operation)) throw fail('rc_filesystem_operation_unsupported');
          const { connection_id: _connection, approval_id: _approval, ...operationInput } = dispatchArgs;
          if (originalSource) {
            if (operation !== 'filesystem.write' || operationInput.content !== originalSource.descriptor) throw fail('attachment_source_invalid');
            return runtime.invoke({ accountId, lane: connection.lane, connectionId: connection.id,
              operation, input: { path: operationInput.path, overwrite: false },
              binarySource: { bytes: originalSource.bytes, sha256: originalSource.sha256, open: originalSource.open },
            });
          }
          if (parseObject(dispatchTool.handler_config).requires_read_first === true && operation === 'filesystem.patch') {
            const read = await runtime.invoke({
              accountId,
              lane: connection.lane,
              connectionId: connection.id,
              operation: 'filesystem.read',
              input: { path: operationInput.path, max_bytes: 8 * 1024 * 1024 },
            });
            if (!read?.sha256) throw fail('filesystem_read_receipt_missing');
            return runtime.invoke({
              accountId,
              lane: connection.lane,
              connectionId: connection.id,
              operation,
              input: { ...operationInput, expected_sha256: read.sha256 },
            });
          }
          return runtime.invoke({ accountId, lane: connection.lane, connectionId: connection.id, operation, input: operationInput });
        },
      });

      if (connection?.id && result?.connection_id && result.connection_id !== connection.id) throw fail('runtime_connection_mismatch');
      if (isTerminal && result?.job_id && result.job_id !== jobId) throw fail('terminal_job_mismatch');
      if (handler.startsWith('container.')) {
        await reconcileContainerInstances(env, { accountId, connection, operation: handler, input: args, result });
      }
      // rc container.connect mints a daemon PTY: same terminal_sessions
      // spine as desktop/web/CLI, surface rc. Failure is reported on the
      // result, never hidden behind the connect success.
      if (handler === 'container.connect' && connection?.id && result?.session?.id) {
        try {
          const recorded = await recordTerminalSession(env, accountId, {
            surface: 'rc',
            connection_id: connection.id,
            daemon_session_id: result.session.id,
            client_id: args.id,
            cwd: args.cwd,
            shell: args.shell,
            cols: args.cols,
            rows: args.rows,
          });
          result.terminal_session_id = recorded.session?.id || null;
          result.session_record = { state: recorded.created ? 'recorded' : 'reattached', terminal_session_id: recorded.session?.id || null };
        } catch (error) {
          result.terminal_session_id = null;
          result.session_record = { state: 'unavailable', error: String(error?.code || error?.message || 'terminal_session_record_failed') };
        }
      }
      const receipt = outputReceipt(result, tool, jobId, executionId);
      const processStatus = isTerminal ? terminalProcessStatus(result) : null;
      const processFailed = isTerminal && processStatus !== 'completed';
      if (isTerminal) Object.assign(receipt, { status: processStatus, ok: !processFailed, signal: result.signal || null });
      if (isSuperbash) Object.assign(receipt, { operation: 'sam.superbash', script_sha256: result.script_sha256 });
      const finishedAt = Math.floor(Date.now() / 1000);
      await env.DB.prepare(
        "UPDATE agentsam_execution_steps SET status=" + (processFailed ? "'failed'" : "'success'") + ", output_json=?, completed_at=?, latency_ms=?, updated_at=? " +
        "WHERE id=? AND account_id=? AND status='running'"
      ).bind(JSON.stringify(receipt), finishedAt, Math.max(0, Date.now() - startedAt), finishedAt, stepId, accountId).run();
      if (jobId) {
        await env.DB.prepare(
          "UPDATE terminal_jobs SET status=" + (processFailed ? "'failed'" : "'completed'") + ", " +
          "finished_at=COALESCE(finished_at, ?), updated_at=? WHERE id=? AND account_id=? AND status='running'"
        ).bind(finishedAt, finishedAt, jobId, accountId).run();
      }
      await env.DB.prepare(
        "UPDATE agentsam_executions SET status=" + (processFailed ? "'failed'" : "'completed'") + ", completed_at_unix=?, duration_ms=? WHERE id=? AND account_id=? AND status='running'"
      ).bind(finishedAt, Math.max(0, Date.now() - startedAt), executionId, accountId).run();
      // Arrays must stay arrays: spreading one yields a numeric-keyed object and breaks
      // consumers (rc.machines.list health probe, MCP structuredContent.machines).
      const safeResult = Array.isArray(result)
        ? result.map((item) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
          const { account_id: _accountId, ...rest } = item;
          return rest;
        })
        : result && typeof result === 'object' ? { ...result } : { value: result };
      if (!Array.isArray(safeResult)) delete safeResult.account_id;
      return { ok: true, result: safeResult, execution_id: executionId, job_id: jobId, execution_step_id: stepId, tool_call_id: callId, tool_key: tool.tool_key };
    } catch (error) {
      const finishedAt = Math.floor(Date.now() / 1000);
      const code = clean(error?.code || error?.name || 'runtime_execute_failed').slice(0, 160);
      await env.DB.prepare(
        "UPDATE agentsam_execution_steps SET status='failed', error_json=?, completed_at=?, latency_ms=?, updated_at=? " +
        "WHERE id=? AND account_id=? AND status IN ('running','approval_pending','pending')"
      ).bind(JSON.stringify({ code, message: clean(error?.message || error).slice(0, 300) }), finishedAt, Math.max(0, Date.now() - startedAt), finishedAt, stepId, accountId).run().catch(() => {});
      if (jobId) {
        await env.DB.prepare(
          "UPDATE terminal_jobs SET status='failed', failure_code=?, finished_at=?, updated_at=? " +
          "WHERE id=? AND account_id=? AND status IN ('queued','running')"
        ).bind(code, finishedAt, finishedAt, jobId, accountId).run().catch(() => {});
      }
      await env.DB.prepare(
        "UPDATE agentsam_executions SET status='failed', completed_at_unix=?, duration_ms=?, metadata_json=json_set(metadata_json,'$.error_code',?) " +
        "WHERE id=? AND account_id=? AND status IN ('queued','running')"
      ).bind(finishedAt, Math.max(0, Date.now() - startedAt), code, executionId, accountId).run().catch(() => {});
      throw error;
    }
  }

  return Object.freeze({ execute });
}

