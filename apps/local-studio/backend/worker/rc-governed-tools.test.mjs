import test from 'node:test';
import assert from 'node:assert/strict';
import { createRcGovernor } from './rc-governed-tools.js';

const principal = { account_id: 'acct_1', client_id: 'cli_1', scopes: ['terminal.execute'] };
const termTool = { id: 'ast_t', tool_key: 'agentsam_terminal_local', requires_approval: 1, risk_level: 'high' };
const readTool = { id: 'ast_r', tool_key: 'agentsam.rc.fs.read', requires_approval: 0, risk_level: 'low' };
const writeTool = { id: 'ast_w', tool_key: 'agentsam.rc.fs.write', requires_approval: 1, risk_level: 'high' };
const conn = { id: 'conn_a', name: 'Mac', lane: 'local', runtime_adapter: 'agentsamd' };

function harness(over = {}) {
  const conns = over.conns || [conn];
  const state = { now: over.now ?? 1000, conns, approvals: new Map(), calls: [], claims: [], loads: [], executed: [], invoked: [], authorized: [] };
  const deps = {
    db: {}, now: () => state.now, sourceClient: 'agentsamrc-mcp',
    loadFsTool: async (name) => { state.loads.push(name); return over.tool === undefined ? readTool : over.tool; },
    authorize: async (accountId, tool) => { state.authorized.push(tool.tool_key); if (over.authError) throw Object.assign(new Error(over.authError), { code: over.authError }); return ['file.read']; },
    approvalStatus: async (id) => state.approvals.get(id) || null,
    requestApproval: async (input) => { state.approvals.set(input.id, { status: 'pending', terminal_job_id: null }); state.calls.push(input); },
    claimApproval: async (id) => { const a = state.approvals.get(id); if (a?.status === 'approved' && !a.terminal_job_id) { a.terminal_job_id = 'claimed'; state.claims.push(id); return true; } return false; },
    invoke: async (accountId, input) => { state.invoked.push(input); return { account_id: accountId, ok: true, path: input.input.path }; },
    execute: async (opts) => { state.executed.push(opts); return opts.resolveDispatcher()(opts); },
    ...over.deps,
  };
  return { gov: createRcGovernor({ runtime: { list: async () => conns }, deps }), state };
}
const gate = (gov, extra = {}) => gov.terminalGate({ principal, tool: termTool, connection: conn, command: 'pwd', cwd: '/Users/sam/repo', timeout_ms: 30000, ...extra });
const sc = (r) => r.structuredContent;
const fsRead = (gov, extra = {}) => gov.fsOp({ principal, mcpName: 'rc.fs.read', operation: 'filesystem.read', connection_id: 'conn_a', input: { path: '/a' }, ...extra });
const fsWrite = (gov, extra = {}) => gov.fsOp({ principal, mcpName: 'rc.fs.write', operation: 'filesystem.write', connection_id: 'conn_a', input: { path: '/a', content: 'hello' }, ...extra });

test('first terminal call files a pending approval', async () => {
  const { gov, state } = harness();
  const r = await gate(gov);
  assert.equal(sc(r.error).error, 'approval_required');
  assert.match(sc(r.error).approval_id, /^appr_rc_/);
  assert.equal(state.calls[0].approval_type, 'terminal');
  assert.equal(state.calls[0].sanitized_input.cwd, '/Users/sam/repo');
  assert.equal(state.calls[0].sanitized_input.lane, 'local');
  assert.equal(state.calls[0].sanitized_input.runtime_adapter, 'agentsamd');
  assert.equal(state.calls[0].sanitized_input.timeout_ms, 30000);
});

test('an approval remains usable when the 15-minute id bucket rolls over', async () => {
  const { gov, state } = harness({ now: 899 });
  const first = await gate(gov);
  const id = sc(first.error).approval_id;
  assert.equal(state.calls.length, 1);
  state.now = 900;
  const pending = await gate(gov);
  assert.equal(sc(pending.error).approval_id, id);
  assert.equal(sc(pending.error).pending, true);
  assert.equal(state.calls.length, 1);
  state.approvals.get(id).status = 'approved';
  const executed = await gate(gov);
  assert.match(executed.claim, /^claim:/);
  assert.equal(executed.approval_id, id);
});

test('an expired prior-bucket approval does not block a fresh request', async () => {
  const { gov, state } = harness({ now: 899 });
  const first = await gate(gov);
  const oldId = sc(first.error).approval_id;
  state.approvals.get(oldId).status = 'expired';
  state.now = 900;
  const next = await gate(gov);
  assert.equal(sc(next.error).error, 'approval_required');
  assert.notEqual(sc(next.error).approval_id, oldId);
  assert.equal(state.calls.length, 2);
});

