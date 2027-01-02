import assert from 'node:assert/strict';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import {
  executeWorkflowAction,
  listWorkflowActionCatalog,
  resolveWorkflowAction,
  workflowActionApprovalBinding,
  approvalMatchesWorkflowAction,
  workflowActionInput,
} from './workflow-action-runtime.js';
import { matchesSchema } from './work-workflow-runtime.js';

const accountId = 'acct_a';
const actorId = 'user_a';
const capabilityKey = 'marketing.campaign.create';
const tool = {
  id: 'tool_campaign_create',
  tool_key: 'brand.campaign.create',
  display_name: 'Create campaign',
  description: 'Create a marketing campaign.',
  account_id: accountId,
  is_global: 0,
  is_active: 1,
  is_degraded: 0,
  plugin_key: 'agentsam-brand',
  plugin_kind: 'mcp',
  plugin_transport: 'remote_jsonrpc',
  handler_type: 'mcp',
  handler_key: 'remote_mcp',
  dispatch_target: 'mcp',
  risk_level: 'medium',
  requires_approval: 0,
  requires_confirmation: 0,
  connector_access_class: 'write',
  input_schema: {
    type: 'object',
    required: ['campaign'],
    properties: {
      campaign: {
        type: 'object',
        required: ['id', 'revision'],
        properties: { id: { type: 'string' }, revision: { type: 'number' } },
      },
    },
  },
  output_schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
};
const plugin = {
  plugin_key: 'agentsam-brand',
  installation_key: 'catalog-v1',
  plugin_kind: 'mcp',
  transport: 'remote_jsonrpc',
  auth_type: 'oauth',
  is_enabled: 1,
  setup_status: 'connected',
  health_status: 'healthy',
};

function fixture(t, overrides = {}) {
  const DB = createSqliteD1();
  DB.exec([
    'CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT,display_name TEXT,type TEXT);',
    'CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,default_account_id TEXT);',
    'CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);',
    'CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,approval_mode TEXT,network_enabled INTEGER,mcp_enabled INTEGER,require_tool_allowlist INTEGER,max_tool_risk TEXT,max_cost_per_call_usd REAL,max_cost_per_session_usd REAL);',
    'CREATE TABLE agentsam_tools(id TEXT PRIMARY KEY,tool_key TEXT,account_id TEXT,is_global INTEGER,is_active INTEGER,is_degraded INTEGER,risk_level TEXT,requires_approval INTEGER,requires_confirmation INTEGER,connector_access_class TEXT,plugin_key TEXT);',
    'CREATE TABLE agentsam_tool_capabilities(tool_id TEXT,capability_key TEXT,requirement_type TEXT,is_primary INTEGER,operations_json TEXT);',
    'CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY,domain TEXT,verb TEXT,description TEXT,is_mutating INTEGER,is_active INTEGER);',
    'CREATE TABLE agentsam_tool_policy(tool_id TEXT PRIMARY KEY,risk_level TEXT,requires_approval INTEGER,requires_confirmation INTEGER,connector_access_class TEXT,dispatch_target TEXT);',
    "INSERT INTO accounts VALUES ('acct_a','active','Account A','organization');",
    "INSERT INTO auth_users VALUES ('user_a','active','acct_a');",
    "INSERT INTO account_memberships VALUES ('acct_a','user_a','owner','active');",
    "INSERT INTO agentsam_account_policy VALUES ('acct_a','ask',1,1,1,'high',2,5);",
  ].join('\n'));
  const selectedTool = { ...tool, ...(overrides.tool || {}) };
  const selectedPlugin = { ...plugin, ...(overrides.plugin || {}) };
  DB.prepare('INSERT INTO agentsam_tools VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(
    selectedTool.id, selectedTool.tool_key, selectedTool.account_id, selectedTool.is_global,
    selectedTool.is_active, selectedTool.is_degraded, selectedTool.risk_level,
    selectedTool.requires_approval, selectedTool.requires_confirmation,
    selectedTool.connector_access_class, selectedTool.plugin_key,
  ).run();
  DB.prepare('INSERT INTO agentsam_tool_capabilities VALUES (?,?,?,?,?)').bind(
    selectedTool.id, overrides.capabilityKey || capabilityKey, 'required', 1, JSON.stringify([overrides.operation || 'campaign.create']),
  ).run();
  DB.prepare('INSERT INTO agentsam_capabilities VALUES (?,?,?,?,?,?)').bind(
    overrides.capabilityKey || capabilityKey, overrides.domain || 'marketing', overrides.operation || 'campaign.create', 'Registered action capability.', 1,
    overrides.capabilityActive === false ? 0 : 1,
  ).run();
  DB.prepare('INSERT INTO agentsam_tool_policy VALUES (?,?,?,?,?,?)').bind(
    selectedTool.id, selectedTool.risk_level, 0, 0, 'write', selectedTool.dispatch_target,
  ).run();
  const registry = { toolsVerified: true, tools: [selectedTool], plugins: [selectedPlugin] };
  const env = { DB };
  const loadPluginRegistry = async () => registry;
  t.after(() => DB.close());
  return { DB, env, registry, selectedTool, selectedPlugin, loadPluginRegistry };
}

