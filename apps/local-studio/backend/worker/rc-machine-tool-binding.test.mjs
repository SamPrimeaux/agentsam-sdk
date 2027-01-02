import test from 'node:test';
import assert from 'node:assert/strict';
import { createRcMachineToolBinding } from './terminal-tool-authorization.js';

const accountId = 'acct_test';
const principal = {
  account_id: accountId,
  client_id: 'client_test',
  sub: 'user_test',
  scopes: ['terminal.read', 'terminal.execute'],
};
const connection = {
  id: 'conn_test',
  name: 'Test Mac',
  instance_id: 'instance_test',
  lane: 'local',
  execution_lane: 'local',
  runtime_adapter: 'agentsamd',
  substrate: 'host',
  is_active: 1,
  is_default: 1,
};

function registeredTool(toolKey, overrides = {}) {
  const defaults = {
    id: 'tool_' + toolKey.replace(/[^a-z0-9]/gi, '_'),
    tool_key: toolKey,
    plugin_key: 'agentsam-rc',
    tool_name: toolKey,
    display_name: toolKey,
    handler_key: 'filesystem.write',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.write' }),
    capability_key: 'file.write',
    requires_approval: 1,
    requires_confirmation: 0,
    risk_level: 'high',
  };
  const tool = { ...defaults, ...overrides };
  tool.required_capabilities = overrides.required_capabilities || [tool.capability_key];
  let overrideConfig = {};
  try {
    const parsed = typeof tool.handler_config === 'string' ? JSON.parse(tool.handler_config) : tool.handler_config;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) overrideConfig = parsed;
  } catch {}
  const isTerminal = tool.handler_key === 'terminal.execute';
  const isFilesystem = ['filesystem.list', 'filesystem.read', 'filesystem.write', 'filesystem.patch', 'filesystem.mkdir', 'filesystem.rename'].includes(tool.handler_key);
  const mcpName = tool.tool_key.startsWith('agentsam.rc.fs.') ? tool.tool_key.replace('agentsam.', '') : undefined;
  tool.handler_config = JSON.stringify(isTerminal || isFilesystem ? {
    runtime_contract: 'agentsam.runtime.v1',
    execution_lane: 'local',
    connection_source: 'account_registry',
    connection_selection: isTerminal ? 'account_default' : 'explicit',
    allow_connection_override: true,
    operation: tool.handler_key,
    ...(mcpName ? { mcp_name: mcpName } : {}),
    ...overrideConfig,
    operation: tool.handler_key,
  } : overrideConfig);
  return tool;
}

function fakeDb({ jobClaimChanges = 1, executionClaimChanges = 1, stepClaimChanges = 1, jobStatus = 'completed', executionStatus = 'completed' } = {}) {
  const statements = [];
  let executionId = null;
  let jobId = null;
  let stepId = null;
  const state = { jobClaimChanges, executionClaimChanges, stepClaimChanges, jobStatus, executionStatus, existingApprovalId: null };
  const db = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) {
          params = values;
          return statement;
        },
        async run() {
          statements.push({ sql, params });
          if (sql.includes('INSERT INTO agentsam_executions')) executionId = params[0];
          if (sql.includes('INSERT INTO terminal_jobs')) jobId = params[0];
          if (sql.includes('INSERT INTO agentsam_execution_steps')) stepId = params[0];
          if (sql.includes("UPDATE terminal_jobs SET status='running'")) return { meta: { changes: state.jobClaimChanges } };
          if (sql.includes("UPDATE agentsam_executions SET status='running'")) return { meta: { changes: state.executionClaimChanges } };
          if (sql.includes("UPDATE agentsam_execution_steps SET status='running'")) return { meta: { changes: state.stepClaimChanges } };
          return { meta: { changes: 1 } };
        },
        async first() {
          statements.push({ sql, params });
          if (sql.includes('SELECT a.id FROM agentsam_approval_queue a JOIN')) return state.existingApprovalId ? {id: state.existingApprovalId} : null;
          if (sql.includes('SELECT execution_id FROM agentsam_execution_steps')) return { execution_id: executionId };
          if (sql.includes('SELECT status FROM terminal_jobs')) return { status: state.jobStatus };
          if (sql.includes('SELECT status FROM agentsam_executions')) return { status: state.executionStatus };
          return null;
        },
        async all() {
          statements.push({ sql, params });
          return { results: [] };
        },
      };
      return statement;
    },
  };
  return {
    db,
    statements,
    state,
    get executionId() { return executionId; },
    get jobId() { return jobId; },
    get stepId() { return stepId; },
  };
}

