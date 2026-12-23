import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeCloudflarePlugin, resolveCloudflareRuntimeGrant } from './plugin-registry.js';
import { updatePluginPreferences } from '@inneranimalmedia/agentsam-sdk/plugins';

test('Cloudflare runtime materializes domain installs only from Local Studio-owned plugin OAuth grants and preserves disabled state', async t => {
  const { createPluginOAuthTestFixture } = await import('./plugin-oauth-test-fixture.mjs');
  const { ensurePluginOAuthInstallation, savePluginOAuthGrant } = await import('./plugin-oauth-store.js');
  const fixture = createPluginOAuthTestFixture({ providers: [
    {
      id: 'plg_cloudflare_parent', pluginKey: 'cloudflare', provider: 'cloudflare',
      connectUrl: '/api/oauth/cloudflare/start', defaults: ['offline_access'],
      available: ['offline_access', 'workers-scripts.read', 'access-policy.read'], required: [],
    },
  ] });
  t.after(() => fixture.sqlite.close());
  const { sqlite, env, log } = fixture;
  const accountId = 'au_test';
  const cloudflareAccountId = '0123456789abcdef0123456789abcdef';
  const now = Math.floor(Date.now() / 1000);

  for (const plugin of [
    {
      id: 'plg_workers', pluginKey: 'cloudflare-developer-platform',
      config: { oauth_permissions: { baseline_scopes: ['offline_access'], packs: [{ id: 'cloudflare-developer-platform', scopes: ['workers-scripts.read', 'workers-scripts.write'], capabilities: ['cloudflare.workers'] }] } },
    },
    {
      id: 'plg_security', pluginKey: 'cloudflare-app-security',
      config: { oauth_permissions: { baseline_scopes: ['offline_access'], packs: [{ id: 'cloudflare-app-security', scopes: ['access-policy.read'] }] } },
    },
    {
      id: 'plg_analytics', pluginKey: 'cloudflare-analytics',
      config: { oauth_permissions: { baseline_scopes: ['offline_access'], packs: [{ id: 'cloudflare-analytics', read_scopes: ['analytics.read'], write_scopes: ['analytics.write'] }] } },
    },
  ]) {
    sqlite.prepare(`INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind,auth_type,config_json,display_name)
      VALUES(?,?,'cloudflare','oauth','oauth',?,?)`).run(
      plugin.id, plugin.pluginKey, JSON.stringify(plugin.config), plugin.pluginKey,
    );
  }

  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare', providerKey: 'cloudflare',
    instanceKey: cloudflareAccountId, providerAccountId: cloudflareAccountId,
  });
  const grant = await savePluginOAuthGrant(env, {
    accountId, pluginId: plugin.id, installationId: installation.id,
    grantKind: 'provider', providerKey: 'cloudflare', providerAccountId: cloudflareAccountId,
    clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    resourceUrl: 'https://api.cloudflare.com/client/v4/', issuerUrl: 'https://dash.cloudflare.com',
    credentials: {
      access_token: 'cloudflare-access-token', refresh_token: 'cloudflare-refresh-token',
      token_type: 'Bearer', expires_at: now + 3600,
      scopes: ['offline_access', 'workers-scripts.read', 'access-policy.read'],
    },
    scopes: ['offline_access', 'workers-scripts.read', 'access-policy.read'], expiresAt: now + 3600,
    metadata: { oauth_client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID },
  });

  const { installation: securityInstall } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare-app-security', providerKey: 'cloudflare',
    instanceKey: `cloudflare:${cloudflareAccountId}`, providerAccountId: cloudflareAccountId,
  });
  sqlite.prepare(`UPDATE agentsam_plugin_installations
    SET enabled=0,setup_status='disabled',config_json=? WHERE id=?`).run(
      JSON.stringify({ user_disabled: 1 }), securityInstall.id,
    );

  let installedManifest = null;
  const result = await materializeCloudflarePlugin(env, accountId, {
    installPlugin: async (_db, options) => {
      installedManifest = options.manifest;
      return { plugin_id: 'plg_runtime', plugin_key: 'cloudflare-api-runtime' };
    },
  });

  assert.equal(installedManifest.plugin_key, 'cloudflare-api-runtime');
  assert.equal(installedManifest.health_strategy, 'none');
  assert.equal(result.domainPlugins.length, 3);
  const workers = result.domainPlugins.find(row => row.plugin_key === 'cloudflare-developer-platform');
  const security = result.domainPlugins.find(row => row.plugin_key === 'cloudflare-app-security');
  assert.equal(workers.enabled, 1);
  assert.equal(workers.setup_status, 'connected');
  const workersInstall = sqlite.prepare(`SELECT secret_ref,enabled,setup_status FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key=?`).get(accountId, 'plg_workers', `cloudflare:${cloudflareAccountId}`);
  assert.equal(workersInstall.secret_ref, `plugin-oauth-grant:${grant.id}`);
  assert.equal(workersInstall.enabled, 1);
  assert.equal(workersInstall.setup_status, 'connected');
  const workersConfig = JSON.parse(sqlite.prepare(`SELECT config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key=?`).get(accountId, 'plg_workers', `cloudflare:${cloudflareAccountId}`).config_json);
  assert.deepEqual(workersConfig.granted_scopes, ['offline_access', 'workers-scripts.read'],
    'pack inherits only the authorized subset of the shared provider grant');
  assert.deepEqual(workersConfig.missing_scopes, ['workers-scripts.write']);
  assert.equal(workersConfig.granted_scope_count, 2);
  assert.equal(workersConfig.provider_granted_scope_count, 3);
  assert.deepEqual(JSON.parse(sqlite.prepare(`SELECT capabilities_json FROM agentsam_plugins WHERE id='plg_workers'`).get().capabilities_json),
    ['cloudflare.workers'], 'empty capabilities_json is filled from the owning pack');
  assert.equal(security.enabled, 0);
  assert.equal(security.setup_status, 'disabled');
  const analytics = result.domainPlugins.find(row => row.plugin_key === 'cloudflare-analytics');
  assert.equal(analytics.enabled, 1, 'an intentionally partial provider grant must not disable an unrelated domain plugin');
  assert.equal(analytics.setup_status, 'connected');
  assert.equal(analytics.missing_scope_count, 2, 'ungranted operation scopes remain visible for operation-level enforcement');
  const analyticsInstall = sqlite.prepare(`SELECT enabled,setup_status,config_json FROM agentsam_plugin_installations WHERE account_id=? AND plugin_id=? AND instance_key=?`).get(accountId, 'plg_analytics', `cloudflare:${cloudflareAccountId}`);
  assert.equal(analyticsInstall.enabled, 1);
  assert.equal(analyticsInstall.setup_status, 'connected');
  assert.deepEqual(JSON.parse(analyticsInstall.config_json).missing_scopes, ['analytics.read', 'analytics.write']);
  const securityConfig = JSON.parse(sqlite.prepare('SELECT config_json FROM agentsam_plugin_installations WHERE id=?').get(securityInstall.id).config_json);
  assert.equal(securityConfig.user_disabled, 1);
  assert.ok(log.every(entry => !entry.sql.includes('user_oauth_tokens')),
    'Cloudflare domain installs must use agentsam_plugin_oauth_grants, never the legacy user token table');
  assert.ok(log.some(entry => entry.sql.includes('FROM agentsam_plugin_oauth_grants')));
  assert.equal(log.some(entry => entry.sql.includes('agentsam_plugin_health_checks')), false,
    'materializing a connected Cloudflare installation must not create health evidence');
});

