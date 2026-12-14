import assert from 'node:assert/strict';
import test from 'node:test';
import { completePluginOAuth, pluginOAuthReturnUrl, resolveLocalRcTokenEndpoint } from './plugin-oauth.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { savePluginOAuthState } from './plugin-oauth-store.js';

const origin = 'https://studio.example.test';
const callback = origin + '/api/plugins/oauth/callback';
const pending = { redirect_uri: callback, resource_url: origin + '/mcp' };
const statePayload = { oauthIssuer: origin, identityMode: 'oauth_state_bound', standard: true, tokenEndpointAuthMethod: 'none' };

test('the built-in RC code can only be redeemed at Studio’s own RC token route', () => {
  assert.equal(resolveLocalRcTokenEndpoint(pending, statePayload), origin + '/oauth/mcp/token');
  assert.throws(() => resolveLocalRcTokenEndpoint(pending, { ...statePayload, oauthIssuer: 'https://other.example.test' }), /issuer_mismatch/);
  assert.throws(() => resolveLocalRcTokenEndpoint({ ...pending, resource_url: origin + '/mcp/other' }, statePayload), /issuer_mismatch/);
  assert.throws(() => resolveLocalRcTokenEndpoint(pending, { ...statePayload, tokenEndpointAuthMethod: 'client_secret_post' }), /issuer_mismatch/);
});

test('a fresh RC callback reaches the canonical token POST before discovery and rejects callback replay', async () => {
  const { sqlite, env } = createPluginOAuthTestFixture();
  try {
    const state = 's'.repeat(43), verifier = 'v'.repeat(43);
    const stateHash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))).toString('base64url');
    sqlite.prepare("INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind,auth_type) VALUES ('plg_rc','agentsam-rc','agentsam','mcp','oauth')").run();
    sqlite.prepare("INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key,enabled,setup_status) VALUES ('pinst_rc','au_test','plg_rc','catalog-v1',1,'configured')").run();
    await savePluginOAuthState(env, {
      stateHash, accountId: 'au_test', pluginId: 'plg_rc', installationId: 'pinst_rc', providerKey: 'agentsam', clientId: 'agentsam_dcr_test',
      verifier, payload: statePayload, scopes: ['terminal.read'], resourceUrl: pending.resource_url,
      redirectUri: callback, flowKind: 'remote_plugin',
    });
    const fetches = [];
    const fetcher = async (url, options) => {
      fetches.push(url);
      assert.equal(url, origin + '/oauth/mcp/token');
      assert.equal(options.method, 'POST');
      const params = new URLSearchParams(options.body);
      assert.equal(params.get('code_verifier'), verifier);
      assert.equal(params.get('redirect_uri'), callback);
      assert.equal(params.get('resource'), pending.resource_url);
      return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
    };
    const request = () => new Request(callback + '?state=' + state + '&code=test-fixture-code');
    await assert.rejects(completePluginOAuth(env, request(), fetcher), error => error.rcStage === 'exchange');
    const health = sqlite.prepare('SELECT plugin_key,account_id,check_kind,check_source,status,error_code,details_json FROM agentsam_plugin_health_checks').get();
    assert.equal(health.plugin_key, 'agentsam-rc');
    assert.equal(health.account_id, 'au_test');
    assert.equal(health.check_kind, 'oauth_callback');
    assert.equal(health.check_source, 'manual');
    assert.equal(health.status, 'unreachable');
    assert.equal(health.error_code, 'plugin_oauth_upstream_503');
    assert.deepEqual(JSON.parse(health.details_json), { stage: 'exchange', source_client: 'web' });
    await assert.rejects(completePluginOAuth(env, request(), fetcher), /state_invalid/);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_health_checks').get().n, 1, 'callback replay is not recorded as a second exchange attempt');
    assert.equal(fetches.length, 1);
  } finally { sqlite.close(); }
});

test('a successful connect returns to canonical settings and reopens the requested plugin', () => {
  const location = new URL(pluginOAuthReturnUrl(callback + '?code=fixture&state=fixture', 'agentsam-rc'));
  assert.equal(location.pathname, '/admin/settings/customize');
  assert.deepEqual(Object.fromEntries(location.searchParams), {
    view: 'plugins', plugin: 'agentsam-rc', connected: 'agentsam-rc',
  });
});
