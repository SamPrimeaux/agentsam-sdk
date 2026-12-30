import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import crypto from 'node:crypto';
const localVaultKey = crypto.randomBytes(32);
import { runEnv } from '../../src/commands/env.js';
import { ensureAgentEnvLoader, renderEnvShellExports, setProviderCredential, resolveProviderCredential } from '../../src/lib/provider-credentials.js';
import { runApiKey } from '../../src/commands/api-key.js';
import { studioRequest, StudioRequestError } from '../../src/remote-control/studio-client.js';
import { collectWhoami } from '../../src/commands/whoami.js';

function tmpHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-env-api-'));
}

test('load-agent-env.sh delegates to agentsam env shell (no plaintext secrets)', () => {
  const home = tmpHome();
  const loader = ensureAgentEnvLoader({ home });
  const source = fs.readFileSync(loader, 'utf8');
  assert.match(source, /agentsam env shell --profile default/);
  assert.doesNotMatch(source, /export AGENTSAM_API_KEY=/);
  assert.doesNotMatch(source, /env\.d\//);
});

test('env boot-line prints source load-agent-env without provider args', async () => {
  const home = tmpHome();
  const result = await runEnv(['boot-line'], { home, write: () => {} });
  assert.equal(result.command, 'source ~/.agentsam/load-agent-env.sh');
});

test('env shell emits exports from vault without requiring ambient AGENTSAM_API_KEY', async () => {
  const home = tmpHome();
  setProviderCredential('agentsam', 'aak_testsecretvalue1234567890abcdef', {
    home,
    disableOsStore: true, localVaultKey,
  });
  const result = await runEnv(['shell', '--profile', 'default'], {
    home,
    env: {},
    localVaultKey, disableOsStore: true,
    write: () => {},
  });
  assert.match(result.script, /export AGENTSAM_API_KEY=/);
  assert.ok(result.providers.includes('agentsam'));
});

test('service credentials use the existing AGENTSAM_BRIDGE_KEY slot without replacing the account key', async () => {
  const home = tmpHome();
  setProviderCredential('agentsam', 'aak_account_secret_value_123456789', { home, disableOsStore: true, localVaultKey });
  setProviderCredential('agentsam', 'brk_service_secret_value_123456789', { home, disableOsStore: true, localVaultKey });
  const result = await runEnv(['shell', '--profile', 'default'], { home, env: {}, localVaultKey, disableOsStore: true, write: () => {} });
  assert.match(result.script, /export AGENTSAM_API_KEY=/);
  assert.match(result.script, /export AGENTSAM_BRIDGE_KEY=/);
  assert.deepEqual(new Set(result.providers), new Set(['agentsam', 'agentsam:service']));
});

test('renderEnvShellExports prefers vault over empty ambient env', () => {
  const home = tmpHome();
  setProviderCredential('cursor', 'cursor_test_key_value_xxxxxxxx', {
    home,
    disableOsStore: true, localVaultKey,
  });
  const result = renderEnvShellExports({ home, env: {}, localVaultKey, disableOsStore: true, profile: 'default' });
  assert.ok(result.providers.includes('cursor'));
  assert.match(result.script, /export CURSOR_API_KEY=/);
});

test('api-key create stores secret via host mint response', async () => {
  const home = tmpHome();
  const result = await runApiKey(['create', '--name', 'Test Mac', '--store', 'vault', '--activate'], {
    home,
    env: {},
    disableOsStore: true, localVaultKey,
    authorityLoader: async () => ({ value: 'oauth_session_token', kind: 'browser_oauth', source: 'test' }),
    studioRequestImpl: async (route, request) => {
      assert.equal(route, '/api/vault/credentials');
      assert.equal(request.method, 'POST');
      assert.equal(request.authorityMode, 'session');
      return ({
      ok: true,
      credential: { id: 'aakcred_1', name: 'Test Mac', prefix: 'aak_abc…', scopes: ['account:read'] },
      secret_once: 'aak_mintedsecretvalue1234567890abcd',
    });
    },
    write: () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.activated, true);
  assert.equal(result.credential.prefix, 'aak_abc…');
});

test('api-key service creation supports resource subjects and defaults to one-time display', async () => {
  const home = tmpHome();
  let body;
  const result = await runApiKey([
    'create', '--kind', 'service', '--client-type', 'agent',
    '--subject-type', 'connection', '--subject-id', 'conn_123',
    '--scope', 'terminal.manage', '--json',
  ], {
    home,
    env: {},
    authorityLoader: async () => ({ value: 'oauth_session_token', kind: 'browser_oauth', source: 'test' }),
    studioRequestImpl: async (route, request) => {
      assert.equal(route, '/api/vault/credentials');
      assert.equal(request.method, 'POST');
      assert.equal(request.authorityMode, 'session');
      body = request.body;
      return {
        ok: true,
        credential: { id: 'brkcred_1', kind: 'service', subject_type: 'connection', subject_id: 'conn_123', prefix: 'brk_abc…', scopes: ['terminal.manage'] },
        secret_once: 'brk_mintedsecretvalue1234567890abcd',
      };
    },
    write: () => {},
  });
  assert.equal(body.subject_type, 'connection');
  assert.equal(body.subject_id, 'conn_123');
  assert.equal(body.client_type, 'agent');
  assert.deepEqual(body.scopes, ['terminal.manage']);
  assert.equal(result.storage, 'none');
  assert.equal(result.activated, false);
  assert.equal(result.secret_once, 'brk_mintedsecretvalue1234567890abcd');
});

test('api-key rejects a resource-bound service key without its subject ID and rejects wildcard service scopes', async () => {
  await assert.rejects(runApiKey(['create', '--kind', 'service', '--subject-type', 'instance'], { write: () => {} }), /require --subject-id/);
  await assert.rejects(runApiKey(['create', '--kind', 'service', '--permissions', 'all'], { write: () => {} }), /explicit --scope values/);
});

test('api-key rotate requires the selected credential and does not silently choose another active key', async () => {
  const home = tmpHome();
  const result = await runApiKey(['rotate', '--id', 'brkcred_1', '--json'], {
    home,
    env: {},
    authorityLoader: async () => ({ value: 'oauth_session_token', kind: 'browser_oauth', source: 'test' }),
    studioRequestImpl: async (route, request) => {
      if (route === '/api/vault/credentials' && request.method === 'GET') {
        return { credentials: [{ id: 'brkcred_1', kind: 'service', prefix: 'brk_old…', status: 'active' }, { id: 'brkcred_2', kind: 'service', prefix: 'brk_other…', status: 'active' }] };
      }
      assert.equal(route, '/api/vault/credentials/brkcred_1/rotate');
      assert.equal(request.method, 'POST');
      return { credential: { id: 'brkcred_new', kind: 'service', prefix: 'brk_new…' }, secret_once: 'brk_rotatedsecretvalue1234567890' };
    },
    write: () => {},
  });
  assert.equal(result.storage, 'none');
  assert.equal(result.secret_once, 'brk_rotatedsecretvalue1234567890');
});

test('api-key revoke clears only the matching locally stored account key', async () => {
  const home = tmpHome();
  const previous = process.env.AGENTSAM_API_KEY;
  try {
    const secret = 'aak_revoke_this_local_credential_123456789';
    setProviderCredential('agentsam', secret, { home, disableOsStore: true, localVaultKey });
    const result = await runApiKey(['revoke', '--id', 'aakcred_revoke', '--json'], {
      home,
      env: {},
      disableOsStore: true, localVaultKey,
      authorityLoader: async () => ({ value: 'oauth_session_token', kind: 'browser_oauth', source: 'test' }),
      studioRequestImpl: async (route, request) => {
        if (route === '/api/vault/credentials' && request.method === 'GET') {
          return { credentials: [{ id: 'aakcred_revoke', kind: 'account', prefix: `${secret.slice(0, 10)}…`, status: 'active' }] };
        }
        assert.equal(route, '/api/vault/credentials/aakcred_revoke');
        assert.equal(request.method, 'DELETE');
        return { ok: true };
      },
      write: () => {},
    });
    assert.equal(result.local_credential_cleared, true);
    assert.equal(resolveProviderCredential('agentsam', { home, env: {}, disableOsStore: true, localVaultKey }).configured, false);
  } finally {
    if (previous === undefined) delete process.env.AGENTSAM_API_KEY;
    else process.env.AGENTSAM_API_KEY = previous;
  }
});

test('whoami surfaces tokenPermissions and authType from context', async () => {
  const home = tmpHome();
  const status = await collectWhoami({
    home,
    env: {},
    authorityLoader: async () => ({ value: 'aak_presented', kind: 'api_key', source: 'environment' }),
    contextLoader: async () => ({
      user_id: 'au_1',
      account_id: 'acct_1',
      email: 'dev@example.test',
      auth_type: 'api_key',
      tokenPermissions: ['account:read', 'repository:read', 'models:invoke'],
      credential: {
        id: 'aakcred_1',
        name: 'dev-machine',
        prefix: 'aak_7fm…',
        environment: 'development',
        status: 'active',
      },
      cloudflare: { ok: true },
      byok: {},
      terminal: { available: false, instances: [], connections: [] },
    }),
  });
  assert.equal(status.loggedIn, true);
  assert.equal(status.authType, 'api_key');
  assert.deepEqual(status.tokenPermissions, ['account:read', 'repository:read', 'models:invoke']);
  assert.equal(status.credential.name, 'dev-machine');
  assert.doesNotMatch(JSON.stringify(status), /aak_presented/);
});



test('Studio requests use the selected app host and the requested existing authority', async () => {
  let captured;
  const result = await studioRequest('/api/machines', {
    method: 'POST',
    body: { name: 'Build VM' },
    env: {},
    home: tmpHome(),
    authorityMode: 'account',
    hostOrigin: 'https://studio.example.test',
    authorityLoader: async (options) => {
      assert.equal(options.browserSessionOnly, undefined);
      return { value: 'aak_account_key', kind: 'agentsam_api_key' };
    },
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return Response.json({ ok: true });
    },
  });
  assert.deepEqual(result, { ok: true });
  assert.equal(captured.url, 'https://studio.example.test/api/machines');
  assert.equal(captured.init.headers.authorization, 'Bearer aak_account_key');
  assert.deepEqual(JSON.parse(captured.init.body), { name: 'Build VM' });
});

test('interactive Studio administration uses the browser session host, not the platform issuer', async () => {
  let captured;
  await studioRequest('/api/vault/credentials', {
    method: 'GET', env: {}, home: tmpHome(),
    authorityLoader: async (options) => {
      assert.equal(options.browserSessionOnly, true);
      return { value: 'browser_session_token', session: { host_origin: 'https://signed-in-studio.test' } };
    },
    fetchImpl: async (url, init) => {
      captured = { url: String(url), init };
      return Response.json({ ok: true, credentials: [] });
    },
  });
  assert.equal(captured.url, 'https://signed-in-studio.test/api/vault/credentials');
  assert.equal(captured.init.headers.authorization, 'Bearer browser_session_token');
});

test('bridge requests reject existing terminal connection credentials rather than reclassifying them', async () => {
  await assert.rejects(studioRequest('/api/machines', {
    env: { AGENTSAM_BRIDGE_KEY: 'agsc_terminal_connection_secret' },
    authorityMode: 'bridge',
    hostOrigin: 'https://studio.example.test',
  }), (error) => error instanceof StudioRequestError && error.status === 401);
});

test('repository does not normalize AGENTSAM_DEFAULT_APP', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
  const hits = [];
  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'dist') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(js|mjs|ts|tsx|sh|json|md)$/.test(entry.name)) {
        const text = fs.readFileSync(full, 'utf8');
        // Allow docs that explicitly forbid the variable.
        if (/AGENTSAM_DEFAULT_APP/.test(text) && !/no AGENTSAM_DEFAULT_APP|not normalize AGENTSAM_DEFAULT_APP|Remove.*AGENTSAM_DEFAULT_APP|doesNotMatch.*AGENTSAM_DEFAULT_APP|APP_SELECTOR=/.test(text)) {
          if (/process\.env\.AGENTSAM_DEFAULT_APP|AGENTSAM_DEFAULT_APP\s*\|\||\$\{AGENTSAM_DEFAULT_APP/.test(text)) {
            hits.push(full);
          }
        }
      }
    }
  }
  walk(path.join(root, 'src'));
  walk(path.join(root, 'scripts'));
  walk(path.join(root, 'apps/local-studio/backend'));
  assert.deepEqual(hits, []);
});

