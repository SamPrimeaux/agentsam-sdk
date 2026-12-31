import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';
import { sealLegacyIamOauthToken } from '@inneranimalmedia/agentsam-vault/oauth';
import {
  ensurePluginOAuthInstallation,
  getPluginOAuthCredentials,
  getPluginOAuthGrant,
  listPluginOAuthGrants,
  markPluginOAuthGrantRefreshFailure,
  markPluginOAuthGrantRefreshSuccess,
  revokePluginOAuthGrant,
  savePluginOAuthGrant,
  savePluginOAuthState,
  consumePluginOAuthState,
  updatePluginOAuthGrantCredentials,
  withPluginOAuthRefreshLease,
} from './plugin-oauth-store.js';

class D1Statement {
  constructor(db, sql) {
    this.db = db;
    this.sql = sql;
    this.values = [];
  }
  bind(...values) {
    this.values = values;
    return this;
  }
  first() {
    return this.db.prepare(this.sql).get(...this.values) || null;
  }
  all() {
    return { results: this.db.prepare(this.sql).all(...this.values) };
  }
  run() {
    const result = this.db.prepare(this.sql).run(...this.values);
    return { meta: { changes: Number(result.changes || 0), last_row_id: Number(result.lastInsertRowid || 0) } };
  }
}

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE agentsam_plugins(
      id TEXT PRIMARY KEY,plugin_key TEXT UNIQUE,provider_key TEXT,plugin_kind TEXT,
      composer_visible INTEGER DEFAULT 1,settings_visible INTEGER DEFAULT 1,display_name TEXT
    );
    INSERT INTO agentsam_plugins VALUES('plg_gmail','google-gmail','google_gmail','oauth',1,1,'Gmail');
    CREATE TABLE agentsam_plugin_installations(
      id TEXT PRIMARY KEY DEFAULT ('pinst_' || lower(hex(randomblob(8)))),
      account_id TEXT NOT NULL,plugin_id TEXT NOT NULL,instance_key TEXT NOT NULL DEFAULT 'default',
      enabled INTEGER NOT NULL DEFAULT 1,setup_status TEXT NOT NULL DEFAULT 'unconfigured',
      secret_ref TEXT,resource_scope_json TEXT NOT NULL DEFAULT '{}',config_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      health_status TEXT NOT NULL DEFAULT 'unknown',last_health_at INTEGER,last_healthy_at INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,last_error_code TEXT,last_error_message TEXT,
      composer_visible INTEGER NOT NULL DEFAULT 1,settings_visible INTEGER NOT NULL DEFAULT 1,
      UNIQUE(account_id,plugin_id,instance_key)
    );
    CREATE TABLE agentsam_plugin_oauth_grants(
      id TEXT PRIMARY KEY,account_id TEXT NOT NULL,plugin_id TEXT NOT NULL,installation_id TEXT NOT NULL UNIQUE,
      grant_kind TEXT NOT NULL,provider_key TEXT NOT NULL,provider_account_id TEXT,client_id TEXT,
      resource_url TEXT,issuer_url TEXT,credentials_ciphertext TEXT,credential_format TEXT NOT NULL,
      scopes_json TEXT NOT NULL,expires_at INTEGER,connected_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
      revoked_at INTEGER,last_refresh_at INTEGER,last_refresh_error_code TEXT,
      refresh_failure_count INTEGER NOT NULL DEFAULT 0,metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE agentsam_plugin_oauth_states(
      state_hash TEXT PRIMARY KEY,account_id TEXT NOT NULL,plugin_id TEXT NOT NULL,client_id TEXT NOT NULL,
      verifier_ciphertext TEXT NOT NULL,scopes_json TEXT NOT NULL,resource_url TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,source_client TEXT NOT NULL DEFAULT 'web',expires_at INTEGER NOT NULL,
      consumed_at INTEGER,created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      flow_kind TEXT NOT NULL DEFAULT 'remote_plugin',provider_key TEXT,installation_id TEXT,
      state_format TEXT NOT NULL DEFAULT 'legacy_plugin_v1',metadata_json TEXT NOT NULL DEFAULT '{}'
    );
  `);
  const DB = {
    prepare: (sql) => new D1Statement(sqlite, sql),
    batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(statement => statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, env: { DB, VAULT_MASTER_KEY: 'agentsam-plugin-oauth-store-test-key' } };
}

test('plugin OAuth store owns provider connections, encrypted credentials and one-time state', async () => {
  const { sqlite, env } = fixture();
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId: 'au_owner',
    pluginKey: 'google-gmail',
    providerKey: 'google_gmail',
    instanceKey: 'sam@example.com',
    providerAccountId: 'sam@example.com',
  });
  assert.equal(plugin.id, 'plg_gmail');

  const grant = await savePluginOAuthGrant(env, {
    accountId: 'au_owner',
    pluginId: plugin.id,
    installationId: installation.id,
    providerKey: 'google_gmail',
    providerAccountId: 'sam@example.com',
    clientId: 'google-client',
    resourceUrl: 'https://www.googleapis.com/',
    issuerUrl: 'https://accounts.google.com',
    credentials: {
      access_token: 'access-secret',
      refresh_token: 'refresh-secret',
      token_type: 'Bearer',
      expires_at: 2000000000,
      scopes: ['openid','email'],
    },
    scopes: ['openid','email'],
    expiresAt: 2000000000,
    metadata: { email: 'sam@example.com' },
  });

  assert.equal(grant.grant_kind, 'provider');
  assert.equal(grant.credential_format, 'oauth-envelope-v1');
  assert.equal(grant.installation_id, installation.id);
  assert.match(grant.secret_ref, /^plugin-oauth-grant:pgrant_/);
  assert.doesNotMatch(grant.credentials_ciphertext, /access-secret|refresh-secret/);

  const credentials = await getPluginOAuthCredentials(env, grant);
  assert.equal(credentials.access_token, 'access-secret');
  assert.equal(credentials.refresh_token, 'refresh-secret');
  assert.deepEqual(credentials.scopes, ['openid','email']);

  const listed = await listPluginOAuthGrants(env, 'au_owner', { pluginKey: 'google-gmail' });
  assert.equal(listed.length, 1);
  assert.equal(listed[0].installation_id, installation.id);

  await markPluginOAuthGrantRefreshFailure(env, grant, 'token_expired');
  const failed = await getPluginOAuthGrant(env, 'au_owner', installation.id);
  assert.equal(failed.last_refresh_error_code, 'token_expired');
  assert.equal(failed.refresh_failure_count, 1);
  assert.equal(failed.health_status, 'auth_error');

  await markPluginOAuthGrantRefreshSuccess(env, failed);
  const healthy = await getPluginOAuthGrant(env, 'au_owner', installation.id);
  assert.equal(healthy.last_refresh_error_code, null);
  assert.equal(healthy.refresh_failure_count, 0);

  await savePluginOAuthState(env, {
    stateHash: 'state_hash_1',
    accountId: 'au_owner',
    pluginId: plugin.id,
    providerKey: 'google_gmail',
    installationId: installation.id,
    clientId: 'google-client',
    verifier: 'pkce-verifier',
    payload: { return_to: '/admin/mail' },
    scopes: ['openid','email'],
    resourceUrl: 'https://accounts.google.com',
    redirectUri: 'https://agentsam.example.test/api/oauth/google/callback',
    flowKind: 'provider',
    sourceClient: 'web',
    expiresAt: Math.floor(Date.now() / 1000) + 600,
  });
  const consumed = await consumePluginOAuthState(env, 'state_hash_1');
  assert.equal(consumed.row.flow_kind, 'provider');
  assert.equal(consumed.row.provider_key, 'google_gmail');
  assert.equal(consumed.payload.verifier, 'pkce-verifier');
  assert.equal(consumed.payload.return_to, '/admin/mail');
  assert.equal(await consumePluginOAuthState(env, 'state_hash_1'), null);

  const disconnected = await revokePluginOAuthGrant(env, 'au_owner', installation.id);
  assert.equal(disconnected.ok, true);
  assert.equal(await getPluginOAuthGrant(env, 'au_owner', installation.id), null);
  const installAfterDisconnect = sqlite.prepare(
    'SELECT setup_status,secret_ref FROM agentsam_plugin_installations WHERE id=?',
  ).get(installation.id);
  assert.deepEqual([installAfterDisconnect.setup_status,installAfterDisconnect.secret_ref],['unconfigured',null]);
  sqlite.close();
});

test('refresh lease serializes callers and a superseded failure does not flag the connection', async () => {
  const { sqlite, env } = fixture();
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations (id,account_id,plugin_id,setup_status,health_status) VALUES ('pinst_1','acct_1','plg_gmail','connected','healthy')`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_oauth_grants (id,account_id,plugin_id,installation_id,grant_kind,provider_key,credentials_ciphertext,credential_format,scopes_json,connected_at,updated_at)
    VALUES ('pgrant_1','acct_1','plg_gmail','pinst_1','provider','google_gmail','old','plugin_v1','[]',1,1)`).run();
  const stale = { ...sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants').get() };

  let spent = 0;
  const refresh = () => withPluginOAuthRefreshLease(env, stale, async (current) => {
    if (current.credentials_ciphertext !== 'old') return 'reused';
    await new Promise((resolve) => setTimeout(resolve, 30));
    spent += 1;
    sqlite.prepare("UPDATE agentsam_plugin_oauth_grants SET credentials_ciphertext='new'").run();
    return 'refreshed';
  }, { pollMs: 5 });
  assert.deepEqual((await Promise.all([refresh(), refresh(), refresh()])).sort(), ['refreshed', 'reused', 'reused']);
  assert.equal(spent, 1);
  assert.equal(sqlite.prepare('SELECT metadata_json AS m FROM agentsam_plugin_oauth_grants').get().m, '{}', 'lease released');

  await markPluginOAuthGrantRefreshFailure(env, stale, 'invalid_grant', { authError: true });
  assert.equal(sqlite.prepare('SELECT health_status AS h FROM agentsam_plugin_installations').get().h, 'healthy');
});

test('plugin OAuth store rewraps legacy user-token ciphertext into the plugin grant envelope', async () => {
  const { sqlite, env } = fixture();
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId: 'au_owner',
    pluginKey: 'google-gmail',
    providerKey: 'google_gmail',
    instanceKey: 'legacy@example.com',
    providerAccountId: 'legacy@example.com',
  });
  const access = await sealLegacyIamOauthToken(env.VAULT_MASTER_KEY, 'legacy-access');
  const refresh = await sealLegacyIamOauthToken(env.VAULT_MASTER_KEY, 'legacy-refresh');
  const legacyEnvelope = JSON.stringify({
    legacy_access_token_encrypted: access,
    legacy_refresh_token_encrypted: refresh,
    legacy_aad_provider: 'google_gmail',
    legacy_account_id: 'au_owner',
    legacy_account_identifier: 'legacy@example.com',
    legacy_oauth_owner: 'inneranimalmedia',
    legacy_oauth_client_id: 'legacy-inneranimalmedia',
    legacy_scopes: 'openid email',
    legacy_metadata_json: '{"email":"legacy@example.com"}',
  });
  sqlite.prepare(`
    INSERT INTO agentsam_plugin_oauth_grants(
      id,account_id,plugin_id,installation_id,grant_kind,provider_key,provider_account_id,
      credentials_ciphertext,credential_format,scopes_json,connected_at,updated_at,metadata_json
    ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)
  `).run(
    'pgrant_legacy','au_owner',plugin.id,installation.id,'provider','google_gmail',
    'legacy@example.com',legacyEnvelope,'legacy_user_oauth_v1','["openid email"]',1,1,'{}',
  );
  const grant = await getPluginOAuthGrant(env,'au_owner',installation.id);
  const credentials = await getPluginOAuthCredentials(env,grant);
  assert.equal(credentials.access_token,'legacy-access');
  assert.equal(credentials.refresh_token,'legacy-refresh');
  assert.equal(credentials.oauth_owner,'inneranimalmedia');
  const migrated = sqlite.prepare(
    'SELECT credential_format,credentials_ciphertext FROM agentsam_plugin_oauth_grants WHERE id=?',
  ).get('pgrant_legacy');
  assert.equal(migrated.credential_format,'oauth-envelope-v1');
  assert.doesNotMatch(migrated.credentials_ciphertext,/legacy-access|legacy-refresh/);
  sqlite.close();
});

test('explicit connect clears user_disabled and enables; late refresh never re-disables', async () => {
  const { sqlite, env } = fixture();
  const accountId = 'au_owner';
  const providerKey = 'google_gmail';
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, providerKey, pluginKey: 'google-gmail', instanceKey: 'disabled',
  });
  sqlite.prepare("UPDATE agentsam_plugin_installations SET config_json=? WHERE id=?")
    .run(JSON.stringify({ user_disabled: 1 }), installation.id);
  const grant = await savePluginOAuthGrant(env, {
    accountId, providerKey, pluginId: plugin.id, installationId: installation.id,
    credentials: { access_token: 'fixture' },
  });
  const row = () => sqlite.prepare('SELECT * FROM agentsam_plugin_installations WHERE id=?').get(installation.id);
  // Single authorization: the explicit Connect that saved this grant is the
  // approval, so the prior switch-off is cleared, never reported connected
  // while disabled.
  assert.deepEqual([row().enabled, row().setup_status], [1, 'connected']);
  assert.equal(JSON.parse(row().config_json).user_disabled, undefined);
  await markPluginOAuthGrantRefreshFailure(env, grant, 'token_expired');
  assert.deepEqual([row().enabled, row().setup_status], [1, 'connected']);
  await markPluginOAuthGrantRefreshSuccess(env, grant);
  assert.deepEqual([row().enabled, row().setup_status], [1, 'connected']);
});

test('disabled catalog installation skips MCP probes', async () => {
  const { checkMcpHealth } = await import('./custom-mcp.js');
  const db = { prepare: () => ({ bind: () => ({ first: async () => ({ setup_status: 'disabled' }) }) }) };
  let requests = 0;
  const result = await checkMcpHealth({ DB: db }, 'au_owner', 'plg_test', () => { requests++; });
  assert.equal(result.status, 'disabled');
  assert.equal(requests, 0);
});

test('custom MCP discovery is verified without claiming tool execution', async () => {
  const { checkMcpHealth } = await import('./custom-mcp.js');
  const installed = {
    plugin_kind: 'mcp', auth_type: 'none',
    metadata_json: '{"custom_mcp":true,"identity_mode":"none"}',
    endpoint_url: 'https://example.test/mcp', setup_status: 'connected',
    plugin_key: 'mcp-test', installation_id: 'pinst_test',
  };
  const recorded = [];
  const db = {
    prepare: sql => ({
      bind: (...values) => ({ sql, values, first: async () => installed }),
      all: async () => ({ results: [] }),
    }),
    batch: async statements => recorded.push(...statements),
  };
  const methods = [];
  const result = await checkMcpHealth({ DB: db }, 'au_owner', 'plg_test', async (_url, init) => {
    const request = JSON.parse(init.body);
    methods.push(request.method);
    if (request.method === 'notifications/initialized') return new Response(null, { status: 202 });
    const result = request.method === 'initialize'
      ? { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'test', version: '1' } }
      : { tools: [{ name: 'example.read' }] };
    return Response.json({ jsonrpc: '2.0', id: request.id, result });
  });
  assert.deepEqual(methods, ['initialize', 'notifications/initialized', 'tools/list']);
  assert.equal(result.status, 'unknown');
  assert.equal(result.discoveryVerified, true);
  assert.equal(result.executionVerified, false);
  assert.equal(result.toolCount, 1);
  assert.equal(recorded.length, 1, 'discovery alone must not update installation execution health');
  const evidence = JSON.parse(recorded[0].values.at(-1));
  assert.equal(evidence.discovery_verified, true);
  assert.equal(evidence.execution_verified, false);
  const denied = await checkMcpHealth({ DB: db }, 'au_owner', 'plg_test', async () => new Response(null, { status: 403 }));
  assert.equal(denied.status, 'auth_error');
  assert.equal(denied.discoveryVerified, false);
});

test('failed plugin provisioning rolls back the grant and keeps the previous authorization', async t => {
  const { sqlite, env } = fixture();
  t.after(() => sqlite.close());
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId: 'au_owner', pluginKey: 'google-gmail', providerKey: 'google_gmail',
  });
  const input = {
    accountId: 'au_owner', pluginId: plugin.id, installationId: installation.id,
    providerKey: 'google_gmail', credentials: { access_token: 'previous-token' }, scopes: ['mail.read'],
  };
  const previous = await savePluginOAuthGrant(env, input);
  sqlite.exec(`CREATE TRIGGER fail_installation_update BEFORE UPDATE ON agentsam_plugin_installations
    BEGIN SELECT RAISE(ABORT, 'installation projection failed'); END;`);
  await assert.rejects(savePluginOAuthGrant(env, {
    ...input, credentials: { access_token: 'replacement-token' }, scopes: ['mail.read', 'mail.send'],
  }), /installation projection failed/);
  const stored = await getPluginOAuthGrant(env, input.accountId, input.installationId);
  assert.equal(stored.id, previous.id);
  assert.deepEqual(JSON.parse(stored.scopes_json), ['mail.read']);
  assert.equal((await getPluginOAuthCredentials(env, stored)).access_token, 'previous-token');
});

test('remote OAuth cannot replace a grant after disconnect cancelled its state', async t => {
  const { sqlite, env } = fixture();
  t.after(() => sqlite.close());
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId: 'au_owner', pluginKey: 'google-gmail', providerKey: 'google_gmail',
  });
  sqlite.prepare("UPDATE agentsam_plugins SET plugin_kind='mcp' WHERE id=?").run(plugin.id);
  sqlite.exec('CREATE TABLE projected_mcp_tools (name TEXT NOT NULL)');
  const input = {
    accountId: 'au_owner', pluginId: plugin.id, installationId: installation.id,
    providerKey: 'google_gmail', grantKind: 'remote_plugin', credentials: { access_token: 'previous-token' },
  };
  const stateHash = 'test-consumed-state';
  await savePluginOAuthState(env, {
    ...input, stateHash, clientId: 'test-client', resourceUrl: 'https://example.com/mcp',
    redirectUri: 'https://example.com/oauth/callback', verifier: 'test-verifier',
    flowKind: 'remote_plugin', expiresAt: Math.floor(Date.now() / 1000) + 60,
  });
  await consumePluginOAuthState(env, stateHash);
  const options = {
    stateHash,
    project: authorization => [
      env.DB.prepare(`INSERT INTO projected_mcp_tools SELECT 'mail.read' WHERE ${authorization.sql}`)
        .bind(...authorization.args),
    ],
  };
  const previous = await savePluginOAuthGrant(env, input, options);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM projected_mcp_tools').get().n, 1);
  sqlite.prepare('DELETE FROM agentsam_plugin_oauth_states WHERE state_hash=?').run(stateHash);
  const replacement = { ...input, credentials: { access_token: 'replacement-token' } };
  await assert.rejects(savePluginOAuthGrant(env, replacement, options), /plugin_oauth_state_cancelled/);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM projected_mcp_tools').get().n, 1);
  const stored = await getPluginOAuthGrant(env, input.accountId, input.installationId);
  assert.equal(stored.id, previous.id);
  assert.equal((await getPluginOAuthCredentials(env, stored)).access_token, 'previous-token');
});

test('Cloudflare refresh returns narrowed committed scopes to all concurrent callers', async () => {
  const { sqlite, env } = fixture();
  env.CLOUDFLARE_OAUTH_CLIENT_ID = 'cf-test-client';
  const accountId = 'au_owner';
  const providerAccountId = 'abc123abc123abc123abc123abc123ab';
  sqlite.prepare("INSERT INTO agentsam_plugins VALUES('plg_cf','cloudflare','cloudflare','oauth',1,1,'Cloudflare')").run();
  sqlite.exec("ALTER TABLE agentsam_plugins ADD COLUMN config_json TEXT NOT NULL DEFAULT '{}'");
  sqlite.prepare("UPDATE agentsam_plugins SET config_json=? WHERE plugin_key='cloudflare'").run(JSON.stringify({
    oauth_client_id:env.CLOUDFLARE_OAUTH_CLIENT_ID, oauth_authority:'cloudflare', token_auth_method:'none_pkce',
    callback_url:'https://agentsam.example/api/connections/cloudflare/callback',
  }));
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare', providerKey: 'cloudflare',
    instanceKey: providerAccountId, providerAccountId,
  });
  const scopes = ['offline_access', 'd1.read', 'workers-scripts.read'];
  await savePluginOAuthGrant(env, {
    accountId, pluginId: plugin.id, installationId: installation.id,
    providerKey: 'cloudflare', providerAccountId, clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    resourceUrl: 'https://api.cloudflare.com/client/v4/', issuerUrl: 'https://dash.cloudflare.com',
    credentials: { access_token: 'old-access', refresh_token: 'old-refresh', expires_at: 1, scopes },
    scopes, expiresAt: 1,
  });
  // A stale Worker identity client must not select the infrastructure grant.
  env.CLOUDFLARE_OAUTH_CLIENT_ID = 'stale-identity-client';
  const store = createCloudflarePluginOAuthStore(env);
  assert.equal((await store.resolveOAuthClient()).clientId, 'cf-test-client');
  let refreshes = 0;
  const fetchImpl = async () => {
    refreshes++;
    await new Promise(resolve => setTimeout(resolve, 25));
    return Response.json({ access_token: 'new-access', refresh_token: 'new-refresh', scope: 'd1.read images.read', expires_in: 3600 });
  };
  const resolve = () => store.resolveAccessToken(accountId, { accountId: providerAccountId, fetchImpl });
  const results = await Promise.all([resolve(), resolve()]);
  assert.equal(refreshes, 1);
  for (const result of results) {
    assert.equal(result.bearerToken, 'new-access');
    assert.deepEqual(result.grantedScopes, ['d1.read']);
  }
  const grant = await getPluginOAuthGrant(env, accountId, installation.id);
  assert.deepEqual(JSON.parse(grant.scopes_json), ['d1.read']);
  assert.equal((await getPluginOAuthCredentials(env, grant)).refresh_token, 'new-refresh');
  assert.doesNotMatch(grant.credentials_ciphertext, /new-access|new-refresh/);
  sqlite.close();
});