function harness({ tool, decision = { allowed: true, needsApproval: false }, jobClaimChanges = 1, executionClaimChanges = 1,
  stepClaimChanges = 1, jobStatus = 'completed', executionStatus = 'completed', runtimeConnection = connection, terminalResult = {}, notifyResult = { ok: true, delivered: ['push'] }, decisionOnNotify = null } = {}) {
  const database = fakeDb({ jobClaimChanges, executionClaimChanges, stepClaimChanges, jobStatus, executionStatus });
  const operations = [];
  const terminalCalls = [];
  let approvalInput = null;
  let approvalState = null;
  let executeCount = 0;
  const runtime = {
    async list() {
      return [runtimeConnection];
    },
    async select({ accountId: owner, lane, connectionId, operation }) {
      assert.equal(owner, accountId);
      if (connectionId && connectionId !== runtimeConnection.id) {
        throw Object.assign(new Error('runtime_connection_not_found'), { code: 'runtime_connection_not_found' });
      }
      const selectedLane = runtimeConnection.execution_lane || runtimeConnection.lane;
      if (lane && lane !== selectedLane) {
        throw Object.assign(new Error('runtime_connection_not_selectable'), { code: 'runtime_connection_not_selectable' });
      }
      const supported = runtimeConnection.runtime_adapter === 'agentsamd'
        ? operation === 'terminal.execute' || operation.startsWith('filesystem.') || operation.startsWith('process.') || operation.startsWith('container.')
        : runtimeConnection.runtime_adapter === 'execos_legacy'
          ? operation === 'terminal.execute'
          : runtimeConnection.runtime_adapter === 'provider_native'
            ? operation === 'terminal.execute' && Boolean(runtimeConnection.runtime_tools?.['runtime.exec'])
            : false;
      if (!supported) {
        throw Object.assign(new Error('runtime_operation_unsupported'), { code: 'runtime_operation_unsupported' });
      }
      return { ...runtimeConnection, lane: selectedLane, execution_lane: selectedLane };
    },
    async invoke(input) {
      operations.push(input);
      if (input.operation === 'filesystem.read') {
        return { path: input.input.path, content: 'old value', sha256: 'sha256-before' };
      }
      if (input.operation === 'filesystem.patch') {
        return { path: input.input.path, changed: true, sha256: 'sha256-after' };
      }
      if (input.operation === 'filesystem.write') {
        return { path: input.input.path, written: true, sha256: 'sha256-written' };
      }
      return { path: input.input?.path || '~', entries: [] };
    },
  };
  const resolveRegisteredTool = async (_accountId, toolKey, principalForCall) => {
    assert.equal(toolKey, tool.tool_key);
    const requiredCapabilities = tool.required_capabilities || [tool.capability_key];
    const hasGrant = principalForCall?.kind === 'oauth' && Boolean(principalForCall.client_id);
    const granted = new Set(principalForCall?.scopes || []);
    const missingScopes = hasGrant ? requiredCapabilities.filter((capability) => !granted.has(capability)) : [];
    return {
      tool,
      requiredCapabilities,
      missingScopes,
      // OAuth scope failures are not approval decisions. The production
      // resolver returns missingScopes separately and the executor rejects them.
      decision: { ...decision },
    };
  };
  const requestApproval = async (input) => {
    approvalInput = input;
    approvalState = {
      id: 'appr_test',
      accountId,
      toolId: input.tool_id,
      toolKey: input.tool_key,
      handlerKey: input.handler_key,
      metadata: input.metadata,
      terminalJobId: input.terminal_job_id,
      executionStepId: input.execution_step_id,
      toolCallId: input.tool_call_id,
      status: 'pending',
      expiresAt: Date.now() + 60_000,
    };
    return { id: approvalState.id };
  };
  const notices = [];
  const notify = async (event) => { notices.push(event); if (decisionOnNotify) approvalState.status = decisionOnNotify; return notifyResult; };
  const getApproval = async (id, owner) => {
    assert.equal(id, 'appr_test');
    assert.equal(owner, accountId);
    return approvalState;
  };
  const executeTool = async (options) => {
    executeCount += 1;
    assert.equal(typeof options.authorizeTool, 'function');
    assert.equal(typeof options.requireApproval, 'function');
    assert.equal(await options.authorizeTool({ tool: options.tool, args: options.args, context: options.context }), true);
    const needsApproval = await options.needsApproval({ tool: options.tool, args: options.args, context: options.context });
    if (needsApproval) {
      assert.equal(await options.requireApproval({ tool: options.tool, args: options.args, context: options.context }), true);
    }
    return options.resolveDispatcher()({ tool: options.tool, args: options.args, context: options.context });
  };
  const createTerminalRuntimeHandlers = () => ({
    'terminal.execute': async ({ args, context }) => {
      terminalCalls.push({ handler: 'terminal.execute', args, context });
      return {
        job_id: args.job_id,
        connection_id: args.connection_id,
        exit_code: 0,
        stdout: 'remote execution ok',
        stderr: '',
        output_available: true,
        ...terminalResult,
      };
    },
    'terminal.machine.list': async ({ args, context }) => {
      terminalCalls.push({ handler: 'terminal.machine.list', args, context });
      return [{ instanceId: 'inst_a', account_id: 'must_not_leak', connectionId: 'conn_a' }, { instanceId: 'inst_b', connectionId: 'conn_b' }];
    },
    'terminal.machine.pair': async ({ args, context }) => {
      terminalCalls.push({ handler: 'terminal.machine.pair', args, context });
      return { instanceId: 'instance_new', connectionId: 'conn_new', code: 'one-time-pairing-code', expiresAt: 123456 };
    },
    'terminal.machine.update': async ({ args, context }) => {
      terminalCalls.push({ handler: 'terminal.machine.update', args, context });
      return { connectionId: args.connection_id, name: args.name, ok: true };
    },
    'terminal.output.get': async ({ args, context }) => {
      terminalCalls.push({ handler: 'terminal.output.get', args, context });
      return { id: args.job_id, output_available: true, stream: args.stream || 'stdout', offset: args.offset || 0, next_offset: 4, total_chars: 4, has_more: false, text: 'pwd\\n' };
    },
  });
  const binding = createRcMachineToolBinding(
    { DB: database.db },
    runtime,
    { resolveRegisteredTool, requestApproval, getApproval, executeTool, createTerminalRuntimeHandlers, notify, approvalWaitMs: 0 },
  );
  return {
    binding, database, operations, terminalCalls, notices,
    get approvalInput() { return approvalInput; },
    get approvalState() { return approvalState; },
    set approvalStatus(status) { approvalState.status = status; },
    get executeCount() { return executeCount; },
  };
}

