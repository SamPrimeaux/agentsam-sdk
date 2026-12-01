import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveMcpCliAccount, handleMcpWorkspacePolicy } from './studio-mcp-authority.js';

const ACCOUNT_KEY = 'aak_' + '0'.repeat(48);
const SERVICE_KEY = 'brk_' + '1'.repeat(48);
async function sha256(value) {
  return Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))),
    (byte) => byte.toString(16).padStart(2, '0'),
  ).join('');
}
const ACCOUNT_HASH = await sha256(ACCOUNT_KEY);
const SERVICE_HASH = await sha256(SERVICE_KEY);

const request = (suffix = '', method = 'GET', bearer = ACCOUNT_KEY) => new Request(
  'https://agentsam.inneranimalmedia.com/api/settings/mcps' + suffix,
  { method, headers: { authorization: 'Bearer ' + bearer } },
);

const accountRow = (overrides = {}) => ({
  id: 'aakcred_1',
  account_id: 'a',
  authority_type: 'delegated',
  scopes_json: JSON.stringify(['account:read', 'terminal:exec:local']),
  expires_at_unix: null,
  revoked_at_unix: null,
  ...overrides,
});

const serviceRow = (overrides = {}) => ({
  id: 'brkcred_1',
  prefix: 'brk_',
  account_id: 'a',
  authority_type: 'service',
  client_type: 'integration',
  subject_type: 'account',
  subject_id: 'a',
  scopes_json: JSON.stringify(['mcp.servers.read', 'mcp.servers.write', 'workspace.read']),
  expires_at_unix: null,
  revoked_at_unix: null,
  ...overrides,
});

function keyEnv({
  account = accountRow(),
  service = serviceRow(),
  activeAccount = true,
  activeCapabilities = [
    'mcp.servers.read',
    'mcp.servers.write',
    'workspace.read',
    'workspace.stat',
    'workspace.list',
  ],
} = {}) {
  const updates = [];
  const active = new Set(activeCapabilities);
  return {
    updates,
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              async first() {
                if (/agentsam_api_credentials/.test(sql)) {
                  if (values[0] === ACCOUNT_HASH) return account;
                  if (values[0] === SERVICE_HASH) return service;
                  return null;
                }
                if (/agentsam_capabilities/.test(sql)) {
                  return active.has(values[0]) ? { capability_key: values[0] } : null;
                }
                if (/SELECT id FROM accounts/.test(sql)) {
                  return activeAccount ? { id: values[0] } : null;
                }
                throw new Error('unexpected SQL: ' + sql);
              },
              async run() {
                updates.push({ sql, values });
                return { meta: { changes: 1 } };
              },
            };
          },
        };
      },
    },
  };
}

test('account API keys can read local workspace policy with local execution scopes', async () => {
  assert.equal(await resolveMcpCliAccount(request(), keyEnv(), 'workspace'), 'a');
  assert.equal(
    await resolveMcpCliAccount(
      request(),
      keyEnv({ account: accountRow({ scopes_json: JSON.stringify(['account:read']) }) }),
      'workspace',
    ),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(
      request(),
      keyEnv({ account: accountRow({ scopes_json: JSON.stringify(['account:read', 'terminal:exec:remote']) }) }),
      'workspace',
    ),
    null,
  );
});

test('service bridge keys can manage the MCP registry only with matching active scopes', async () => {
  const env = keyEnv();
  const bridgeHeaderRequest = new Request('https://agentsam.inneranimalmedia.com/api/settings/mcps', {
    method: 'GET',
    headers: { 'x-bridge-key': SERVICE_KEY },
  });
  assert.equal(await resolveMcpCliAccount(bridgeHeaderRequest, env, 'registry'), 'a');
  assert.equal(await resolveMcpCliAccount(request('', 'GET', SERVICE_KEY), env, 'registry'), 'a');
  assert.equal(await resolveMcpCliAccount(request('', 'POST', SERVICE_KEY), env, 'registry'), 'a');
  assert.equal(env.updates.length, 3);

  assert.equal(
    await resolveMcpCliAccount(
      request('', 'GET', SERVICE_KEY),
      keyEnv({ service: serviceRow({ scopes_json: JSON.stringify(['mcp.servers.write']) }) }),
      'registry',
    ),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(
      request('', 'POST', SERVICE_KEY),
      keyEnv({ service: serviceRow({ scopes_json: JSON.stringify(['mcp.servers.read']) }) }),
      'registry',
    ),
    null,
  );
});

test('service bridge keys need both MCP read and the requested workspace capability', async () => {
  const suffix = '/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.read';
  assert.equal(await resolveMcpCliAccount(request(suffix, 'GET', SERVICE_KEY), keyEnv(), 'workspace'), 'a');
  assert.equal(
    await resolveMcpCliAccount(
      request(suffix, 'GET', SERVICE_KEY),
      keyEnv({ service: serviceRow({ scopes_json: JSON.stringify(['mcp.servers.read']) }) }),
      'workspace',
    ),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(
      request(suffix, 'GET', SERVICE_KEY),
      keyEnv({ activeCapabilities: ['mcp.servers.read'] }),
      'workspace',
    ),
    null,
  );
});

test('service credentials fail closed when revoked, expired, wildcard, or resource-bound', async () => {
  const cases = [
    serviceRow({ revoked_at_unix: 1 }),
    serviceRow({ expires_at_unix: 1 }),
    serviceRow({ scopes_json: JSON.stringify(['*']) }),
    serviceRow({ subject_type: 'repo', subject_id: 'repo_1' }),
  ];
  for (const service of cases) {
    assert.equal(
      await resolveMcpCliAccount(request('', 'GET', SERVICE_KEY), keyEnv({ service }), 'registry'),
      null,
    );
  }
});

test('personal API keys do not manage MCP registry and registration is not anonymous', async () => {
  assert.equal(await resolveMcpCliAccount(request(), keyEnv(), 'registry'), null);
  assert.equal(await resolveMcpCliAccount(request('', 'POST', ACCOUNT_KEY), keyEnv(), 'registry'), null);
  assert.equal(await resolveMcpCliAccount(request('', 'GET', 'unknown_token'), keyEnv(), 'registry'), null);
});

test('platform IAM and MCP resource bearers are rejected without remote introspection', async () => {
  const env = keyEnv();
  assert.equal(await resolveMcpCliAccount(request('', 'GET', 'iam_access_token'), env, 'workspace'), null);
  assert.equal(await resolveMcpCliAccount(request('', 'GET', 'mcp_resource_token'), env, 'workspace'), null);
});

test('inactive accounts are denied', async () => {
  assert.equal(await resolveMcpCliAccount(request('', 'GET', SERVICE_KEY), keyEnv({ activeAccount: false }), 'registry'), null);
});

test('workspace policy denies anonymous callers, mutations and unrecognized operations', async () => {
  const suffix = '/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.write';
  const env = keyEnv();
  assert.equal((await handleMcpWorkspacePolicy(request(suffix), env, null)).status, 401);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix, 'POST'), env, 'a')).status, 405);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix), env, 'a')).status, 400);
});
