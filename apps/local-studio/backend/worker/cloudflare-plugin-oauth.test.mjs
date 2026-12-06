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
