import assert from 'node:assert/strict';
import test from 'node:test';
import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { ensurePluginOAuthInstallation, getPluginOAuthGrantByProviderAccount, savePluginOAuthGrant } from './plugin-oauth-store.js';

test('Cloudflare reconnect refuses to overwrite a grant owned by a different OAuth client', async t => {
  const fixture = createPluginOAuthTestFixture({ providers: [
    {
      id: 'plg_cloudflare', pluginKey: 'cloudflare', provider: 'cloudflare',
      connectUrl: '/api/oauth/cloudflare/start', defaults: ['offline_access'],
      available: ['offline_access'], required: [],
    },
  ] });
  t.after(() => fixture.sqlite.close());
  const { sqlite, env } = fixture;
  const accountId = 'au_test';
  const providerAccountId = '0123456789abcdef0123456789abcdef';
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare', providerKey: 'cloudflare',
    instanceKey: providerAccountId, providerAccountId,
  });
  const now = Math.floor(Date.now() / 1000);
  const oldGrant = await savePluginOAuthGrant(env, {
    accountId, pluginId: plugin.id, installationId: installation.id,
    grantKind: 'provider', providerKey: 'cloudflare', providerAccountId,
    clientId: 'old-cloudflare-client',
    resourceUrl: 'https://api.cloudflare.com/client/v4/', issuerUrl: 'https://dash.cloudflare.com',
    credentials: {
      access_token: 'old-access-token', refresh_token: 'old-refresh-token',
      token_type: 'Bearer', expires_at: now + 3600, scopes: ['offline_access'],
    },
    scopes: ['offline_access'], expiresAt: now + 3600,
    metadata: { oauth_client_id: 'old-cloudflare-client' },
  });

  const existing = await getPluginOAuthGrantByProviderAccount(env, accountId, 'cloudflare', providerAccountId, { pluginKey: 'cloudflare' });
  assert.ok(existing, 'the previous Cloudflare grant must be found before client ownership is checked');
  assert.equal(existing.client_id, 'old-cloudflare-client');

  const store = createCloudflarePluginOAuthStore(env);
  await assert.rejects(async () => store.saveGrant({
    ownerId: accountId,
    accountId: providerAccountId,
    accountIdVerified: true,
    accountDisplay: 'Test account',
    accessToken: 'new-access-token',
    refreshToken: 'new-refresh-token',
    scopes: ['offline_access'],
    clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
  }), error => error?.message === 'cloudflare_oauth_client_changed');

  const grant = sqlite.prepare('SELECT client_id,metadata_json FROM agentsam_plugin_oauth_grants WHERE id=?')
    .get(oldGrant.id);
  assert.equal(grant.client_id, 'old-cloudflare-client');
  assert.equal(JSON.parse(grant.metadata_json).oauth_client_id, 'old-cloudflare-client');
});