test('OAuth-granted read capability executes without a per-call prompt', async () => {
  const tool = registeredTool('agentsam.rc.fs.list', {
    handler_key: 'filesystem.list',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.list' }),
    capability_key: 'file.read',
    required_capabilities: ['file.read'],
    risk_level: 'low',
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: false } });
  const grantedPrincipal = { ...principal, kind: 'oauth', scopes: [...principal.scopes, 'file.read'] };
  const result = await h.binding.execute({
    accountId, principal: grantedPrincipal, connection, toolKey: tool.tool_key,
    mcpName: 'rc.fs.list', args: { path: '~', depth: 1, limit: 10 },
  });

  assert.equal(result.ok, true);
  assert.equal(h.approvalInput, null, 'the accepted connection grant is already authorization');
  assert.equal(h.executeCount, 1);
  assert.equal(h.operations[0].operation, 'filesystem.list');
});

test('a missing OAuth capability scope returns insufficient_scope without creating an approval', async () => {
  const tool = registeredTool('agentsam.rc.fs.write', {
    handler_key: 'filesystem.write',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.write' }),
    capability_key: 'file.write',
    required_capabilities: ['file.write'],
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: false } });
  const incompletePrincipal = { ...principal, kind: 'oauth', scopes: [...principal.scopes] };
  const result = await h.binding.execute({
    accountId, principal: incompletePrincipal, connection, toolKey: tool.tool_key,
    mcpName: 'rc.fs.write', args: { path: '/tmp/scope-probe.txt', content: 'not dispatched' },
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'insufficient_scope');
  assert.deepEqual(result.missing_scopes, ['file.write']);
  assert.deepEqual(result.required_capabilities, ['file.write']);
  assert.equal(result.authorization_action, 'reauthorize_connection');
  assert.equal(h.approvalInput, null, 'OAuth scope failure must never enter the human approval queue');
  assert.equal(h.executeCount, 0);
  assert.equal(h.database.statements.some(({ sql }) => sql.includes('INSERT INTO agentsam_executions')), false);
  assert.equal(h.database.statements.some(({ sql }) => sql.includes('INSERT INTO agentsam_approval_queue')), false);
});

test('a reauthorized OAuth connection executes a write capability without a per-call approval in Auto mode', async () => {
  const tool = registeredTool('agentsam.rc.fs.write', {
    handler_key: 'filesystem.write',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.write' }),
    capability_key: 'file.write',
    required_capabilities: ['file.write'],
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: false } });
  const reauthorizedPrincipal = { ...principal, kind: 'oauth', scopes: [...principal.scopes, 'file.write'] };
  const result = await h.binding.execute({
    accountId, principal: reauthorizedPrincipal, connection, toolKey: tool.tool_key,
    mcpName: 'rc.fs.write', args: { path: '/tmp/scope-probe.txt', content: 'authorized' },
  });

  assert.equal(result.ok, true);
  assert.equal(h.approvalInput, null);
  assert.equal(h.executeCount, 1);
  assert.equal(h.operations[0].operation, 'filesystem.write');
});