test('user-initiated plugin enable changes persist an explicit per-install disable preference', async () => {
  async function update(enabled) {
    const writes = [];
    const row = {
      id: 'plg_test', plugin_key: 'example-plugin', account_id: 'acct-1',
      mention_aliases_json: '[]', capabilities_json: '[]', tool_lanes_json: '[]',
      config_json: '{}', metadata_json: '{}', install_config_json: '{}',
    };
    const db = {
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async run() {
                writes.push({ sql, args });
                return { success: true, meta: { changes: 1 } };
              },
              async first() { return row; },
            };
          },
        };
      },
    };
    await updatePluginPreferences(db, {
      accountId: 'acct-1',
      pluginId: 'plg_test',
      enabled,
      userInitiated: true,
    });
    return writes[0];
  }

  const disabled = await update(false);
  assert.match(disabled.sql, /config_json=json_set/);
  assert.deepEqual(disabled.args.slice(0, 2), [0, 1]);

  const enabled = await update(true);
  assert.match(enabled.sql, /config_json=json_set/);
  assert.deepEqual(enabled.args.slice(0, 2), [1, 0]);
});

test('plugin preference values stay aligned when enabled and visibility fields are updated together', async () => {
  const writes = [];
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              writes.push({ sql, args });
              return { success: true, meta: { changes: 1 } };
            },
            async first() {
              return {
                id: 'plg_test', plugin_key: 'example-plugin', account_id: 'acct-1',
                mention_aliases_json: '[]', capabilities_json: '[]', tool_lanes_json: '[]',
                config_json: '{}', metadata_json: '{}', install_config_json: '{}',
              };
            },
          };
        },
      };
    },
  };
  await updatePluginPreferences(db, {
    accountId: 'acct-1',
    pluginId: 'plg_test',
    enabled: false,
    composerVisible: true,
    settingsVisible: false,
    displayName: 'Example',
    userInitiated: true,
  });
  assert.deepEqual(writes[0].args.slice(0, 5), [0, 1, 0, 1, 'Example']);
});