function actionNode(overrides = {}) {
  return {
    nodeKey: 'create-campaign',
    kind: 'action',
    title: 'Create campaign',
    description: 'Create the campaign from the approved brief.',
    resolutionMode: 'routed',
    capabilityKey,
    pinnedToolId: null,
    config: {
      authorized_operation: 'campaign.create',
      resource_type: 'campaign',
      resource_id_path: '$.campaign.id',
      resource_revision_path: '$.campaign.revision',
      requires_approval: false,
      ...overrides.config,
    },
    ...overrides,
  };
}

const args = { campaign: { id: 'cmp_12', revision: 7, name: 'Spring launch' } };

test('account action catalog exposes only installed, capability-mapped runtime tools', async t => {
  const f = fixture(t);
  const catalog = await listWorkflowActionCatalog(f.env, accountId, { loadPluginRegistry: f.loadPluginRegistry });
  assert.equal(catalog.available, true);
  assert.equal(catalog.tools.length, 1);
  assert.equal(catalog.tools[0].id, tool.id);
  assert.equal(catalog.tools[0].ready, true);
  // A connected provider avoids extra OAuth; a mutating workflow action
  // still honors the account's ask policy.
  assert.equal(catalog.tools[0].requiresApproval, true);
  assert.deepEqual(catalog.tools[0].operations, ['campaign.create']);
  assert.equal(catalog.capabilities[0].key, capabilityKey);
  assert.equal(catalog.capabilities[0].ready, true);
  assert.equal(catalog.capabilities[0].isMutating, true);
});