test('account-wide Ask policy still requires central approval when OAuth scope is granted', async () => {
  const tool = registeredTool('agentsam.rc.fs.write', {
    handler_key: 'filesystem.write',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.write' }),
    capability_key: 'file.write',
    required_capabilities: ['file.write'],
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const grantedPrincipal = { ...principal, kind: 'oauth', scopes: [...principal.scopes, 'file.write'] };
  const result = await h.binding.execute({
    accountId, principal: grantedPrincipal, connection, toolKey: tool.tool_key,
    mcpName: 'rc.fs.write', args: { path: '/tmp/scope-probe.txt', content: 'ask mode' },
  });

  assert.equal(result.ok, false);
  assert.equal(result.error, 'approval_required');
  assert.ok(result.approval_id);
  assert.deepEqual(h.approvalInput.metadata.required_capabilities, ['file.write']);
  assert.equal('missing_scopes' in h.approvalInput.metadata, false);
  assert.equal(h.executeCount, 0);
});

test('registered filesystem writes create one shared job, execution, step and approval before dispatch', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const first = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
    args: { path: '/tmp/example.txt', content: 'hello from AgentSam' },
  });

  assert.equal(first.ok, false);
  assert.equal(first.error, 'approval_required');
  assert.ok(first.approval_id);
  assert.equal(first.job_id, null, 'filesystem operations use generic executions, not terminal_jobs');
  assert.ok(first.execution_id.startsWith('exec_'));
  assert.ok(first.execution_step_id.startsWith('estep_'));
  assert.equal(h.executeCount, 0);
  assert.equal(h.operations.length, 0);

  assert.equal(h.approvalInput.account_id, accountId);
  assert.equal(h.approvalInput.approval_type, 'tool');
  assert.equal(h.approvalInput.tool_id, tool.id);
  assert.equal(h.approvalInput.tool_key, tool.tool_key);
  assert.equal(h.approvalInput.terminal_job_id, null);
  assert.equal(h.approvalInput.execution_step_id, first.execution_step_id);
  assert.equal(h.approvalInput.metadata.client_id, principal.client_id);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO agentsam_executions')), true);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO terminal_jobs')), false);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO agentsam_execution_steps') && entry.sql.includes('execution_id')), true);

  h.approvalStatus = 'approved';
  const resumed = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
    args: { path: '/tmp/example.txt', content: 'hello from AgentSam' },
    approvalId: first.approval_id,
  });

  assert.equal(resumed.ok, true);
  assert.equal(resumed.job_id, null);
  assert.equal(resumed.execution_id, first.execution_id);
  assert.equal(resumed.execution_step_id, first.execution_step_id);
  assert.equal(resumed.tool_call_id, h.approvalInput.tool_call_id);
  assert.equal(h.executeCount, 1);
  assert.equal(h.operations.length, 1);
  assert.equal(h.operations[0].operation, 'filesystem.write');
  assert.equal(h.database.statements.some((entry) => entry.sql.includes("UPDATE terminal_jobs SET status='running'")), false);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes("UPDATE agentsam_execution_steps SET status='running'")), true);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes("UPDATE agentsam_executions SET status='running'")), true);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes("UPDATE agentsam_execution_steps SET status='success'")), true);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes("UPDATE agentsam_executions SET status='completed'")), true);
});

test('approved filesystem edit is one governed tool call with a read-before-patch hash guard', async () => {
  const tool = registeredTool('agentsam.rc.fs.edit', {
    handler_key: 'filesystem.patch',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.edit', requires_read_first: true }),
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const first = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.edit',
    args: { path: '/tmp/example.txt', old_text: 'old value', new_text: 'new value' },
  });
  assert.equal(first.error, 'approval_required');

  h.approvalStatus = 'approved';
  const result = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.edit',
    args: { path: '/tmp/example.txt', old_text: 'old value', new_text: 'new value' },
    approvalId: first.approval_id,
  });

  assert.equal(result.ok, true);
  assert.equal(result.job_id, null);
  assert.ok(result.execution_id);
  assert.deepEqual(h.operations.map((entry) => entry.operation), ['filesystem.read', 'filesystem.patch']);
  assert.equal(h.operations[1].input.expected_sha256, 'sha256-before');
});

test('terminal execution reuses the approved terminal_jobs row instead of creating a second job', async () => {
  const tool = registeredTool('agentsam_terminal_local', {
    handler_key: 'terminal.execute',
    handler_config: JSON.stringify({ execution_lane: 'local' }),
    requires_approval: 1,
    capability_key: 'terminal.execute',
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const args = { command: 'pwd', cwd: '/tmp/agentsam-sdk', timeout_ms: 20000 };
  const first = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'agentsam_terminal_local', args,
  });
  assert.equal(first.error, 'approval_required');
  assert.equal(h.approvalInput.approval_type, 'terminal');

  h.approvalStatus = 'approved';
  const result = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'agentsam_terminal_local',
    args, approvalId: first.approval_id,
  });

  assert.equal(result.ok, true);
  assert.equal(h.terminalCalls.length, 1);
  assert.equal(h.terminalCalls[0].context.terminalJobId, h.database.jobId);
  assert.equal(h.terminalCalls[0].args.connection_id, connection.id);
  assert.equal(h.terminalCalls[0].context.toolCallId, h.approvalInput.tool_call_id);
});

test('read-only filesystem operation uses the registry and ledger without inventing an approval', async () => {
  const tool = registeredTool('agentsam.rc.fs.list', {
    handler_key: 'filesystem.list',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.list' }),
    capability_key: 'file.read',
    requires_approval: 0,
    risk_level: 'low',
  });
  const h = harness({ tool });
  const result = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.list',
    args: { path: '~', depth: 2, limit: 50 },
  });
  assert.equal(result.ok, true);
  assert.equal(result.job_id, null);
  assert.ok(result.execution_id);
  assert.equal(h.approvalInput, null);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO terminal_jobs')), false);
  assert.equal(h.operations.length, 1);
  assert.equal(h.operations[0].operation, 'filesystem.list');
  assert.equal(h.executeCount, 1);
});