test('approval binds the runtime lane, adapter and effective timeout', async () => {
  const { gov, state } = harness();
  const id = sc((await gate(gov)).error).approval_id;
  state.approvals.get(id).status = 'approved';
  const remote = await gate(gov, { connection: { ...conn, lane: 'remote', runtime_adapter: 'execos' } });
  assert.equal(sc(remote.error).error, 'approval_required');
  assert.notEqual(sc(remote.error).approval_id, id);
  const longer = await gate(gov, { timeout_ms: 60000 });
  assert.equal(sc(longer.error).error, 'approval_required');
  assert.notEqual(sc(longer.error).approval_id, id);
});

test('approved terminal request yields one claim, then cannot be replayed', async () => {
  const { gov, state } = harness();
  const id = sc((await gate(gov)).error).approval_id;
  state.approvals.get(id).status = 'approved';
  const first = await gate(gov);
  assert.match(first.claim, /^claim:/);
  assert.equal(sc((await gate(gov)).error).error, 'approval_already_used');
  assert.equal(state.claims.length, 1);
});

test('denied, expired and invalid approval states are refused', async () => {
  for (const [status, code] of [['denied', 'approval_denied'], ['expired', 'approval_expired'], ['weird', 'approval_invalid_state']]) {
    const { gov, state } = harness();
    const id = sc((await gate(gov)).error).approval_id;
    state.approvals.get(id).status = status;
    assert.equal(sc((await gate(gov)).error).error, code);
    assert.equal(state.claims.length, 0);
  }
});

test('a different command or cwd needs its own approval', async () => {
  const { gov, state } = harness();
  const id = sc((await gate(gov)).error).approval_id;
  state.approvals.get(id).status = 'approved';
  const other = await gate(gov, { command: 'rm -rf x' });
  assert.equal(sc(other.error).error, 'approval_required');
  assert.notEqual(sc(other.error).approval_id, id);
  const otherCwd = await gate(gov, { cwd: '/tmp' });
  assert.equal(sc(otherCwd.error).error, 'approval_required');
  assert.equal(state.claims.length, 0);
});

test('a tool that does not require approval passes without a queue row', async () => {
  const { gov, state } = harness();
  const r = await gate(gov, { tool: { ...termTool, requires_approval: 0 } });
  assert.deepEqual(r, { claim: null });
  assert.equal(state.calls.length, 0);
});

test('missing account is refused', async () => {
  const { gov } = harness();
  assert.equal(sc((await gov.terminalGate({ principal: {}, tool: termTool, connection: conn, command: 'pwd', cwd: '/' })).error).error, 'account_required');
  assert.equal(sc(await gov.fsOp({ principal: {}, mcpName: 'rc.fs.read', operation: 'filesystem.read', connection_id: 'conn_a', input: {} })).error, 'account_required');
});

test('fs authorization failures carry the shared rule code and nothing runs', async () => {
  const denied = harness({ authError: 'rc_tool_policy_denied' });
  assert.equal(sc(await fsRead(denied.gov)).error, 'rc_tool_policy_denied');
  assert.equal(denied.state.invoked.length, 0);
  const none = harness({ tool: null });
  assert.equal(sc(await fsRead(none.gov)).error, 'tool_not_registered');
});

test('fs: explicit connection only, never another machine', async () => {
  const { gov, state } = harness();
  assert.equal(sc(await fsRead(gov, { connection_id: 'conn_gcp' })).error, 'runtime_connection_not_found');
  const noLane = harness({ conns: [{ id: 'conn_a', name: 'Mac' }] });
  assert.equal(sc(await fsRead(noLane.gov)).error, 'runtime_lane_unresolved');
  assert.equal(state.invoked.length + noLane.state.invoked.length, 0);
});

test('read-only fs tool needs no approval, is looked up by mcp name, and hides account_id', async () => {
  const { gov, state } = harness();
  const r = await fsRead(gov);
  assert.equal(r.isError, undefined);
  assert.equal(sc(r).path, '/a');
  assert.equal('account_id' in sc(r), false);
  assert.equal(state.invoked[0].lane, 'local');
  assert.equal(state.invoked[0].connection_id, 'conn_a');
  assert.equal(state.executed[0].context.sourceClient, 'agentsamrc-mcp');
  assert.deepEqual(state.loads, ['rc.fs.read']);
});

test('mutating fs tool is approval-gated and runs once after approval', async () => {
  const writeTool = { id: 'ast_w', tool_key: 'agentsam.rc.fs.write', requires_approval: 1, risk_level: 'medium' };
  const { gov, state } = harness({ tool: writeTool });
  const call = () => gov.fsOp({ principal, mcpName: 'rc.fs.write', operation: 'filesystem.write', connection_id: 'conn_a', input: { path: '/a', content: 'x' } });
  const first = await call();
  assert.equal(sc(first).error, 'approval_required');
  assert.equal(state.invoked.length, 0);
  state.approvals.get(sc(first).approval_id).status = 'approved';
  assert.equal((await call()).isError, undefined);
  assert.equal(state.executed[0].context.idempotencyKey.startsWith('claim:'), true);
  assert.equal(sc(await call()).error, 'approval_already_used');
  assert.equal(state.invoked.length, 1);
});