test('agentsam is the only provider: aak_ and brk_ are kinds, and agentsam-bridge is not a provider id', async () => {
  const home = tmpHome();
  const account = setProviderCredential('agentsam', 'aak_account_secret_value_123456789', { home, disableOsStore: true, localVaultKey });
  const service = setProviderCredential('agentsam', 'brk_service_secret_value_123456789', { home, disableOsStore: true, localVaultKey });
  assert.equal(account.provider, 'agentsam');
  assert.equal(account.kind, 'account');
  assert.equal(service.provider, 'agentsam');
  assert.equal(service.kind, 'service');
  // Saving the service key never replaces the account key (independent slots, independent keys).
  assert.match(resolveProviderCredential('agentsam', { home, env: {}, disableOsStore: true, localVaultKey }).value, /^aak_/);
  assert.match(resolveProviderCredential('agentsam:service', { home, env: {}, disableOsStore: true, localVaultKey }).value, /^brk_/);
  assert.equal(resolveProviderCredential('agentsam-bridge', { home, env: {}, disableOsStore: true, localVaultKey }).error, 'unsupported_provider');
  assert.throws(() => setProviderCredential('agentsam', 'sk-not-an-agentsam-key', { home, disableOsStore: true, localVaultKey }), /credential_prefix_required:aak_/);
});
