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
  'https://agentsam.inneranimalmedia.com/api/plugins/mcp/workspace-policy' + suffix,
  { method, headers: { authorization: 'Bearer ' + bearer } },
);
const workspaceRequest = (operation = 'workspace.read', bearer = ACCOUNT_KEY) =>
  request(`?workspace_id=w&connection_id=c&operation=${operation}`, 'GET', bearer);

const accountRow = (overrides = {}) => ({
  id: 'aakcred_1',
  account_id: 'a',
  prefix: 'aak_000000…',
  authority_type: 'delegated',
  client_type: 'cli',
  subject_type: 'account',
  subject_id: 'a',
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
  scopes_json: JSON.stringify(['mcp.servers.read', 'workspace.read']),
  expires_at_unix: null,
  revoked_at_unix: null,
  ...overrides,
});

function keyEnv({
  account = accountRow(),
  service = serviceRow(),
  activeAccount = true,
  activeCapabilities = [
    'account.read',
    'terminal.execute',
    'mcp.servers.read',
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
                if (/code_repositories|terminal_instances|terminal_connections/.test(sql)) return null;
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

test('legacy account API keys retain local workspace policy access', async () => {
  assert.equal(await resolveMcpCliAccount(workspaceRequest(), keyEnv(), 'workspace'), 'a');
  assert.equal(
    await resolveMcpCliAccount(
      workspaceRequest(),
      keyEnv({ account: accountRow({ scopes_json: JSON.stringify(['account:read']) }) }),
      'workspace',
    ),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(
      workspaceRequest(),
      keyEnv({ account: accountRow({ scopes_json: JSON.stringify(['account:read', 'terminal:exec:remote']) }) }),
      'workspace',
    ),
    null,
  );
});

test('canonical account keys use active capability names and operation-specific workspace scopes', async () => {
  const broad = accountRow({ scopes_json: JSON.stringify(['account.read', 'terminal.execute']) });
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.read'), keyEnv({ account: broad }), 'workspace'), 'a');
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.list'), keyEnv({ account: broad }), 'workspace'), 'a');

  const readOnly = accountRow({ scopes_json: JSON.stringify(['workspace.read', 'terminal.execute']) });
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.read'), keyEnv({ account: readOnly }), 'workspace'), 'a');
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.list'), keyEnv({ account: readOnly }), 'workspace'), null);

  const listOnly = accountRow({ scopes_json: JSON.stringify(['workspace.list', 'terminal.execute']) });
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.list'), keyEnv({ account: listOnly }), 'workspace'), 'a');
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.stat'), keyEnv({ account: listOnly }), 'workspace'), null);
});

test('canonical account keys fail closed when execution or requested workspace capability is inactive', async () => {
  const account = accountRow({ scopes_json: JSON.stringify(['workspace.read', 'terminal.execute']) });
  assert.equal(
    await resolveMcpCliAccount(workspaceRequest(), keyEnv({ account, activeCapabilities: ['workspace.read'] }), 'workspace'),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(workspaceRequest(), keyEnv({ account, activeCapabilities: ['terminal.execute'] }), 'workspace'),
    null,
  );
  assert.equal(
    await resolveMcpCliAccount(workspaceRequest('workspace.write'), keyEnv({ account }), 'workspace'),
    null,
  );
});

test('service bridge keys cannot use the retired account MCP registry authority', async () => {
  assert.equal(await resolveMcpCliAccount(request('', 'GET', SERVICE_KEY), keyEnv(), 'registry'), null);
  assert.equal(await resolveMcpCliAccount(request('', 'POST', SERVICE_KEY), keyEnv(), 'registry'), null);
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
      await resolveMcpCliAccount(request('/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.read', 'GET', SERVICE_KEY), keyEnv({ service }), 'workspace'),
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
  assert.equal(await resolveMcpCliAccount(request('/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.read', 'GET', SERVICE_KEY), keyEnv({ activeAccount: false }), 'workspace'), null);
});

test('workspace policy denies anonymous callers, mutations and unrecognized operations', async () => {
  const suffix = '/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.write';
  const env = keyEnv();
  assert.equal((await handleMcpWorkspacePolicy(request(suffix), env, null)).status, 401);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix, 'POST'), env, 'a')).status, 405);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix), env, 'a')).status, 400);
});

test('canonical filesystem operation names authorize through the same exact grants, with no widening', async () => {
  const cases = [
    ['filesystem.read', 'workspace.read'],
    ['filesystem.list', 'workspace.list'],
    ['filesystem.stat', 'workspace.stat'],
  ];
  for (const [operation, grant] of cases) {
    for (const [other] of cases) {
      const holder = accountRow({ scopes_json: JSON.stringify([grant, 'terminal.execute']) });
      const expected = other === operation ? 'a' : null;
      assert.equal(
        await resolveMcpCliAccount(workspaceRequest(other), keyEnv({ account: holder }), 'workspace'),
        expected,
        `${grant} holder on ${other}`,
      );
    }
  }
  // Mutating and non-MCP canonical operations have no grant on this surface.
  const broad = accountRow({ scopes_json: JSON.stringify(['account.read', 'terminal.execute', 'file.write']) });
  for (const operation of ['filesystem.write', 'filesystem.patch', 'filesystem.remove', 'filesystem.search', 'filesystem.hash', 'nonsense']) {
    assert.equal(await resolveMcpCliAccount(workspaceRequest(operation), keyEnv({ account: broad }), 'workspace'), null, operation);
  }
  // Service bridge keys: canonical name needs the exact workspace grant too.
  const suffix = '/workspace-policy?workspace_id=w&connection_id=c&operation=filesystem.read';
  assert.equal(await resolveMcpCliAccount(request(suffix, 'GET', SERVICE_KEY), keyEnv(), 'workspace'), 'a');
  assert.equal(
    await resolveMcpCliAccount(request(suffix.replace('filesystem.read', 'filesystem.write'), 'GET', SERVICE_KEY), keyEnv(), 'workspace'),
    null,
  );
});

test('workspace policy endpoint rejects canonical mutating operations', async () => {
  const suffix = op => `/workspace-policy?workspace_id=w&connection_id=c&operation=${op}`;
  assert.equal((await handleMcpWorkspacePolicy(request(suffix('filesystem.write')), keyEnv(), 'a')).status, 400);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix('filesystem.search')), keyEnv(), 'a')).status, 400);
});

test('account wildcard uses the same registered capability gate as scoped account keys', async () => {
  const account = accountRow({ scopes_json: JSON.stringify(['*']) });
  assert.equal(await resolveMcpCliAccount(workspaceRequest(), keyEnv({ account }), 'workspace'), 'a');
  assert.equal(await resolveMcpCliAccount(workspaceRequest(), keyEnv({ account, activeCapabilities: ['terminal.execute'] }), 'workspace'), null);
  assert.equal(await resolveMcpCliAccount(workspaceRequest('workspace.write'), keyEnv({ account }), 'workspace'), null);
});