test('terminal local lane selects the account default when connection_id is omitted', async () => {
  const tool = registeredTool('agentsam_terminal_local', {
    handler_key: 'terminal.execute',
    capability_key: 'terminal.execute',
    required_capabilities: ['terminal.execute'],
    requires_approval: 1,
    handler_config: JSON.stringify({ execution_lane: 'local' }),
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const result = await h.binding.execute({
    accountId, principal, toolKey: tool.tool_key, mcpName: 'agentsam_terminal_local',
    args: { command: 'pwd' },
  });

  assert.equal(result.error, 'approval_required');
  assert.equal(h.approvalInput.metadata.connection_id, connection.id);
  assert.equal(h.approvalInput.metadata.lane, 'local');
  assert.equal(h.approvalInput.terminal_job_id, h.database.jobId);
});

test('remote terminal lane accepts a supported provider-native runtime without falling back across lanes', async () => {
  const remote = {
    id: 'conn_remote',
    name: 'Remote Worker',
    instance_id: 'instance_remote',
    lane: 'remote',
    execution_lane: 'remote',
    runtime_adapter: 'provider_native',
    substrate: 'vm',
    runtime_tools: { 'runtime.exec': true },
    is_active: 1,
    is_default: 1,
  };
  const tool = registeredTool('agentsam_terminal_remote', {
    handler_key: 'terminal.execute',
    capability_key: 'terminal.execute',
    required_capabilities: ['terminal.execute'],
    requires_approval: 1,
    handler_config: JSON.stringify({ execution_lane: 'remote' }),
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true }, runtimeConnection: remote });
  const result = await h.binding.execute({
    accountId, principal, toolKey: tool.tool_key, mcpName: 'agentsam_terminal_remote',
    args: { command: 'hostname' },
  });

  assert.equal(result.error, 'approval_required');
  assert.equal(h.approvalInput.metadata.connection_id, 'conn_remote');
  assert.equal(h.approvalInput.metadata.lane, 'remote');
  assert.equal(h.approvalInput.terminal_job_id, h.database.jobId);
});

test('machine list result stays an array and drops account_id from each entry', async () => {
  const tool = registeredTool('agentsam.rc.machines.list', {
    handler_key: 'terminal.machine.list',
    capability_key: 'terminal.read',
    required_capabilities: ['terminal.read'],
    requires_approval: 0,
    risk_level: 'low',
    handler_config: '{}',
  });
  const h = harness({ tool });
  const result = await h.binding.execute({
    accountId, principal: { ...principal, scopes: [...principal.scopes, 'terminal.read'] },
    toolKey: tool.tool_key, mcpName: 'rc.machines.list', args: {},
  });
  assert.equal(result.ok, true);
  assert.equal(Array.isArray(result.result), true, 'array results must not be spread into a numeric-keyed object');
  assert.equal(result.result.length, 2);
  assert.equal(result.result.some((entry) => 'account_id' in entry), false);
  assert.equal(result.result[0].connectionId, 'conn_a');
});

test('machine pairing uses the account-scoped approval ledger without inventing a terminal connection or job', async () => {
  const tool = registeredTool('agentsam.rc.machine.pair', {
    handler_key: 'terminal.machine.pair',
    capability_key: 'terminal.manage',
    required_capabilities: ['terminal.manage'],
    requires_approval: 1,
    requires_confirmation: 1,
    risk_level: 'high',
    handler_config: '{}',
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const args = { name: 'New Mac', execution_lane: 'local', substrate: 'host' };
  const first = await h.binding.execute({
    accountId, principal: { ...principal, scopes: [...principal.scopes, 'terminal.manage'] },
    toolKey: tool.tool_key, mcpName: 'rc.machine.pair', args,
  });

  assert.equal(first.error, 'approval_required');
  assert.equal(first.job_id, null);
  assert.equal(h.approvalInput.approval_type, 'tool');
  assert.equal(h.approvalInput.metadata.connection_id, null);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO terminal_jobs')), false);
  assert.equal(h.terminalCalls.length, 0);

  h.approvalStatus = 'approved';
  const resumed = await h.binding.execute({
    accountId, principal: { ...principal, scopes: [...principal.scopes, 'terminal.manage'] },
    toolKey: tool.tool_key, mcpName: 'rc.machine.pair', args, approvalId: first.approval_id,
  });

  assert.equal(resumed.ok, true);
  assert.equal(resumed.result.code, 'one-time-pairing-code', 'the one-time code is returned to the caller');
  assert.equal(h.terminalCalls.length, 1);
  assert.equal(h.terminalCalls[0].handler, 'terminal.machine.pair');
  const receipt = h.database.statements.find((entry) => entry.sql.includes("UPDATE agentsam_execution_steps SET status='success'"));
  assert.ok(receipt);
  assert.equal(receipt.params[0].includes('one-time-pairing-code'), false, 'the one-time code is never persisted in the execution receipt');
});

test('terminal output retrieval is account-scoped, ledgered and does not require a machine connection', async () => {
  const tool = registeredTool('agentsam_terminal_output_get', {
    handler_key: 'terminal.output.get',
    capability_key: 'terminal.read',
    requires_approval: 0,
    risk_level: 'low',
    handler_config: JSON.stringify({ runtime_contract: 'agentsam.terminal-output.v1' }),
  });
  const h = harness({ tool });
  const result = await h.binding.execute({
    accountId, principal, toolKey: tool.tool_key, mcpName: 'agentsam_terminal_output_get',
    args: { job_id: 'tjob_12345678', stream: 'stdout', offset: 0, limit: 12000 },
  });

  assert.equal(result.ok, true);
  assert.equal(result.result.text, 'pwd\\n');
  assert.equal(h.terminalCalls[0].handler, 'terminal.output.get');
  assert.equal(h.terminalCalls[0].context.accountId, accountId);
  assert.equal(h.terminalCalls[0].context.connectionId, null);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO terminal_jobs')), false);
  const receipt = h.database.statements.find((entry) => entry.sql.includes("UPDATE agentsam_execution_steps SET status='success'"));
  assert.ok(receipt);
  assert.equal(receipt.params[0].includes('pwd\\n'), false, 'terminal output is not copied into the execution receipt');
});

test('machine management can request changes to an inactive connection without requiring a live runtime transport', async () => {
  const tool = registeredTool('agentsam.rc.machine.update', {
    handler_key: 'terminal.machine.update',
    capability_key: 'terminal.manage',
    required_capabilities: ['terminal.manage'],
    requires_approval: 1,
    risk_level: 'medium',
    handler_config: '{}',
  });
  const inactive = { ...connection, is_active: 0 };
  const h = harness({ tool, decision: { allowed: true, needsApproval: true }, runtimeConnection: inactive });
  const result = await h.binding.execute({
    accountId, principal: { ...principal, scopes: [...principal.scopes, 'terminal.manage'] },
    toolKey: tool.tool_key, mcpName: 'rc.machine.update',
    args: { connection_id: connection.id, name: 'Renamed Mac' },
  });

  assert.equal(result.error, 'approval_required');
  assert.equal(h.approvalInput.metadata.connection_id, connection.id);
  assert.equal(h.database.statements.some((entry) => entry.sql.includes('INSERT INTO terminal_jobs')), false);
});

test('a completed approved filesystem execution cannot be replayed', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({ tool, decision: { allowed: true, needsApproval: true }, executionClaimChanges: 0, executionStatus: 'completed' });
  const first = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
    args: { path: '/tmp/replay.txt', content: 'once' },
  });
  h.approvalStatus = 'approved';
  const resumed = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
    args: { path: '/tmp/replay.txt', content: 'once' },
    approvalId: first.approval_id,
  });
  assert.equal(resumed.error, 'execution_not_runnable');
  assert.equal(h.executeCount, 0);
});

