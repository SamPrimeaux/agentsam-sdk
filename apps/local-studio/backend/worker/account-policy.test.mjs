import assert from 'node:assert/strict';
import test from 'node:test';
import { accountPolicyFor, evaluateAccountToolPolicy, routineRead } from './account-policy.js';

const policy = {
  approval_mode: 'auto',
  terminal_enabled: 1,
  mcp_enabled: 1,
  network_enabled: 1,
  max_tool_risk: 'high',
  require_tool_allowlist: 1,
};
const terminalTool = {
  tool_key: 'agentsam_terminal_local',
  handler_type: 'terminal',
  domain: 'terminal',
  capability_key: 'terminal.execute',
  plugin_kind: 'mcp',
  risk_level: 'high',
  connector_access_class: 'write',
  requires_approval: 1,
  requires_confirmation: 1,
};
const writeMcpTool = {
  tool_key: 'remote.files.write',
  plugin_kind: 'mcp',
  plugin_transport: 'remote_jsonrpc',
  dispatch_target: 'mcp',
  risk_level: 'high',
  connector_access_class: 'write',
  requires_approval: 1,
  requires_confirmation: 1,
};

test('account policy denies terminal execution only when the account-wide terminal switch is off', () => {
  const result = evaluateAccountToolPolicy({ ...policy, terminal_enabled: 0 }, terminalTool);
  assert.deepEqual(result, { allowed: false, needsApproval: false, reason: 'terminal_disabled' });
});

test('OAuth-authorized terminal tools do not require per-tool approvals or allowlist rows', () => {
  assert.deepEqual(evaluateAccountToolPolicy(policy, terminalTool), {
    allowed: true, needsApproval: false, reason: null,
  });
});

test('OAuth-authorized MCP write tools do not require a second tool grant or per-call approval', () => {
  assert.deepEqual(evaluateAccountToolPolicy(policy, writeMcpTool), {
    allowed: true, needsApproval: false, reason: null,
  });
});

test('the account-wide approval mode is the only source of additional execution approval', () => {
  const result = evaluateAccountToolPolicy({ ...policy, approval_mode: 'ask' }, writeMcpTool);
  assert.deepEqual(result, { allowed: true, needsApproval: true, reason: null });
});

test('account Auto honors authorized plugin actions without removing mandatory review', () => {
  const githubWrite = { ...writeMcpTool, tool_key: 'agentsam_github_write', plugin_key: 'github', capability_key: 'github.write', requires_confirmation: 0 };
  assert.deepEqual(evaluateAccountToolPolicy({ ...policy, approval_mode: 'ask' }, githubWrite), {
    allowed: true, needsApproval: true, reason: null,
  });
  assert.equal(evaluateAccountToolPolicy({ ...policy, approval_mode: 'auto' }, githubWrite).needsApproval, false);
  assert.equal(evaluateAccountToolPolicy(policy, {...githubWrite,risk_level:'critical'}).needsApproval,true);
  assert.equal(evaluateAccountToolPolicy(policy, {...githubWrite,risk_level:'unknown'}).needsApproval,true);
  assert.equal(evaluateAccountToolPolicy(policy, {...githubWrite,requires_confirmation:1}).needsApproval,true);
  assert.equal(evaluateAccountToolPolicy({ ...policy, approval_mode: 'custom', rules_json: '{}' }, githubWrite).needsApproval, true);
  assert.equal(evaluateAccountToolPolicy({ ...policy, approval_mode: 'ask' }, {...githubWrite,risk_level:'low',connector_access_class:'read'}).needsApproval,false);
  // Account kill switches still block plugin tools outright.
  assert.equal(evaluateAccountToolPolicy({ ...policy, mcp_enabled: 0 }, githubWrite).reason, 'mcp_disabled');
  // Legacy medium risk ceiling must not hard-deny authorized plugin writes.
  assert.equal(evaluateAccountToolPolicy({ ...policy, max_tool_risk: 'medium' }, githubWrite).allowed, true);
});

test('registered RC plugin terminal honors Auto but Ask requires review', () => {
  // Production resolver strips legacy per-tool approval/confirmation fields.
  const { requires_approval, requires_confirmation, ...rc } = terminalTool;
  const tool = {...rc, plugin_key:'agentsam-rc', handler_key:'terminal.execute'};
  assert.equal(evaluateAccountToolPolicy(policy, tool).needsApproval,false);
  assert.equal(evaluateAccountToolPolicy({...policy,approval_mode:'ask'},tool).needsApproval,true);
  assert.equal(evaluateAccountToolPolicy(policy,{...tool,risk_level:'critical'}).needsApproval,true);
  assert.equal(evaluateAccountToolPolicy({...policy,terminal_enabled:0},tool).allowed,false);
});

test('custom account policy defaults to ask unless its account rule explicitly selects auto', () => {
  assert.equal(evaluateAccountToolPolicy({ ...policy, approval_mode: 'custom', rules_json: '{}' }, writeMcpTool).needsApproval, true);
  assert.equal(evaluateAccountToolPolicy({
    ...policy, approval_mode: 'custom', rules_json: JSON.stringify({ approval: { mode: 'auto' } }),
  }, writeMcpTool).needsApproval, false);
});

test('MCP and network account switches remain hard restrictions', () => {
  assert.equal(evaluateAccountToolPolicy({ ...policy, mcp_enabled: 0 }, writeMcpTool).reason, 'mcp_disabled');
  assert.equal(evaluateAccountToolPolicy({ ...policy, network_enabled: 0 }, writeMcpTool).reason, 'network_disabled');
});

test('account risk ceiling blocks operations above the configured maximum', () => {
  assert.equal(evaluateAccountToolPolicy({ ...policy, max_tool_risk: 'medium' }, terminalTool).reason, 'risk_ceiling_exceeded');
});

test('a missing account policy fails closed rather than inventing an approval or grant', () => {
  assert.deepEqual(evaluateAccountToolPolicy(null, terminalTool), {
    allowed: false, needsApproval: false, reason: 'account_policy_unavailable',
  });
});

test('read-only classification does not depend on per-tool approval metadata', () => {
  assert.equal(routineRead({ connector_access_class: 'read', risk_level: 'low', requires_approval: 1, requires_confirmation: 1 }), true);
  assert.equal(routineRead({ connector_access_class: 'read', risk_level: 'medium' }), false);
});

test('a new account receives auto mode without overwriting an existing account preference', async () => {
  const writes = [];
  const db = {
    prepare(sql) {
      let bound = [];
      return {
        bind(...values) { bound = values; return this; },
        async run() { writes.push({ sql, bound }); return {}; },
        async first() {
          if (bound[0] === 'new-account' && !writes.some(write => write.bound[0] === bound[0])) return null;
          return { account_id: bound[0], approval_mode: bound[0] === 'existing' ? 'ask' : 'auto' };
        },
      };
    },
  };
  const fresh = await accountPolicyFor(db, 'new-account');
  assert.equal(fresh.approval_mode, 'auto');
  assert.match(writes[0].sql, /INSERT INTO agentsam_account_policy/);
  assert.match(writes[0].sql, /ON CONFLICT\(account_id\) DO NOTHING/);
  assert.deepEqual(writes[0].bound, ['new-account']);

  const existing = await accountPolicyFor(db, 'existing');
  assert.equal(existing.approval_mode, 'ask');
  assert.equal(writes.length, 1, 'existing account policy reads must be read-only');
});

