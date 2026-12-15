import test from 'node:test';
import assert from 'node:assert/strict';
import { createRcGovernor } from './rc-governed-tools.js';

const principal = { account_id: 'acct_1', client_id: 'cli_1', scopes: ['terminal.execute'] };
const termTool = { id: 'ast_t', tool_key: 'agentsam_terminal_local', requires_approval: 1, risk_level: 'high' };
const readTool = { id: 'ast_r', tool_key: 'agentsam.rc.fs.read', requires_approval: 0, risk_level: 'low' };

function harness(over = {}) {
  const state = { approvals: new Map(), calls: [], claims: [], loads: [], executed: [], invoked: [] };
  const conns = over.conns || [{ id: 'conn_a', name: 'Mac', lane: 'local' }];
  const deps = {
    db: {}, now: () => 1000,
    loadTool: async (q) => { state.loads.push(q); return over.tool === undefined ? (q.kind === 'terminal' ? termTool : readTool) : over.tool; },
    requiredCapabilities: async () => over.caps || [{ capability_key: 'terminal.execute', is_active: 1 }],
    policyDecision: async () => over.policy || { allowed: true },
    approvalStatus: async (id) => state.approvals.get(id) || null,
    requestApproval: async (input) => { state.approvals.set(input.id, { status: 'pending', terminal_job_id: null }); state.calls.push(input); },
    claimApproval: async (id) => { const a = state.approvals.get(id); if (a?.status === 'approved' && !a.terminal_job_id) { a.terminal_job_id = 'claimed'; state.claims.push(id); return true; } return false; },
    terminalHandlers: () => ({ 'terminal.execute': async () => ({}) }),
    invoke: async (accountId, input) => { state.invoked.push(input); return { account_id: accountId, ok: true, path: input.input.path }; },
    execute: async (opts) => {
      state.executed.push(opts);
      if (opts.tool.handler_key === 'filesystem.read' || opts.tool.tool_key.includes('fs.')) return opts.resolveDispatcher()(opts);
      return { job_id: 'tjob_1', connection_id: opts.args.connection_id, runtime_adapter: 'agentsamd', exit_code: 0, stdout: opts.args.cwd, stderr: '', timed_out: false, duration_ms: 3, output_available: true };
    },
    ...over.deps,
  };
  const runtime = { list: async () => conns };
  return { gov: createRcGovernor({ runtime, deps }), state };
}
const run = (gov, extra = {}) => gov.terminalRun({ principal, connection_id: 'conn_a', command: 'pwd', cwd: '/Users/sam/repo', ...extra });
const sc = (r) => r.structuredContent;

test('first call files a pending approval and does not execute', async () => {
  const { gov, state } = harness();
  const r = await run(gov);
  assert.equal(r.isError, true);
  assert.equal(sc(r).error, 'approval_required');
  assert.match(sc(r).approval_id, /^appr_rc_/);
  assert.equal(state.executed.length, 0);
  assert.equal(state.calls[0].approval_type, 'terminal');
  assert.equal(state.calls[0].sanitized_input.cwd, '/Users/sam/repo');
});

test('approved request executes once with explicit cwd and connection, then cannot be replayed', async () => {
  const { gov, state } = harness();
  const id = sc(await run(gov)).approval_id;
  state.approvals.get(id).status = 'approved';
  const r = await run(gov);
  assert.equal(r.isError, undefined);
  assert.equal(sc(r).job_id, 'tjob_1');
  assert.equal(sc(r).stdout, '/Users/sam/repo');
  assert.equal(state.executed[0].args.cwd, '/Users/sam/repo');
  assert.equal(state.executed[0].args.connection_id, 'conn_a');
  assert.equal(state.executed[0].context.sourceClient, 'agentsamrc-mcp');
  assert.equal(sc(await run(gov)).error, 'approval_already_used');
  assert.equal(state.executed.length, 1);
});

test('denied approval is not executed', async () => {
  const { gov, state } = harness();
  const id = sc(await run(gov)).approval_id;
  state.approvals.get(id).status = 'denied';
  assert.equal(sc(await run(gov)).error, 'approval_denied');
  assert.equal(state.executed.length, 0);
});

test('a different command or cwd needs its own approval', async () => {
  const { gov, state } = harness();
  const id = sc(await run(gov)).approval_id;
  state.approvals.get(id).status = 'approved';
  const other = await run(gov, { command: 'rm -rf x' });
  assert.equal(sc(other).error, 'approval_required');
  assert.notEqual(sc(other).approval_id, id);
  assert.equal(state.executed.length, 0);
});

test('authorization failures: policy, capability, unregistered tool', async () => {
  assert.equal(sc(await run(harness({ policy: { allowed: false, reason: 'blocked' } }).gov)).error, 'policy_denied');
  assert.equal(sc(await run(harness({ caps: [{ capability_key: 'x', is_active: 0 }] }).gov)).error, 'capability_unavailable');
  assert.equal(sc(await run(harness({ tool: null }).gov)).error, 'tool_not_registered');
});

test('cwd is required: nothing defaults to the daemon root', async () => {
  const { gov, state } = harness();
  assert.equal(sc(await run(gov, { cwd: '' })).error, 'cwd_required');
  assert.equal(state.executed.length, 0);
});

test('explicit connection only: unknown or unresolved connections never run elsewhere', async () => {
  const { gov, state } = harness();
  assert.equal(sc(await run(gov, { connection_id: 'conn_gcp' })).error, 'runtime_connection_not_found');
  const noLane = harness({ conns: [{ id: 'conn_a', name: 'Mac' }] });
  assert.equal(sc(await run(noLane.gov)).error, 'runtime_lane_unresolved');
  assert.equal(state.executed.length, 0);
  assert.equal(noLane.state.executed.length, 0);
});

test('terminal tool is resolved by the connection lane, not a hardcoded provider', async () => {
  const { gov, state } = harness({ conns: [{ id: 'conn_b', name: 'VM', lane: 'remote' }] });
  await run(gov, { connection_id: 'conn_b' });
  assert.deepEqual(state.loads[0], { kind: 'terminal', lane: 'remote' });
});

test('read-only fs tool needs no approval and returns the machine result without account_id', async () => {
  const { gov, state } = harness({ tool: { ...readTool, handler_key: 'filesystem.read' } });
  const r = await gov.fsOp({ principal, mcpName: 'rc.fs.read', operation: 'filesystem.read', connection_id: 'conn_a', input: { path: '/a' } });
  assert.equal(r.isError, undefined);
  assert.equal(sc(r).path, '/a');
  assert.equal('account_id' in sc(r), false);
  assert.equal(state.invoked[0].lane, 'local');
  assert.equal(state.invoked[0].connection_id, 'conn_a');
  assert.deepEqual(state.loads[0], { kind: 'filesystem', mcpName: 'rc.fs.read' });
});

test('mutating fs tool is approval-gated', async () => {
  const writeTool = { id: 'ast_w', tool_key: 'agentsam.rc.fs.write', requires_approval: 1, risk_level: 'medium' };
  const { gov, state } = harness({ tool: writeTool });
  const r = await gov.fsOp({ principal, mcpName: 'rc.fs.write', operation: 'filesystem.write', connection_id: 'conn_a', input: { path: '/a', content: 'x' } });
  assert.equal(sc(r).error, 'approval_required');
  assert.equal(state.invoked.length, 0);
});

test('missing account is refused', async () => {
  const { gov } = harness();
  assert.equal(sc(await gov.terminalRun({ principal: {}, connection_id: 'conn_a', command: 'pwd', cwd: '/' })).error, 'account_required');
});