test('routed capability resolves the exact registered operation and rejects ambiguity', async t => {
  const f = fixture(t);
  const resolved = await resolveWorkflowAction(f.env, accountId, actionNode(), { loadPluginRegistry: f.loadPluginRegistry });
  assert.equal(resolved.tool.id, tool.id);
  assert.equal(resolved.operation, 'campaign.create');
  assert.equal(resolved.requiresApproval, true);
  const gatedNode = actionNode({ config: { ...actionNode().config, requires_approval: true } });
  assert.equal(
    (await resolveWorkflowAction(f.env, accountId, gatedNode, { loadPluginRegistry: f.loadPluginRegistry })).requiresApproval,
    true,
    'an explicit workflow-node approval gate remains binding',
  );

  const secondTool = { ...tool, id: 'tool_campaign_archive', tool_key: 'brand.campaign.archive', display_name: 'Archive campaign', input_schema: { type: 'object' } };
  f.registry.tools.push(secondTool);
  f.DB.prepare('INSERT INTO agentsam_tools VALUES (?,?,?,?,?,?,?,?,?,?,?)').bind(
    secondTool.id, secondTool.tool_key, accountId, 0, 1, 0, 'medium', 0, 0, 'write', 'agentsam-brand',
  ).run();
  f.DB.prepare('INSERT INTO agentsam_tool_capabilities VALUES (?,?,?,?,?)').bind(
    secondTool.id, capabilityKey, 'required', 0, JSON.stringify(['campaign.archive']),
  ).run();
  f.DB.prepare('INSERT INTO agentsam_tool_policy VALUES (?,?,?,?,?,?)').bind(
    secondTool.id, 'medium', 0, 0, 'write', 'mcp',
  ).run();

  const routedWithoutOperation = actionNode({ config: { ...actionNode().config, authorized_operation: '' } });
  await assert.rejects(
    resolveWorkflowAction(f.env, accountId, routedWithoutOperation, { loadPluginRegistry: f.loadPluginRegistry }),
    /multiple registered tools/,
  );
  const archive = actionNode({ config: { ...actionNode().config, authorized_operation: 'campaign.archive' } });
  assert.equal((await resolveWorkflowAction(f.env, accountId, archive, { loadPluginRegistry: f.loadPluginRegistry })).tool.id, secondTool.id);
});

test('inactive capabilities and unconnected plugin installations fail closed', async t => {
  const inactive = fixture(t, { capabilityActive: false });
  await assert.rejects(
    resolveWorkflowAction(inactive.env, accountId, actionNode(), { loadPluginRegistry: inactive.loadPluginRegistry }),
    /No installed and executable tool|not mapped|No active required capability/,
  );

  const unconnected = fixture(t, { plugin: { setup_status: 'configured' } });
  const catalog = await listWorkflowActionCatalog(unconnected.env, accountId, { loadPluginRegistry: unconnected.loadPluginRegistry });
  assert.equal(catalog.tools[0].ready, false);
  assert.match(catalog.tools[0].availabilityReason, /Connect and verify|No installed and executable tool/);
  await assert.rejects(
    resolveWorkflowAction(unconnected.env, accountId, actionNode(), { loadPluginRegistry: unconnected.loadPluginRegistry }),
    /Connect and verify|No installed and executable tool/,
  );
});

test('workflow action uses one account-wide approval and an exact approval binding', async t => {
  const f = fixture(t);
  const node = actionNode({ config: { ...actionNode().config, requires_approval: true } });
  const resolved = await resolveWorkflowAction(f.env, accountId, node, { loadPluginRegistry: f.loadPluginRegistry });
  const binding = await workflowActionApprovalBinding(node, resolved, args, 3);
  const approval = { approvalId: 'appr_0123456789abcdef0123456789abcdef', decision: 'approved', ...binding };
  let runtimeOptions;
  let execution;
  const createPluginRuntime = async (_env, requestedAccountId, options) => {
    runtimeOptions = options;
    assert.equal(requestedAccountId, accountId);
    return {
      registry: { plugins: [f.selectedPlugin] },
      resolveTool: key => key === tool.tool_key ? f.selectedTool : null,
      execute: async (key, receivedArgs, context) => {
        assert.equal(key, tool.tool_key);
        assert.deepEqual(receivedArgs, args);
        const entry = { tool: f.selectedTool, args: receivedArgs, context };
        assert.equal(await options.authorizeTool(entry), true);
        assert.equal(await options.needsApproval(entry), true);
        assert.equal(await options.requireApproval({ ...entry, context }), true);
        execution = { context, receivedArgs };
        return { id: 'cmp_13', status: 'created' };
      },
    };
  };
  const result = await executeWorkflowAction(f.env, {
    accountId, actorId, node, args, runId: 'wrun_0123456789abcdef', revision: 3, callIndex: 2,
    approval, executionStepId: 'estep_0123456789abcdef', attempt: 2,
  }, { loadPluginRegistry: f.loadPluginRegistry, createPluginRuntime, matchesSchema });
  assert.equal(runtimeOptions.toolKey, tool.tool_key);
  assert.equal(runtimeOptions.enforceAccountPolicy, true);
  assert.equal(runtimeOptions.materializeCloudflare, false);
  assert.equal(result.output.id, 'cmp_13');
  assert.equal(execution.context.sourceClient, 'workflow-canvas');
  assert.equal(execution.context.capabilityKey, capabilityKey);
  assert.equal(execution.context.authorizedOperation, 'campaign.create');
  assert.equal(execution.context.resource.id, 'cmp_12');
  assert.equal(execution.context.agentRunId, null);
  assert.equal(execution.context.workflowRunId, 'wrun_0123456789abcdef');
  assert.equal(execution.context.executionStepId, 'estep_0123456789abcdef');
  assert.equal(execution.context.workflowNodeKey, 'create-campaign');
  assert.equal(execution.context.workflowRevision, 3);
  assert.equal(execution.context.idempotencyKey, 'workflow:wrun_0123456789abcdef:3:create-campaign:attempt:2');
  assert.equal(execution.context.workflowApproval.approvalId, approval.approvalId);
});