test('runtime grant resolution uses the shared provider grant and rejects IAM, disabled, and foreign accounts', async t => {
  const { createPluginOAuthTestFixture } = await import('./plugin-oauth-test-fixture.mjs');
  const { ensurePluginOAuthInstallation, savePluginOAuthGrant } = await import('./plugin-oauth-store.js');
  const fixture = createPluginOAuthTestFixture({ providers: [
    { id: 'plg_cf', pluginKey: 'cloudflare', provider: 'cloudflare', connectUrl: '/x', defaults: [], available: ['workers-scripts.read'], required: [] },
    { id: 'plg_iam', pluginKey: 'inneranimalmedia-cf-oauth', provider: 'cloudflare', connectUrl: '/y', defaults: [], available: ['workers-scripts.write'], required: [] },
  ] });
  t.after(() => fixture.sqlite.close());
  const { sqlite, env } = fixture;
  const now = Math.floor(Date.now() / 1000);
  const cfAccount = 'a'.repeat(32);
  async function addGrant(owner, pluginKey, providerAccountId, scopes, clientId) {
    const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
      accountId: owner, pluginKey, providerKey: 'cloudflare',
      instanceKey: providerAccountId, providerAccountId,
    });
    await savePluginOAuthGrant(env, {
      accountId: owner, pluginId: plugin.id, installationId: installation.id,
      grantKind: 'provider', providerKey: 'cloudflare', providerAccountId, clientId,
      credentials: { access_token: 'test-token', refresh_token: 'test-refresh', expires_at: now + 3600 },
      scopes, expiresAt: now + 3600,
    });
    return installation;
  }
  await addGrant('au_owner', 'cloudflare', cfAccount, ['workers-scripts.read'], env.CLOUDFLARE_OAUTH_CLIENT_ID);
  // Disabled IAM installation with a different client must never satisfy the runtime.
  const iamInstall = await addGrant('au_iam_only', 'inneranimalmedia-cf-oauth', 'b'.repeat(32),
    ['workers-scripts.write'], 'iam-client');
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?").run(iamInstall.id);

  const grant = await resolveCloudflareRuntimeGrant(env, 'au_owner', {});
  assert.equal(grant.accountId, cfAccount);
  assert.deepEqual(grant.grantedScopes, ['workers-scripts.read']);
  await assert.rejects(resolveCloudflareRuntimeGrant(env, 'au_iam_only', {}), { code: 'cloudflare_connection_missing' });
  await assert.rejects(resolveCloudflareRuntimeGrant(env, 'au_owner', { accountId: 'b'.repeat(32) }),
    { code: 'cloudflare_account_not_found' });
  await assert.rejects(resolveCloudflareRuntimeGrant(env, 'au_owner', { accountId: 'not-an-account' }),
    { code: 'cloudflare_account_identifier_required' });

  const second = 'c'.repeat(32);
  await addGrant('au_owner', 'cloudflare', second, ['d1.read'], env.CLOUDFLARE_OAUTH_CLIENT_ID);
  await assert.rejects(resolveCloudflareRuntimeGrant(env, 'au_owner', {}), {code:'cloudflare_account_selection_required'});
  const { createCloudflarePluginOAuthStore } = await import('./cloudflare-plugin-oauth.js');
  const store = createCloudflarePluginOAuthStore(env);
  assert.equal((await store.setPreferred('au_owner', second)).ok, true);
  assert.equal((await resolveCloudflareRuntimeGrant(env, 'au_owner', {})).accountId, second);
  assert.equal((await store.resolveAccessToken('au_owner', {})).accountId, second);

  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE account_id='au_owner'").run();
  await assert.rejects(resolveCloudflareRuntimeGrant(env, 'au_owner', { accountId: cfAccount }),
    { code: 'cloudflare_connection_disabled' });
});

