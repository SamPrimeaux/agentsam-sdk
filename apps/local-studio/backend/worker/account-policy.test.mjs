import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluateAccountToolPolicy, getAccountToolGrants } from './account-policy.js';

const terminalTool = {
  tool_key: 'agentsam_terminal_local',
  handler_type: 'terminal',
  domain: 'terminal',
  capability_key: 'terminal.execute',
  plugin_kind: 'mcp',
  risk_level: 'high',
  connector_access_class: 'write',
};
const readMcpTool = {
  tool_key: 'read_projects',
  plugin_kind: 'mcp',
  risk_level: 'low',
  connector_access_class: 'read',
};
const allowedGrant = { is_allowed: 1, preference: 'allow', agent_id: null, requires_approval: 0 };

test('terminal execution is blocked while the account PTY policy is disabled', () => {
  assert.deepEqual(evaluateAccountToolPolicy({ terminal_enabled: 0, max_tool_risk: 'high' }, terminalTool, [allowedGrant]), {
    allowed: false, needsApproval: true,
  });
});

test('terminal execution requires the account PTY policy to be enabled', () => {
  assert.deepEqual(evaluateAccountToolPolicy({ terminal_enabled: 1, max_tool_risk: 'high' }, terminalTool, [allowedGrant]), {
    allowed: true, needsApproval: false,
  });
});

test('MCP tools require an explicit account-level allowlist entry when policy requires it', () => {
  assert.equal(evaluateAccountToolPolicy({ require_tool_allowlist: 1, max_tool_risk: 'high' }, readMcpTool, []).allowed, false);
  assert.equal(evaluateAccountToolPolicy({ require_tool_allowlist: 1, max_tool_risk: 'high' }, readMcpTool, [allowedGrant]).allowed, true);
});

test('first-party tools projected through the MCP surface also require the account allowlist', () => {
  const firstPartyTool = { tool_key: 'agentsam_terminal_local', is_mcp_surface: true, handler_type: 'terminal', risk_level: 'high' };
  assert.equal(evaluateAccountToolPolicy({ require_tool_allowlist: 1, terminal_enabled: 1, max_tool_risk: 'high' }, firstPartyTool, []).allowed, false);
  assert.equal(evaluateAccountToolPolicy({ require_tool_allowlist: 1, terminal_enabled: 1, max_tool_risk: 'high' }, firstPartyTool, [allowedGrant]).allowed, true);
});

test('a denied allowlist entry still blocks the tool', () => {
  assert.equal(evaluateAccountToolPolicy({ require_tool_allowlist: 0, max_tool_risk: 'high' }, readMcpTool, [
    { ...allowedGrant, is_allowed: 0, preference: 'deny' },
  ]).allowed, false);
});


test('account tool grants use the global account allowlist, not workspace-specific entries', async () => {
  let query = '';
  let bindings = [];
  const db = {
    prepare(sql) {
      query = sql;
      return { bind(...args) {
        bindings = args;
        return { async all() { return { results: [allowedGrant] }; } };
      } };
    },
  };
  const grants = await getAccountToolGrants(db, 'acct_owner', 'agentsam_terminal_local');
  assert.deepEqual(bindings, ['acct_owner', 'agentsam_terminal_local']);
  assert.match(query, /WHERE user_id=\? AND workspace_id='' AND tool_key=\?/);
  assert.deepEqual(grants, [allowedGrant]);
});