test('Cloudflare upgrades one existing grant and reconciles the selected permission pack', async t => {
  const fixture = createPluginOAuthTestFixture({ providers: [{
    id: 'plg_cloudflare', pluginKey: 'cloudflare', provider: 'cloudflare',
    connectUrl: '/api/oauth/cloudflare/start', defaults: ['offline_access'],
    available: ['offline_access'], required: [],
  }] });
  t.after(() => fixture.sqlite.close());
  const { env, sqlite } = fixture;
  const accountId = 'au_test';
  const providerAccountId = '0123456789abcdef0123456789abcdef';
  const developerScopes = ['offline_access', 'workers-scripts.read'];
  const mediaScopes = ['email-routing-rule.read', 'email-sending.write'];
  sqlite.prepare(`INSERT INTO agentsam_plugins
      (id,plugin_key,provider_key,plugin_kind,auth_type,config_json,display_name)
    VALUES ('plg_media','cloudflare-media-messaging','cloudflare','oauth','oauth',?,'Cloudflare Media & Messaging')`)
    .run(JSON.stringify({
      oauth_permissions: {
        baseline_scopes: ['offline_access'],
        packs: [{ id: 'cloudflare-media-messaging', scopes: mediaScopes }],
      },
    }));
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare', providerKey: 'cloudflare',
    instanceKey: `cloudflare:${providerAccountId}`, providerAccountId,
  });
  const oldGrant = await savePluginOAuthGrant(env, {
    accountId, pluginId: plugin.id, installationId: installation.id,
    providerKey: 'cloudflare', providerAccountId, clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    credentials: { access_token: 'previous-access', refresh_token: 'previous-refresh' }, scopes: developerScopes,
  });
  // Production contains older grants with one space-delimited array entry.
  sqlite.prepare('UPDATE agentsam_plugin_oauth_grants SET scopes_json=? WHERE id=?')
    .run(JSON.stringify([developerScopes.join(' ')]), oldGrant.id);
  let projectionAvailable = false;
  const store = createCloudflarePluginOAuthStore(env, {
    installPlugin: async () => {
      if (!projectionAvailable) throw new Error('temporary installation failure');
      return { plugin_id: 'plg_runtime', plugin_key: 'cloudflare-api-runtime' };
    },
  });
  const input = {
    ownerId: accountId, accountId: providerAccountId, accountIdVerified: true,
    accessToken: 'replacement-access', refreshToken: 'replacement-refresh',
    requestedPacks: ['cloudflare-media-messaging'], scopes: [...developerScopes, ...mediaScopes].join(' '),
  };
  await assert.rejects(store.saveGrant({ ...input, scopes: mediaScopes }), /cloudflare_existing_permissions_not_preserved/);
  const outcome = await store.saveGrant(input);
  assert.deepEqual(outcome, { ok: false, error: 'cloudflare_installation_sync_failed' });
  const upgraded = await getPluginOAuthGrantByProviderAccount(env, accountId, 'cloudflare', providerAccountId);
  assert.equal(upgraded.id, oldGrant.id);
  assert.deepEqual(JSON.parse(upgraded.scopes_json), [...developerScopes, ...mediaScopes]);
  assert.deepEqual(JSON.parse(upgraded.metadata_json).last_requested_permission_packs, input.requestedPacks);
  projectionAvailable = true;
  const retried = await store.saveGrant({ ...input, refreshToken: null });
  assert.equal(retried.status, 'connected');
  const child = sqlite.prepare('SELECT secret_ref,setup_status,enabled FROM agentsam_plugin_installations WHERE plugin_id=?').get('plg_media');
  assert.equal(child.secret_ref, upgraded.secret_ref);
  assert.equal(child.setup_status, 'connected');
  assert.equal(child.enabled, 1);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM agentsam_plugin_oauth_grants').get().n, 1);
});

async function expiredCloudflareGrant(t) {
  const fixture = createPluginOAuthTestFixture({ providers: [
    { id: 'plg_cloudflare', pluginKey: 'cloudflare', provider: 'cloudflare', connectUrl: '/api/oauth/cloudflare/start',
      defaults: ['offline_access'], available: ['offline_access'], required: [] },
  ] });
  t.after(() => fixture.sqlite.close());
  const { sqlite, env } = fixture;
  const providerAccountId = '0123456789abcdef0123456789abcdef';
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId: 'au_test', pluginKey: 'cloudflare', providerKey: 'cloudflare', instanceKey: providerAccountId, providerAccountId,
  });
  const past = Math.floor(Date.now() / 1000) - 60;
  const grant = await savePluginOAuthGrant(env, {
    accountId: 'au_test', pluginId: plugin.id, installationId: installation.id, grantKind: 'provider',
    providerKey: 'cloudflare', providerAccountId, clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    resourceUrl: 'https://api.cloudflare.com/client/v4/', issuerUrl: 'https://dash.cloudflare.com',
    credentials: { access_token: 'stale', refresh_token: 'keep-me', expires_at: past, scopes: ['offline_access'] },
    scopes: ['offline_access'], expiresAt: past, metadata: { oauth_client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID },
  });
  const row = () => sqlite.prepare('SELECT g.last_refresh_error_code AS code, g.scopes_json, i.health_status FROM agentsam_plugin_oauth_grants g JOIN agentsam_plugin_installations i ON i.id=g.installation_id WHERE g.id=?').get(grant.id);
  return { env, row };
}

test('a Cloudflare refresh revokes a connection only on an OAuth grant error', async t => {
  for (const [reply, health] of [
    [() => new Response('blocked', { status: 403 }), 'degraded'],
    [() => { throw new Error('network down'); }, 'degraded'],
    [() => Response.json({ error: 'invalid_grant' }, { status: 400 }), 'auth_error'],
  ]) {
    const { env, row } = await expiredCloudflareGrant(t);
    await createCloudflarePluginOAuthStore(env)
      .resolveAccessToken('au_test', { fetchImpl: async () => reply() }).catch(() => null);
    assert.equal(row().health_status, health);
  }
});

test('a Cloudflare refresh never widens the stored grant', async t => {
  const { env, row } = await expiredCloudflareGrant(t);
  await createCloudflarePluginOAuthStore(env).resolveAccessToken('au_test', {
    fetchImpl: async () => Response.json({ access_token: 'fresh', expires_in: 3600, scope: 'offline_access zone.write' }),
  });
  assert.deepEqual(JSON.parse(row().scopes_json), ['offline_access']);
});
