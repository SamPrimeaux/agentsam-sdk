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
  runtime_adapter: 'agentsamd',
  is_active: 1,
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
  const mcpName = tool.tool_key.startsWith('agentsam.rc.fs.') ? tool.tool_key.replace('agentsam.', '') : undefined;
  tool.handler_config = JSON.stringify({
    runtime_contract: 'agentsam.runtime.v1',
    execution_lane: 'local',
    connection_source: 'account_registry',
    connection_selection: isTerminal ? 'account_default' : 'explicit',
    allow_connection_override: true,
    operation: tool.handler_key,
    ...(mcpName ? { mcp_name: mcpName } : {}),
    ...overrideConfig,
    operation: tool.handler_key,
  });
  return tool;
}

function fakeDb({ jobClaimChanges = 1, executionClaimChanges = 1, stepClaimChanges = 1, jobStatus = 'completed', executionStatus = 'completed' } = {}) {
  const statements = [];
  let executionId = null;
  let jobId = null;
  let stepId = null;
  const state = { jobClaimChanges, executionClaimChanges, stepClaimChanges, jobStatus, executionStatus };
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
  stepClaimChanges = 1, jobStatus = 'completed', executionStatus = 'completed', runtimeConnection = connection } = {}) {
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
  const resolveRegisteredTool = async (_accountId, toolKey) => {
    assert.equal(toolKey, tool.tool_key);
    return { tool, requiredCapabilities: [tool.capability_key], decision };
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
    if (Number(options.tool.requires_approval) === 1 || Number(options.tool.requires_confirmation) === 1 || needsApproval) {
      assert.equal(await options.requireApproval({ tool: options.tool, args: options.args, context: options.context }), true);
    }
    return options.resolveDispatcher()({ tool: options.tool, args: options.args, context: options.context });
  };
  const createTerminalRuntimeHandlers = () => ({
    'terminal.execute': async ({ args, context }) => {
      terminalCalls.push({ args, context });
      return {
        job_id: args.job_id,
        connection_id: args.connection_id,
        exit_code: 0,
        stdout: 'remote execution ok',
        stderr: '',
        output_available: true,
      };
    },
  });
  const binding = createRcMachineToolBinding(
    { DB: database.db },
    runtime,
    { resolveRegisteredTool, requestApproval, getApproval, executeTool, createTerminalRuntimeHandlers },
  );
  return {
    binding, database, operations, terminalCalls,
    get approvalInput() { return approvalInput; },
    get approvalState() { return approvalState; },
    set approvalStatus(status) { approvalState.status = status; },
    get executeCount() { return executeCount; },
  };
}

test('registered filesystem writes create one shared job, execution, step and approval before dispatch', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({ tool });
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
  const h = harness({ tool });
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
  const h = harness({ tool });
  const args = { command: 'pwd', cwd: '/Users/samprimeaux/agentsam-sdk', timeout_ms: 20000 };
  const first = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.terminal.run', args,
  });
  assert.equal(first.error, 'approval_required');
  assert.equal(h.approvalInput.approval_type, 'terminal');

  h.approvalStatus = 'approved';
  const result = await h.binding.execute({
    accountId, principal, connection, toolKey: tool.tool_key, mcpName: 'rc.terminal.run',
    args, approvalId: first.approval_id,
  });

  assert.equal(result.ok, true);
  assert.equal(h.terminalCalls.length, 1);
  assert.equal(h.terminalCalls[0].context.terminalJobId, first.job_id);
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

test('a completed approved filesystem execution cannot be replayed', async () => {
  const tool = registeredTool('agentsam.rc.fs.write');
  const h = harness({ tool, executionClaimChanges: 0, executionStatus: 'completed' });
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

test('RC machine binding rejects ExecOS and other non-agentsamd connections', async () => {
  const tool = registeredTool('agentsam.rc.fs.read', {
    handler_key: 'filesystem.read',
    handler_config: JSON.stringify({ mcp_name: 'rc.fs.read' }),
    capability_key: 'file.read',
    requires_approval: 0,
  });
  const unsupportedConnection = { ...connection, runtime_adapter: 'execos_legacy' };
  const h = harness({ tool, runtimeConnection: unsupportedConnection });
  await assert.rejects(() => h.binding.execute({
    accountId, principal,
    connection: unsupportedConnection,
    toolKey: tool.tool_key, mcpName: 'rc.fs.read', args: { path: '/tmp/a' },
  }), (error) => error.code === 'runtime_adapter_unsupported');
  assert.equal(h.executeCount, 0);
});