test('RC machine binding rejects an adapter that does not implement the requested filesystem operation', async () => {
  const tool = registeredTool('agentsam.rc.fs.read', {
    handler_key: 'filesystem.read',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.read' }),
    capability_key: 'file.read',
    requires_approval: 0,
  });
  const execOnlyConnection = { ...connection, runtime_adapter: 'execos_legacy' };
  const h = harness({ tool, runtimeConnection: execOnlyConnection });
  await assert.rejects(() => h.binding.execute({
    accountId, principal,
    connection: execOnlyConnection,
    toolKey: tool.tool_key, mcpName: 'rc.fs.read', args: { path: '/tmp/a' },
  }), (error) => error.code === 'runtime_operation_unsupported');
  assert.equal(h.executeCount, 0);
});

test('RC machine binding accepts ExecOS for terminal execution when that adapter supports the operation', async () => {
  const remoteConnection = {
    ...connection,
    id: 'conn_execos',
    lane: 'remote',
    execution_lane: 'remote',
    runtime_adapter: 'execos_legacy',
  };
  const tool = registeredTool('agentsam_terminal_remote', {
    handler_key: 'terminal.execute',
    capability_key: 'terminal.execute',
    handler_config: JSON.stringify({ execution_lane: 'remote' }),
    requires_approval: 0,
  });
  const h = harness({ tool, runtimeConnection: remoteConnection });
  const result = await h.binding.execute({
    accountId, principal,
    toolKey: tool.tool_key, mcpName: 'agentsam_terminal_remote',
    args: { command: 'pwd' },
  });
  assert.equal(result.ok, true);
  assert.equal(h.terminalCalls[0].args.connection_id, 'conn_execos');
});

test('auto policy executes OAuth-authorized writes despite legacy tool approval metadata', async () => {
  const tool = registeredTool('agentsam.rc.fs.write', { requires_approval: 1, requires_confirmation: 1 });
  const h = harness({ tool, decision: { allowed: true, needsApproval: false } });
  const result = await h.binding.execute({
    accountId, principal: { ...principal, scopes: [...principal.scopes, 'file.write'] },
    connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
    args: { path: '/tmp/auto-policy.txt', content: 'authorized' },
  });
  assert.equal(result.ok, true);
  assert.equal(h.approvalInput, null);
  assert.equal(h.operations.length, 1);
});

