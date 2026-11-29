import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMcpCliAccount, handleMcpWorkspacePolicy } from './studio-mcp-authority.js';

const KEY = 'aak_' + '0'.repeat(48);
const KEY_HASH = Array.from(
  new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(KEY))),
  (byte) => byte.toString(16).padStart(2, '0'),
).join('');

const request = (suffix = '', method = 'GET', bearer = KEY) => new Request(
  'https://agentsam.inneranimalmedia.com/api/settings/mcps' + suffix,
  { method, headers: { authorization: 'Bearer ' + bearer } },
);

const keyRow = (overrides = {}) => ({
  account_id: 'a',
  authority_type: 'account',
  scopes_json: JSON.stringify(['account:read', 'terminal:exec:local']),
  expires_at_unix: null,
  revoked_at_unix: null,
  ...overrides,
});

function keyEnv(row = keyRow(), { activeAccount = true } = {}) {
  return {
    DB: {
      prepare(sql) {
        return {
          bind(value) {
            return {
              async first() {
                if (/agentsam_api_credentials/.test(sql)) return value === KEY_HASH ? row : null;
                if (/SELECT id FROM accounts/.test(sql)) return activeAccount ? { id: value } : null;
                throw new Error(`unexpected SQL: ${sql}`);
              },
            };
          },
        };
      },
    },
  };
}

test('workspace access requires locally verified account and local execution scopes', async () => {
  assert.equal(await resolveMcpCliAccount(request(), keyEnv(), 'workspace'), 'a');
  assert.equal(
    await resolveMcpCliAccount(
      request(),
      keyEnv(keyRow({ scopes_json: JSON.stringify(['account:read']) })),
      'workspace',
    ),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(
      request(),
      keyEnv(keyRow({ scopes_json: JSON.stringify(['account:read', 'terminal:exec:remote']) })),
      'workspace',
    ),
    null,
  );
});

test('MCP registration is interactive and does not accept API keys', async () => {
  assert.equal(
    await resolveMcpCliAccount(
      request(),
      keyEnv(keyRow({ scopes_json: JSON.stringify(['iam:agent']) })),
      'register',
    ),
    null,
  );
});

test('revoked, expired, service and unknown API keys fail closed', async () => {
  for (const overrides of [
    { revoked_at_unix: 1 },
    { expires_at_unix: 1 },
    { authority_type: 'service' },
  ]) {
    assert.equal(await resolveMcpCliAccount(request(), keyEnv(keyRow(overrides)), 'workspace'), null);
  }
  assert.equal(
    await resolveMcpCliAccount(request('', 'GET', 'aak_' + '1'.repeat(48)), keyEnv(), 'workspace'),
    null,
  );
});

test('platform IAM and MCP resource bearers are rejected without remote introspection', async () => {
  const env = keyEnv();
  env.IAM_OAUTH_ISSUER = 'https://inneranimalmedia.com';
  assert.equal(await resolveMcpCliAccount(request('', 'GET', 'iam_access_token'), env, 'workspace'), null);
  assert.equal(await resolveMcpCliAccount(request('', 'GET', 'mcp_resource_token'), env, 'workspace'), null);
});

test('inactive accounts are denied', async () => {
  assert.equal(await resolveMcpCliAccount(request(), keyEnv(keyRow(), { activeAccount: false }), 'workspace'), null);
});

test('workspace policy denies anonymous callers, mutations and unrecognized operations', async () => {
  const suffix = '/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.write';
  const env = keyEnv();
  assert.equal((await handleMcpWorkspacePolicy(request(suffix), env, null)).status, 401);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix, 'POST'), env, 'a')).status, 405);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix), env, 'a')).status, 400);
});