test('Cloudflare parent runtime agrees with packs: an incomplete grant is configured, never connected', async t => {
  const { createPluginOAuthTestFixture } = await import('./plugin-oauth-test-fixture.mjs');
  const { ensurePluginOAuthInstallation, savePluginOAuthGrant } = await import('./plugin-oauth-store.js');
  const fixture = createPluginOAuthTestFixture({ providers: [
    {
      id: 'plg_cloudflare_parent', pluginKey: 'cloudflare', provider: 'cloudflare',
      connectUrl: '/api/oauth/cloudflare/start', defaults: ['offline_access'],
      available: ['offline_access'], required: [],
    },
  ] });
  t.after(() => fixture.sqlite.close());
  const { sqlite, env } = fixture;
  const accountId = 'au_test';
  const cloudflareAccountId = '0123456789abcdef0123456789abcdef';
  const now = Math.floor(Date.now() / 1000);

  // Parent runtime installation previously stamped connected/healthy.
  sqlite.prepare(`INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind,auth_type,config_json,display_name)
    VALUES('plg_runtime','cloudflare-api-runtime','cloudflare','oauth','oauth','{}','Cloudflare')`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations(account_id,plugin_id,instance_key,enabled,setup_status,health_status)
    VALUES(?, 'plg_runtime', 'local-studio-pkce', 1, 'connected', 'healthy')`).run(accountId);

  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare', providerKey: 'cloudflare',
    instanceKey: cloudflareAccountId, providerAccountId: cloudflareAccountId,
  });
  // Active grant row, but no refresh token: packs call this configured/
  // degraded, so the parent must not claim connected.
  await savePluginOAuthGrant(env, {
    accountId, pluginId: plugin.id, installationId: installation.id,
    grantKind: 'provider', providerKey: 'cloudflare', providerAccountId: cloudflareAccountId,
    clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    resourceUrl: 'https://api.cloudflare.com/client/v4/', issuerUrl: 'https://dash.cloudflare.com',
    credentials: { access_token: 'cloudflare-access-token', token_type: 'Bearer', expires_at: now + 3600, scopes: ['offline_access'] },
    scopes: ['offline_access'], expiresAt: now + 3600,
    metadata: { oauth_client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID },
  });

  const result = await materializeCloudflarePlugin(env, accountId, {
    installPlugin: async () => ({ plugin_id: 'plg_runtime', plugin_key: 'cloudflare-api-runtime' }),
  });
  assert.equal(result.parent.connected, false);
  assert.equal(result.parent.setup_status, 'configured');
  assert.equal(result.parent.health_status, 'degraded');
  const parent = sqlite.prepare(`SELECT setup_status,health_status,last_error_code FROM agentsam_plugin_installations
    WHERE account_id=? AND plugin_id='plg_runtime' AND instance_key='local-studio-pkce'`).get(accountId);
  assert.equal(parent.setup_status, 'configured');
  assert.equal(parent.health_status, 'degraded');
  assert.equal(parent.last_error_code, 'cloudflare_connection_incomplete');
});