test('account policy denial never reaches a registered runtime operation', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({ tool, decision: { allowed: false, needsApproval: false } });
  await assert.rejects(h.binding.execute({
    accountId, principal: { ...principal, scopes: [...principal.scopes, 'file.write'] },
    connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
    args: { path: '/tmp/denied-policy.txt', content: 'must not execute' },
  }), { code: 'rc_policy_denied' });
  assert.equal(h.operations.length, 0);
  assert.equal(h.executeCount, 0);
});

const containerTool = (name, overrides = {}) => registeredTool('agentsam.container.' + name, {
  handler_key: 'container.' + name,
  capability_key: 'container.read',
  requires_approval: 0,
  risk_level: 'low',
  ...overrides,
  handler_config: JSON.stringify({
    runtime_contract: 'agentsam.runtime.v1',
    execution_lane: 'local',
    connection_source: 'account_registry',
    connection_selection: 'explicit',
    allow_connection_override: true,
    operation: 'container.' + name,
    mcp_name: 'container.' + name,
  }),
});

test('container operations are machine operations owned once by the RC host, whatever the substrate', async () => {
  const tool = containerTool('list');
  const h = harness({ tool });
  const result = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'container.list', args: { provider: 'apple_container' },
  });
  assert.equal(result.ok, true);
  assert.ok(h.executeCount >= 1);
  const call = h.operations.at(-1);
  assert.equal(call.operation, 'container.list');
  assert.equal(call.accountId, accountId);
  assert.deepEqual(call.input, { provider: 'apple_container' });
});

test('a provider-named tool is not a machine operation and is rejected before it runs', async () => {
  const tool = registeredTool('agentsam.apple.container.list', {
    handler_key: 'apple_container.list',
    capability_key: 'container.read',
    requires_approval: 0,
    risk_level: 'low',
  });
  const h = harness({ tool });
  await assert.rejects(
    h.binding.execute({ accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'apple.container.list', args: {} }),
    /rc_tool_handler_unsupported/,
  );
});

for (const [label, notifyResult, stamped] of [
  ['delivered', { ok: true, delivered: ['push'] }, true],
  ['not delivered', { ok: true, delivered: [], skipped: 'channels_off' }, false],
]) {
  test(`a new approval notifies the owner (${label}) and still returns its id`, async () => {
    const tool = registeredTool('agentsam.rc.fs.write');
    const h = harness({ tool, decision: { allowed: true, needsApproval: true }, notifyResult });
    const result = await h.binding.execute({
      accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.fs.write',
      args: { path: '/tmp/example.txt', content: 'hello' },
    });
    assert.equal(result.approval_id, 'appr_test');
    assert.equal(h.notices.length, 1);
    assert.equal(h.notices[0].type, 'approval_needed');
    assert.equal(h.notices[0].accountId, accountId);
    assert.equal(h.notices[0].dedupKey, 'approval:appr_test');
    assert.equal(h.database.statements.some(({ sql }) => sql.includes('SET notified_at')), stamped);
  });
}


test('approval committed during notification dispatches the original operation once', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({tool, decision:{allowed:true,needsApproval:true}, decisionOnNotify:'approved'});
  const result = await h.binding.execute({accountId,principal,connection,toolKey:tool.tool_key,mcpName:'rc.fs.write',args:{path:'/tmp/review.txt',content:'approved'}});
  assert.equal(result.ok,true);
  assert.equal(h.notices.length,1);
  assert.equal(h.executeCount,1);
  assert.equal(h.operations.length,1);
  assert.equal(h.database.statements.filter(({sql})=>sql.includes('INSERT INTO agentsam_executions')).length,1);
  assert.equal(h.approvalInput.metadata.principal_subject,principal.sub);
});
test('denial recorded during notification settles without dispatch', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({tool, decision:{allowed:true,needsApproval:true}, decisionOnNotify:'denied'});
  const result = await h.binding.execute({accountId,principal,connection,toolKey:tool.tool_key,mcpName:'rc.fs.write',args:{path:'/tmp/review.txt',content:'denied'}});
  assert.equal(result.error,'approval_denied');
  assert.equal(h.executeCount,0);
  assert.equal(h.operations.length,0);
});

test('an identical unresolved OAuth request reuses its persisted decision without creating another prompt', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({tool, decision:{allowed:true,needsApproval:true}});
  const input={accountId,principal,connection,toolKey:tool.tool_key,mcpName:'rc.fs.write',args:{path:'/tmp/review.txt',content:'same'}};
  const pending=await h.binding.execute(input);
  h.database.state.existingApprovalId=pending.approval_id;
  const retry=await h.binding.execute(input);
  assert.equal(retry.approval_id,pending.approval_id);
  assert.equal(h.notices.length,1);
  h.approvalStatus='approved';
  const resumed=await h.binding.execute(input);
  assert.equal(resumed.ok,true);
  assert.equal(resumed.execution_id,pending.execution_id);
  assert.equal(h.executeCount,1);
  assert.equal(h.database.statements.filter(({sql})=>sql.includes('INSERT INTO agentsam_executions')).length,1);
});
test('an approval cannot be resumed by a different authenticated subject of the same client', async () => {
  const tool=registeredTool('agentsam.rc.fs.write');
  const h=harness({tool,decision:{allowed:true,needsApproval:true}});
  const input={accountId,principal,connection,toolKey:tool.tool_key,mcpName:'rc.fs.write',args:{path:'/tmp/review.txt',content:'same'}};
  const pending=await h.binding.execute(input);
  h.approvalStatus='approved';
  await assert.rejects(h.binding.execute({...input,principal:{...principal,sub:'different-user'},approvalId:pending.approval_id}),/approval_request_mismatch/);
  assert.equal(h.executeCount,0);
});