test('a decision for a different resource cannot authorize a workflow action', async t => {
  const f = fixture(t);
  const node = actionNode({ config: { ...actionNode().config, requires_approval: true } });
  const resolved = await resolveWorkflowAction(f.env, accountId, node, { loadPluginRegistry: f.loadPluginRegistry });
  const binding = await workflowActionApprovalBinding(node, resolved, args, 3);
  let runtimeCreated = false;
  await assert.rejects(
    executeWorkflowAction(f.env, {
      accountId, actorId, node, args, runId: 'wrun_0123456789abcdef', revision: 3,
      approval: { decision: 'approved', ...binding, resourceId: 'another-campaign' },
    }, {
      loadPluginRegistry: f.loadPluginRegistry,
      createPluginRuntime: async () => { runtimeCreated = true; throw new Error('must not run'); },
      matchesSchema,
    }),
    /exact tool, operation, resource and workflow revision/,
  );
  assert.equal(runtimeCreated, false);
});

test('Completeful native actions can use the account Vault selector without embedding a secret or requiring an env key', async t => {
  const completefulTool = {
    ...tool,
    id: 'tool_completeful_order_quote',
    tool_key: 'completeful_order_quote',
    plugin_key: 'completeful',
    plugin_kind: 'native',
    plugin_transport: 'native',
    handler_type: 'integrations',
    handler_key: 'completeful',
    dispatch_target: 'native',
    connector_access_class: 'read',
    risk_level: 'low',
  };
  const completefulPlugin = {
    plugin_key: 'completeful',
    installation_key: 'default',
    plugin_kind: 'native',
    transport: 'native',
    auth_type: 'api_key_secret',
    secret_ref: 'completeful',
    is_enabled: 1,
    setup_status: 'unconfigured',
    health_status: 'unknown',
  };
  const f = fixture(t, { tool: completefulTool, plugin: completefulPlugin });
  const catalog = await listWorkflowActionCatalog(f.env, accountId, { loadPluginRegistry: f.loadPluginRegistry });
  assert.equal(catalog.tools[0].ready, true);
  assert.equal(catalog.tools[0].dispatchTarget, 'native');
  const resolved = await resolveWorkflowAction(f.env, accountId, actionNode(), { loadPluginRegistry: f.loadPluginRegistry });
  assert.equal(resolved.tool.plugin_key, 'completeful');
  assert.equal(resolved.plugin.secret_ref, 'completeful');
});

