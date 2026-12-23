import test from 'node:test';
import assert from 'node:assert/strict';
import { materializeCloudflarePlugin } from './plugin-registry.js';

/**
 * Load budget, 10k concurrent users: a registry read with unchanged
 * Cloudflare grant/pack state performs ZERO D1 writes and a bounded
 * number of reads, however many times (or however concurrently) it is
 * asked. Before this budget every read re-ran installPlugin plus a
 * per-pack select/select/upsert fanout into D1's single writer.
 */
const WRITE_SQL = /^\s*(INSERT|UPDATE|DELETE|REPLACE)\b/i;
const writesIn = log => log.filter(entry => WRITE_SQL.test(entry.sql)).length;

async function fixtureWithGrant(t, accountId) {
  const { createPluginOAuthTestFixture } = await import('./plugin-oauth-test-fixture.mjs');
  const { ensurePluginOAuthInstallation, savePluginOAuthGrant } = await import('./plugin-oauth-store.js');
  const fixture = createPluginOAuthTestFixture({ providers: [{
    id: 'plg_cloudflare_parent', pluginKey: 'cloudflare', provider: 'cloudflare',
    connectUrl: '/api/oauth/cloudflare/start', defaults: ['offline_access'],
    available: ['offline_access', 'workers-scripts.read'], required: [],
  }] });
  t.after(() => fixture.sqlite.close());
  const { sqlite, env } = fixture;
  const cloudflareAccountId = '0123456789abcdef0123456789abcdef';
  const now = Math.floor(Date.now() / 1000);
  for (const pluginKey of [
    'cloudflare-developer-platform', 'cloudflare-app-security', 'cloudflare-analytics',
    'cloudflare-network', 'cloudflare-storage', 'cloudflare-ai',
    'cloudflare-observability', 'cloudflare-zero-trust',
  ]) {
    sqlite.prepare(`INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind,auth_type,config_json,display_name)
      VALUES(?,?,'cloudflare','oauth','oauth',?,?)`).run(
      `plg_${pluginKey}`, pluginKey,
      JSON.stringify({ oauth_permissions: { baseline_scopes: ['offline_access'],
        packs: [{ id: pluginKey, scopes: ['workers-scripts.read'], capabilities: ['cloudflare.workers'] }] } }),
      pluginKey,
    );
  }
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId, pluginKey: 'cloudflare', providerKey: 'cloudflare',
    instanceKey: cloudflareAccountId, providerAccountId: cloudflareAccountId,
  });
  await savePluginOAuthGrant(env, {
    accountId, pluginId: plugin.id, installationId: installation.id,
    grantKind: 'provider', providerKey: 'cloudflare', providerAccountId: cloudflareAccountId,
    clientId: env.CLOUDFLARE_OAUTH_CLIENT_ID,
    resourceUrl: 'https://api.cloudflare.com/client/v4/', issuerUrl: 'https://dash.cloudflare.com',
    credentials: {
      access_token: 'load-budget-access-token', refresh_token: 'load-budget-refresh-token',
      token_type: 'Bearer', expires_at: now + 3600,
      scopes: ['offline_access', 'workers-scripts.read'],
    },
    scopes: ['offline_access', 'workers-scripts.read'], expiresAt: now + 3600,
    metadata: { oauth_client_id: env.CLOUDFLARE_OAUTH_CLIENT_ID },
  });
  return fixture;
}

test('registry materialization: unchanged state reads write nothing, at any concurrency', async t => {
  const accountId = 'au_load_budget';
  const { env, log } = await fixtureWithGrant(t, accountId);
  let installs = 0;
  const options = {
    installPlugin: async () => { installs += 1; return { plugin_id: 'plg_runtime', plugin_key: 'cloudflare-api-runtime' }; },
  };

  const first = await materializeCloudflarePlugin(env, accountId, options);
  assert.equal(first.materialized, true);
  assert.equal(first.domainPlugins.length, 8);
  const firstWrites = writesIn(log);
  assert.ok(firstWrites > 0, 'first materialization reconciles pack installations');
  assert.equal(installs, 1);

  // 10k concurrent registry reads for the same account, unchanged state.
  log.length = 0;
  const results = await Promise.all(Array.from({ length: 10_000 }, () =>
    materializeCloudflarePlugin(env, accountId, options)));
  assert.ok(results.every(result => result.materialized === false));
  assert.equal(installs, 1, 'installPlugin must not re-run on unchanged reads');
  assert.equal(writesIn(log), 0, 'unchanged registry reads perform zero D1 writes');
  assert.ok(log.length <= 4,
    `singleflight + fingerprint check is a bounded read fanout, saw ${log.length} statements for 10k reads`);
});

test('explicit authorization and grant changes bypass the materialization cache', async t => {
  const accountId = 'au_load_budget_bypass';
  const { env, log, sqlite } = await fixtureWithGrant(t, accountId);
  let installs = 0;
  const options = {
    installPlugin: async () => { installs += 1; return { plugin_id: 'plg_runtime', plugin_key: 'cloudflare-api-runtime' }; },
  };
  await materializeCloudflarePlugin(env, accountId, options);
  assert.equal(installs, 1);

  // Authorizing must re-run: it clears user_disabled switch-offs.
  const authorized = await materializeCloudflarePlugin(env, accountId,
    { ...options, explicitAuthorization: true });
  assert.equal(installs, 2);
  assert.equal(authorized.domainPlugins.length, 8);

  // A grant scope change is a fingerprint change: next read reconciles.
  sqlite.prepare(`UPDATE agentsam_plugin_oauth_grants SET scopes_json=? WHERE account_id=?`)
    .run(JSON.stringify(['offline_access']), accountId);
  log.length = 0;
  const afterScopeChange = await materializeCloudflarePlugin(env, accountId, options);
  assert.equal(afterScopeChange.materialized, true);
  assert.ok(writesIn(log) > 0);
  assert.equal(installs, 3);
});