test('resource approval seals the original version and destination before dispatching the private stream', async () => {
  const tool=registeredTool('agentsam.rc.fs.write');
  const h=harness({tool,decision:{allowed:true,needsApproval:true}});
  const sha256='a'.repeat(64), bytes=24*1024*1024;
  const descriptor=JSON.stringify({attachment_id:'ast_original',bytes,sha256,etag:'"version"'});
  let opens=0;
  const originalSource={accountId,descriptor,bytes,sha256,open:async()=>{opens++;return new ReadableStream();}};
  const input={accountId,principal,connection,toolKey:tool.tool_key,mcpName:'rc.fs.write',
    args:{path:'/tmp/explicit-original.bin',content:descriptor,overwrite:false,mode:0o600},originalSource};
  const first=await h.binding.execute(input);
  assert.equal(first.error,'approval_required');
  assert.equal(h.operations.length,0);
  assert.equal(opens,0);
  h.approvalStatus='approved';
  const changedDescriptor=JSON.stringify({attachment_id:'ast_original',bytes,sha256,etag:'"replaced"'});
  await assert.rejects(h.binding.execute({...input,args:{...input.args,content:changedDescriptor},
    originalSource:{...originalSource,descriptor:changedDescriptor},approvalId:first.approval_id}),/approval_request_mismatch/);
  assert.equal(h.operations.length,0);
  const resumed=await h.binding.execute({...input,approvalId:first.approval_id});
  assert.equal(resumed.ok,true);
  const [operation]=h.operations;
  assert.deepEqual(operation.input,{path:'/tmp/explicit-original.bin',overwrite:false});
  assert.equal(operation.binarySource.bytes,bytes);
  assert.equal(operation.binarySource.sha256,sha256);
  assert.equal(typeof operation.binarySource.open,'function');
  assert.equal(opens,0,'binding passes an opener, not contents; the daemon adapter opens after capability negotiation');
});

test('registered Superbash uses the existing terminal approval and refuses a modified script before dispatch', async () => {
  const tool = registeredTool('agentsam.sam.superbash', {
    handler_key: 'terminal.execute', capability_key: 'terminal.execute',
    handler_config: { connection_selection: 'explicit', script_mode: 'superbash', mcp_name: 'sam.superbash' },
  });
  const h = harness({ tool, decision: { allowed: true, needsApproval: true } });
  const args = { connection_id: connection.id, cwd: '/tmp', script: 'git status --short', timeout_ms: 1000 };
  const input = { accountId, principal: { ...principal, kind: 'oauth' }, mcpName: 'sam.superbash', toolKey: tool.tool_key, args };
  const pending = await h.binding.execute(input);
  assert.equal(pending.error, 'approval_required');
  assert.match(h.approvalInput.sanitized_input.script_sha256, /^[a-f0-9]{64}$/);
  assert.equal(h.approvalInput.sanitized_input.operation, 'sam.superbash');
  assert.equal(h.approvalInput.sanitized_input.command, args.script);
  h.approvalStatus = 'approved';
  await assert.rejects(h.binding.execute({ ...input, args: { ...args, script: 'echo changed' }, approvalId: pending.approval_id }), /approval_request_mismatch/);
  assert.equal(h.executeCount, 0);
});

test('terminal process failure is retained as an execution receipt and marks the existing RC ledger failed', async () => {
  for (const terminalResult of [
    { exit_code: 7, ok: false },
    { exit_code: null, timed_out: true, ok: false },
  ]) {
    const tool = registeredTool('agentsam_terminal_local', {
      handler_key: 'terminal.execute', capability_key: 'terminal.execute',
      handler_config: { execution_lane: 'local' },
    });
    const h = harness({ tool, terminalResult });
    const result = await h.binding.execute({
      accountId, principal: { ...principal, kind: 'oauth' }, mcpName: 'agentsam_terminal_local', toolKey: tool.tool_key,
      args: { connection_id: connection.id, command: 'false' },
    });
    assert.equal(result.ok, true, 'transport delivers the receipt');
    assert.equal(result.result.exit_code, terminalResult.exit_code);
    assert.equal(result.result.output_available, true);
    const step = h.database.statements.find(entry => entry.sql.includes("UPDATE agentsam_execution_steps SET status='failed'") && entry.sql.includes('output_json'));
    assert.ok(step);
    const receipt = JSON.parse(step.params[0]);
    assert.equal(receipt.status, terminalResult.timed_out ? 'timed_out' : 'failed');
    assert.equal(receipt.ok, false);
    assert.ok(h.database.statements.some(entry => entry.sql.includes("UPDATE agentsam_executions SET status='failed'")));
  }
});
