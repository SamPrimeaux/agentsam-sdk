import assert from 'node:assert/strict';
import test from 'node:test';
import { completePluginOAuth, pluginOAuthReturnUrl } from './plugin-oauth.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { savePluginOAuthState } from './plugin-oauth-store.js';

const origin = 'https://studio.example.test';
const callback = origin + '/api/plugins/oauth/callback';
const resource = origin + '/mcp';
const resourceMetadataUrl = origin + '/.well-known/oauth-protected-resource';
const authorizationServerMetadataUrl = origin + '/.well-known/oauth-authorization-server';
const statePayload = {
  oauthIssuer: origin,
  identityMode: 'oauth_state_bound',
  standard: true,
  tokenEndpointAuthMethod: 'none',
  resourceMetadataUrl,
  authorizationServerMetadataUrl,
};

test('the RC callback uses standard protected-resource and authorization-server discovery before token exchange', async () => {
  const { sqlite, env } = createPluginOAuthTestFixture();
  try {
    const state = 's'.repeat(43), verifier = 'v'.repeat(43);
    const stateHash = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(state))).toString('base64url');
    sqlite.prepare("INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind,auth_type) VALUES ('plg_rc','agentsam-rc','agentsam','mcp','oauth')").run();
    sqlite.prepare("INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,instance_key,enabled,setup_status) VALUES ('pinst_rc','au_test','plg_rc','catalog-v1',1,'configured')").run();
    await savePluginOAuthState(env, {
      stateHash, accountId: 'au_test', pluginId: 'plg_rc', installationId: 'pinst_rc', providerKey: 'agentsam', clientId: 'agentsam_dcr_test',
      verifier, payload: statePayload, scopes: ['terminal.read'], resourceUrl: resource,
      redirectUri: callback, flowKind: 'remote_plugin',
    });
    const fetches = [];
    const fetcher = async (url, options = {}) => {
      fetches.push({ url: String(url), method: options.method || 'GET' });
      if (url === resourceMetadataUrl) {
        return Response.json({
          resource,
          authorization_servers: [origin],
          scopes_supported: ['terminal.read'],
          default_scopes: ['terminal.read'],
        });
      }
      if (url === authorizationServerMetadataUrl) {
        return Response.json({
          issuer: origin,
          authorization_endpoint: origin + '/oauth/mcp/authorize',
          token_endpoint: origin + '/oauth/mcp/token',
          registration_endpoint: origin + '/oauth/mcp/register',
          code_challenge_methods_supported: ['S256'],
          grant_types_supported: ['authorization_code'],
          token_endpoint_auth_methods_supported: ['none'],
        });
      }
      if (url === origin + '/oauth/mcp/token') {
        assert.equal(options.method, 'POST');
        const params = new URLSearchParams(options.body);
        assert.equal(params.get('code_verifier'), verifier);
        assert.equal(params.get('redirect_uri'), callback);
        assert.equal(params.get('resource'), resource);
        return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
      }
      assert.fail(`Unexpected OAuth discovery or token URL: ${url}`);
    };
    const request = () => new Request(callback + '?state=' + state + '&code=test-fixture-code');
    await assert.rejects(completePluginOAuth(env, request(), fetcher), error => error.code === 'plugin_oauth_upstream_503');
    assert.deepEqual(fetches, [
      { url: resourceMetadataUrl, method: 'GET' },
      { url: authorizationServerMetadataUrl, method: 'GET' },
      { url: origin + '/oauth/mcp/token', method: 'POST' },
    ]);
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
    assert.equal(fetches.length, 3);
  } finally { sqlite.close(); }
});

test('a successful connect returns to canonical settings and reopens the requested plugin', () => {
  const location = new URL(pluginOAuthReturnUrl(callback + '?code=fixture&state=fixture', 'agentsam-rc'));
  assert.equal(location.pathname, '/admin/settings/customize');
  assert.deepEqual(Object.fromEntries(location.searchParams), {
    view: 'plugins', plugin: 'agentsam-rc', connected: 'agentsam-rc',
  });
});


test('a desktop MCP callback returns through the native settings bridge without OAuth secrets', () => {
  const location = new URL(pluginOAuthReturnUrl(callback + '?code=secret&state=opaque', 'agentsam-rc', 'desktop'));
  assert.equal(location.protocol, 'agentsamstudio:');
  assert.equal(location.hostname, 'connection');
  assert.equal(location.pathname, '/callback');
  assert.equal(location.searchParams.get('provider'), 'mcp');
  assert.equal(location.searchParams.get('result'), 'connected');
  const target = new URL(location.searchParams.get('to'), origin);
  assert.equal(target.pathname, '/admin/settings/customize');
  assert.deepEqual(Object.fromEntries(target.searchParams), { view: 'plugins', plugin: 'agentsam-rc', connected: 'agentsam-rc' });
  assert.ok(!location.href.includes('secret') && !location.href.includes('opaque'));
  assert.throws(() => pluginOAuthReturnUrl(callback, '../evil', 'desktop'), /plugin_oauth_return_plugin_invalid/);
});