test('Superbash approval binds exact source, connection, cwd, and timeout; hook payload cannot replace graph script', async () => {
  const args = { connection_id: 'conn_test', cwd: '/repo', script: 'git status --short', timeout_ms: 1000 };
  const node = { kind: 'action', nodeKey: 'bash', config: { action_input: args }, timeoutMs: 2000 };
  const resolved = { tool: { id: 'ast_sam_superbash', tool_key: 'agentsam.sam.superbash' }, mapping: { capability_key: 'terminal.execute' }, operation: 'sam.superbash', effectiveTool: { risk_level: 'high' } };
  const selected = workflowActionInput(node, resolved, { script: 'untrusted webhook payload' });
  assert.deepEqual(selected, args);
  const binding = await workflowActionApprovalBinding(node, resolved, selected, 3);
  const approval = { decision: 'approved', ...binding };
  assert.match(binding.inputDigest, /^[0-9a-f]{64}$/);
  assert.equal(await approvalMatchesWorkflowAction(approval, node, resolved, args, 3), true);
  for (const change of [{ script: 'echo different' }, { cwd: '/other' }, { connection_id: 'conn_other' }, { timeout_ms: 1001 }]) {
    assert.equal(await approvalMatchesWorkflowAction(approval, node, resolved, { ...args, ...change }, 3), false);
  }
  assert.equal(await approvalMatchesWorkflowAction({ ...approval, inputDigest: null }, node, resolved, args, 3), false);
  await assert.rejects(workflowActionApprovalBinding(node, resolved, { ...args, timeout_ms: 3000 }, 3), /exceeds the workflow step budget/);
});

test('registered Superbash workflow dispatch returns a bounded process failure receipt for the exact approved script', async t => {
  const f = fixture(t, {
    capabilityKey: 'terminal.execute', operation: 'sam.superbash', domain: 'terminal',
    tool: { tool_key: 'agentsam.sam.superbash', id: 'tool_superbash', plugin_key: 'agentsam-rc',
      plugin_kind: 'native', plugin_transport: 'native', handler_type: 'internal', handler_key: 'terminal.execute',
      dispatch_target: 'native', risk_level: 'high', input_schema: { type: 'object' }, output_schema: { type: 'object' } },
    plugin: { plugin_key: 'agentsam-rc', plugin_kind: 'native', transport: 'native', auth_type: 'none' },
  });
  const input = { connection_id: 'conn_fixture', cwd: '/repo', script: 'exit 7', timeout_ms: 1000 };
  const node = actionNode({ nodeKey: 'bash', capabilityKey: 'terminal.execute',
    config: { authorized_operation: 'sam.superbash', action_input: input, requires_approval: true } });
  const resolved = await resolveWorkflowAction(f.env, accountId, node, { loadPluginRegistry: f.loadPluginRegistry });
  const approval = { decision: 'approved', ...await workflowActionApprovalBinding(node, resolved, input, 3) };
  let dispatches = 0;
  await assert.rejects(executeWorkflowAction(f.env, {
    accountId, actorId, node, args: input, runId: 'wrun_fixture', revision: 3, approval,
  }, {
    loadPluginRegistry: f.loadPluginRegistry, matchesSchema,
    createPluginRuntime: async (_env, _accountId, options) => ({
      resolveTool: () => f.selectedTool,
      execute: async (_key, args, context) => {
        dispatches++;
        assert.equal(await options.requireApproval({ context }), true);
        assert.deepEqual(args, input);
        return { ok: false, job_id: 'tjob_fixture', connection_id: input.connection_id,
          script_sha256: 'a'.repeat(64), exit_code: 7, timed_out: false, output_available: true,
          stdout: 'not in bounded failure receipt', stderr: 'also not in receipt' };
      },
    }),
  }), error => {
    assert.equal(error.code, 'superbash_failed');
    assert.deepEqual(error.executionReceipt, { job_id: 'tjob_fixture', connection_id: 'conn_fixture',
      script_sha256: 'a'.repeat(64), status: 'failed', exit_code: 7, timed_out: false, signal: null, output_available: true });
    return true;
  });
  assert.equal(dispatches, 1);
});
