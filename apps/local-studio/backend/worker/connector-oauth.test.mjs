import assert from 'node:assert/strict';
import test from 'node:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  beginConnectorOAuth,
  completeConnectorOAuth,
  connectorForCallback,
  connectorProvider,
  connectorStatus,
  disconnectConnector,
  handleConnectorWorkRequest,
  isConnectorWorkRequest,
  isConnectorOAuthCallbackRequest,
  isLocalStudioProviderGrant,
  listGitHubConnectionRepositories,
  resolveGithubConnectorAccess,
  registeredOAuthEntryUrl,
  resolveRegisteredOAuthPlugin,
} from './connector-oauth.js';
import {
  ensurePluginOAuthInstallation,
  getPluginOAuthCredentials,
  savePluginOAuthGrant,
} from './plugin-oauth-store.js';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';

const ORIGIN = 'https://agentsam.inneranimalmedia.com';
const post = (path, body = {}) => new Request(ORIGIN + path, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
});

async function withFetch(fetcher, callback) {
  const previous = globalThis.fetch;
  globalThis.fetch = fetcher;
  try { return await callback(); }
  finally { globalThis.fetch = previous; }
}

function providerFetch(provider, token = 'provider-access-token') {
  return async (input, init = {}) => {
    const url = String(input);
    if (url.includes('/token') || url.includes('/access_token')) {
      return Response.json({
        access_token: token,
        ...(provider === 'github' ? {} : { refresh_token: 'provider-refresh-token', expires_in: 3600 }),
        ...(provider === 'github' ? {} : { scope: 'openid email profile https://www.googleapis.com/auth/drive.file' }),
      });
    }
    if (url.includes('api.github.com/user')) return Response.json({ login: 'SamPrimeaux', name: 'Sam' });
    if (url.includes('openidconnect.googleapis.com')) return Response.json({ email: 'info@inneranimals.com' });
    throw new Error('unexpected_provider_request:' + url);
  };
}

async function connect(fixture, provider) {
  const start = await beginConnectorOAuth(
    post('/api/work/connect/' + provider + '/start', { return_to: '/admin/settings/customize?view=plugins' }),
    fixture.env,
    'au_test',
    provider,
  );
  assert.equal(start.status, 200);
  const authorize = new URL((await start.json()).authorize_url);
  const state = authorize.searchParams.get('state');
  const callbackPath = provider === 'github' ? '/api/oauth/github/callback' : '/api/oauth/google/callback';
  const callback = new Request(ORIGIN + callbackPath + '?code=sample-code&state=' + encodeURIComponent(state));
  const response = await withFetch(providerFetch(provider), () => completeConnectorOAuth(callback, fixture.env));
  return { authorize, callback, response, state };
}

test('connector route and callback dispatch stay provider-specific', () => {
  assert.equal(isConnectorWorkRequest('/api/work/connect/github/start'), true);
  assert.equal(isConnectorWorkRequest('/api/work/connect/google_calendar/disconnect'), true);
  assert.equal(isConnectorWorkRequest('/api/work/connect/google_cloud/start'), true);
  assert.equal(isConnectorWorkRequest('/api/work/connect/google_gmail/start'), false);
  assert.equal(isConnectorWorkRequest('/api/work/connect/github/start/extra'), false);
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/google/callback?state=gdrive_abc')).provider, 'google_drive');
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/google/callback?state=gcal_abc')).provider, 'google_calendar');
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/google/callback?state=gcp_abc')).provider, 'google_cloud');
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/github/callback?state=ghub_abc')).provider, 'github');
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/github/callback?state=identity_state')), null);
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/github/callback?error=access_denied')), null);
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/auth/github/oauth/callback?state=github_login_abc')), null);
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/auth/github/oauth/callback?state=ghub_abc')), null);
  assert.equal(connectorForCallback(new Request(ORIGIN + '/api/oauth/google/callback?state=gmail_abc')), null);
});

test('unbound GitHub installation and auto-authorize callbacks return to the existing plugin without redeeming code or granting access', async () => {
  for (const suffix of ['?installation_id=123&setup_action=install', '?code=untrusted-unbound-code']) {
    const request = new Request(ORIGIN + '/api/oauth/github/callback' + suffix);
    assert.equal(isConnectorOAuthCallbackRequest(request), true);
    const response = await completeConnectorOAuth(request, {});
    assert.equal(response.status, 302);
    const target = new URL(response.headers.get('location'));
    assert.equal(target.pathname, '/admin/settings/customize');
    assert.equal(target.searchParams.get('plugin'), 'github');
    assert.equal(target.searchParams.get('github_app_status'), 'installation_return');
    assert.equal(target.searchParams.has('code'), false);
    assert.equal(target.searchParams.has('installation_id'), false);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
  assert.equal(isConnectorOAuthCallbackRequest(new Request(ORIGIN + '/api/auth/github/oauth/callback?code=foo')), false);
  assert.equal(isConnectorOAuthCallbackRequest(new Request(ORIGIN + '/api/oauth/github/callback?state=identity_state&code=foo')), false);
});

test('GitHub App install starts with one-time account-bound state and restarts ordinary PKCE rather than trusting install return parameters', async () => {
  const fixture = createPluginOAuthTestFixture();
  const pair = generateKeyPairSync('rsa', {modulusLength:2048});
  Object.assign(fixture.env, {
    GITHUB_APP_ID:'123456', GITHUB_APP_PRIVATE_KEY:pair.privateKey.export({type:'pkcs8',format:'pem'}),
  });
  try {
    const start = await withFetch(async url => {
      assert.equal(String(url), 'https://api.github.com/app');
      return Response.json({id:123456,slug:'configured-app'});
    }, () => beginConnectorOAuth(post('/api/work/connect/github/start', {
      github_app_install:true, connection_id:'github:SamPrimeaux',
    }), fixture.env, 'au_test', 'github'));
    assert.equal(start.status, 200);
    const install = new URL((await start.json()).authorize_url);
    assert.equal(install.pathname, '/apps/configured-app/installations/new');
    assert.match(install.searchParams.get('state'), /^ghub_install_/);
    // A spoofed installation ID/code cannot induce calls to GitHub's token or
    // installation API. Only a new, ordinary user authorization is returned.
    const callback = new Request(ORIGIN + '/api/oauth/github/callback?code=untrusted-code&installation_id=999&state=' + install.searchParams.get('state'));
    const returned = await withFetch(async () => { throw new Error('unexpected_provider_call'); }, () => completeConnectorOAuth(callback, fixture.env));
    assert.equal(returned.status, 302);
    const authorize = new URL(returned.headers.get('location'));
    assert.equal(authorize.pathname, '/login/oauth/authorize');
    assert.equal(authorize.searchParams.get('client_id'), fixture.env.GITHUB_CLIENT_ID);
    assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
    assert.match(authorize.searchParams.get('state'), /^ghub_/);
    assert.doesNotMatch(authorize.searchParams.get('state'), /^ghub_install_/);
    assert.equal(authorize.searchParams.has('installation_id'), false);
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants').get().n, 0);
    assert.equal((await completeConnectorOAuth(callback, fixture.env)).status, 400);
    // Fresh, independent OAuth state is still usable by the established flow.
    const next = new Request(ORIGIN + '/api/oauth/github/callback?code=real-code&state=' + authorize.searchParams.get('state'));
    const done = await withFetch(providerFetch('github'), () => completeConnectorOAuth(next, fixture.env));
    assert.equal(done.status, 302);
    assert.equal(new URL(done.headers.get('location')).searchParams.get('plugin'), 'github');
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants').get().n, 1);
  } finally { fixture.sqlite.close(); }
});

test('Google OAuth start and callback persist one encrypted provider grant in the plugin registry', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { authorize, callback, response, state } = await connect(fixture, 'google_drive');
    assert.equal(authorize.host, 'accounts.google.com');
    assert.equal(authorize.searchParams.get('access_type'), 'offline');
    assert.equal(authorize.searchParams.get('prompt'), 'consent');
    assert.ok(authorize.searchParams.get('scope').includes('drive.file'));
    assert.equal(connectorForCallback(callback).provider, 'google_drive');
    assert.equal(response.status, 302);
    const redirect = new URL(response.headers.get('location'));
    assert.equal(redirect.searchParams.get('provider'), 'google_drive');
    assert.equal(redirect.searchParams.get('result'), 'connected');

    const stateRow = fixture.sqlite.prepare(
      'SELECT flow_kind,provider_key,client_id,consumed_at,state_format FROM agentsam_plugin_oauth_states WHERE state_hash=?',
    ).get((await import('node:crypto')).createHash('sha256').update(state).digest('hex'));
    assert.equal(stateRow.flow_kind, 'provider');
    assert.equal(stateRow.provider_key, 'google_drive');
    assert.equal(stateRow.client_id, fixture.env.GOOGLE_CLIENT_ID);
    assert.ok(stateRow.consumed_at);
    assert.equal(stateRow.state_format, 'oauth-envelope-v1');

    const grant = fixture.sqlite.prepare(
      `SELECT g.*,p.plugin_key,i.setup_status,i.secret_ref
       FROM agentsam_plugin_oauth_grants g
       JOIN agentsam_plugins p ON p.id=g.plugin_id
       JOIN agentsam_plugin_installations i ON i.id=g.installation_id
       WHERE g.account_id='au_test' AND g.provider_key='google_drive'`,
    ).get();
    assert.ok(grant);
    assert.equal(grant.plugin_key, 'google-drive');
    assert.equal(grant.client_id, fixture.env.GOOGLE_CLIENT_ID);
    assert.equal(grant.credential_format, 'oauth-envelope-v1');
    assert.equal(grant.setup_status, 'connected');
    assert.match(grant.secret_ref, /^plugin-oauth-grant:/);
    assert.doesNotMatch(grant.credentials_ciphertext, /provider-access-token|provider-refresh-token/);
    const credentials = await getPluginOAuthCredentials(fixture.env, grant);
    assert.equal(credentials.access_token, 'provider-access-token');
    assert.equal(credentials.refresh_token, 'provider-refresh-token');

    const status = await withFetch(providerFetch('google_drive'), () => connectorStatus(fixture.env, 'au_test', 'google_drive'));
    assert.equal(status.length, 1);
    assert.equal(status[0].status, 'connected');
    const rejected=await withFetch(async()=>new Response(null,{status:401}),()=>connectorStatus(fixture.env,'au_test','google_drive'));
    assert.equal(rejected[0].status,'verification_required');
    const wrong=await withFetch(async()=>Response.json({email:'other@example.test'}),()=>connectorStatus(fixture.env,'au_test','google_drive'));
    assert.equal(wrong[0].status,'verification_required');
    assert.equal(status[0].accountIdentifier, 'info@inneranimals.com');
    assert.equal(fixture.log.some(entry => /user_oauth_tokens|oauth_state_nonces/.test(entry.sql)), false);

    const replay = await completeConnectorOAuth(callback, fixture.env);
    assert.equal(replay.status, 400, 'the consumed PKCE state cannot be replayed');
  } finally {
    fixture.sqlite.close();
  }
});

test('GitHub App OAuth uses its own client even with standalone identity configured, and persists an account-owned grant', async () => {
  const fixture = createPluginOAuthTestFixture();
  Object.assign(fixture.env, {
    GITHUB_OAUTH_CLIENT_ID: 'standalone-identity-client',
    GITHUB_OAUTH_CLIENT_SECRET: 'standalone-identity-secret',
    GITHUB_OAUTH_REDIRECT_URI: ORIGIN + '/api/auth/github/oauth/callback',
  });
  try {
    const { authorize, response } = await connect(fixture, 'github');
    assert.equal(authorize.host, 'github.com');
    assert.equal(authorize.searchParams.get('client_id'), fixture.env.GITHUB_CLIENT_ID);
    assert.equal(authorize.searchParams.has('scope'), false);
    assert.equal(response.status, 302);
    const resultUrl = new URL(response.headers.get('location'));
    assert.equal(resultUrl.searchParams.get('result'), 'verification_required');
    assert.equal(resultUrl.searchParams.get('github_app_status'), 'verification_failed');
    const grants = await withFetch(providerFetch('github'), () => connectorStatus(fixture.env, 'au_test', 'github'));
    assert.equal(grants.length, 1);
    assert.equal(grants[0].accountIdentifier, 'SamPrimeaux');
    assert.equal(grants[0].status, 'verification_required');

    let authorization = '';
    const read = async (url, init) => {
      assert.equal(new URL(url).hostname, 'api.github.com');
      authorization = init.headers.authorization;
      return Response.json([{
        id: 17,
        full_name: 'SamPrimeaux/agentsam-sdk',
        private: true,
        default_branch: 'main',
        permissions: { pull: true, push: true, admin: false },
      }]);
    };
    const result = await listGitHubConnectionRepositories(
      new Request(ORIGIN + '/api/work/github/repos?connection_id=github%3ASamPrimeaux'),
      fixture.env,
      'au_test',
      read,
    );
    assert.equal(result.status, 200);
    const payload = await result.json();
    assert.equal(payload.repositories[0].fullName, 'SamPrimeaux/agentsam-sdk');
    assert.equal(authorization, 'Bearer provider-access-token');
    assert.doesNotMatch(JSON.stringify(payload), /provider-access-token|provider-refresh-token/);
  } finally {
    fixture.sqlite.close();
  }
});

test('a provider grant owned by another OAuth client is not overwritten during reconnect', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const definition = await fixture.DB.prepare(
      "SELECT id FROM agentsam_plugins WHERE plugin_key='google-drive'",
    ).first();
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test',
      pluginKey: 'google-drive',
      providerKey: 'google_drive',
      instanceKey: 'info@inneranimals.com',
      providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test',
      pluginId: plugin.id,
      installationId: installation.id,
      providerKey: 'google_drive',
      providerAccountId: 'info@inneranimals.com',
      clientId: 'previous-google-client',
      resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'old-access', refresh_token: 'old-refresh', expires_at: 2000000000, scopes: ['drive.file'] },
      scopes: ['drive.file'],
      expiresAt: 2000000000,
      metadata: { oauth_client_id: 'previous-google-client' },
    });
    const start = await beginConnectorOAuth(
      post('/api/work/connect/google_drive/start', { connection_id: 'google_drive:info@inneranimals.com' }),
      fixture.env,
      'au_test',
      'google_drive',
    );
    const authorize = new URL((await start.json()).authorize_url);
    const callback = new Request(ORIGIN + '/api/oauth/google/callback?code=sample-code&state=' + authorize.searchParams.get('state'));
    const response = await withFetch(providerFetch('google_drive', 'new-access-token'), () => completeConnectorOAuth(callback, fixture.env));
    assert.equal(response.status, 409);
    const unchanged = fixture.sqlite.prepare(
      'SELECT client_id,credential_format FROM agentsam_plugin_oauth_grants WHERE installation_id=?',
    ).get(installation.id);
    assert.equal(unchanged.client_id, 'previous-google-client');
    assert.equal(unchanged.credential_format, 'oauth-envelope-v1');
    assert.equal(definition.id, plugin.id);
  } finally {
    fixture.sqlite.close();
  }
});

test('disconnect revokes the selected plugin grant and resets only that installation', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    await connect(fixture, 'github');
    const before = await withFetch(providerFetch('github'), () => connectorStatus(fixture.env, 'au_test', 'github'));
    assert.equal(before.length, 1);
    const result = await disconnectConnector(fixture.env, 'au_test', 'github:SamPrimeaux');
    assert.equal(result.ok, true);
    const after = await withFetch(providerFetch('github'), () => connectorStatus(fixture.env, 'au_test', 'github'));
    assert.equal(after.length, 0);
    const installation = fixture.sqlite.prepare(
      'SELECT setup_status,secret_ref FROM agentsam_plugin_installations WHERE account_id=? AND instance_key=?',
    ).get('au_test', 'samprimeaux');
    assert.equal(installation.setup_status, 'unconfigured');
    assert.equal(installation.secret_ref, null);
    await assert.rejects(() => disconnectConnector(fixture.env, 'au_test', 'google_gmail:someone@example.com'), /connection_required/);
  } finally {
    fixture.sqlite.close();
  }
});

test('registered OAuth plugin entrypoints are constrained to the same Local Studio origin', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const plugin = await resolveRegisteredOAuthPlugin(fixture.env, 'plg_1111111111111111');
    assert.equal(plugin.provider, 'google_drive');
    assert.equal(
      registeredOAuthEntryUrl(plugin, ORIGIN, '/admin/settings/customize'),
      ORIGIN + '/api/oauth/google/start?return_to=%2Fadmin%2Fsettings%2Fcustomize',
    );
    assert.equal(
      registeredOAuthEntryUrl({ connectUrl: 'https://evil.example/steal' }, ORIGIN, '/admin'),
      null,
    );
    assert.equal(
      registeredOAuthEntryUrl({ connectUrl: '/api/integrations/google_drive/connect' }, ORIGIN, '/admin'),
      null,
    );
    assert.equal(await resolveRegisteredOAuthPlugin(fixture.env, 'plg_unknown000000000'), null);
  } finally {
    fixture.sqlite.close();
  }
});

test('Google Drive explicit reauthorization adopts a marked legacy grant and preserves its requested scopes', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test', pluginKey: 'google-drive', providerKey: 'google_drive',
      instanceKey: 'info@inneranimals.com', providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test', pluginId: plugin.id, installationId: installation.id,
      providerKey: 'google_drive', providerAccountId: 'info@inneranimals.com',
      clientId: 'legacy-inneranimalmedia', resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'legacy-access', refresh_token: 'legacy-refresh', expires_at: 2000000000, scopes: ['openid','email','https://www.googleapis.com/auth/drive'] },
      scopes: ['openid','email','https://www.googleapis.com/auth/drive'], expiresAt: 2000000000,
      metadata: { legacy_oauth_client_id: 'legacy-inneranimalmedia', oauth_owner: 'inneranimalmedia' },
    });
    fixture.sqlite.prepare('UPDATE agentsam_plugin_oauth_grants SET client_id=NULL WHERE installation_id=?').run(installation.id);

    const start = await beginConnectorOAuth(
      post('/api/work/connect/google_drive/start', { connection_id: 'google_drive:info@inneranimals.com' }),
      fixture.env, 'au_test', 'google_drive',
    );
    const authorize = new URL((await start.json()).authorize_url);
    const requestedScopes = authorize.searchParams.get('scope').split(' ');
    assert.ok(requestedScopes.includes('https://www.googleapis.com/auth/drive'));
    assert.ok(requestedScopes.includes('https://www.googleapis.com/auth/drive.file'));
    const state = authorize.searchParams.get('state');
    const callback = new Request(ORIGIN + '/api/oauth/google/callback?code=sample-code&state=' + encodeURIComponent(state));
    const response = await withFetch(providerFetch('google_drive'), () => completeConnectorOAuth(callback, fixture.env));
    assert.equal(response.status, 302);

    const updated = fixture.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(installation.id);
    assert.equal(updated.client_id, fixture.env.GOOGLE_CLIENT_ID);
    const metadata = JSON.parse(updated.metadata_json);
    assert.equal(metadata.oauth_client_id, fixture.env.GOOGLE_CLIENT_ID);
    assert.equal(metadata.legacy_oauth_client_id, undefined);
    const credentials = await getPluginOAuthCredentials(fixture.env, updated);
    assert.equal(credentials.refresh_token, 'provider-refresh-token');
  } finally {
    fixture.sqlite.close();
  }
});

test('Google Drive legacy credentials are not replaced without a fresh refresh token', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test', pluginKey: 'google-drive', providerKey: 'google_drive',
      instanceKey: 'info@inneranimals.com', providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test', pluginId: plugin.id, installationId: installation.id,
      providerKey: 'google_drive', providerAccountId: 'info@inneranimals.com',
      clientId: 'legacy-inneranimalmedia', resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'legacy-access', refresh_token: 'legacy-refresh', expires_at: 2000000000, scopes: ['drive.file'] },
      scopes: ['drive.file'], expiresAt: 2000000000,
      metadata: { legacy_oauth_client_id: 'legacy-inneranimalmedia', oauth_owner: 'inneranimalmedia' },
    });
    fixture.sqlite.prepare('UPDATE agentsam_plugin_oauth_grants SET client_id=NULL WHERE installation_id=?').run(installation.id);

    const start = await beginConnectorOAuth(
      post('/api/work/connect/google_drive/start', { connection_id: 'google_drive:info@inneranimals.com' }),
      fixture.env, 'au_test', 'google_drive',
    );
    const authorize = new URL((await start.json()).authorize_url);
    const callback = new Request(ORIGIN + '/api/oauth/google/callback?code=sample-code&state=' + encodeURIComponent(authorize.searchParams.get('state')));
    const noRefreshToken = async (input) => {
      if (String(input).includes('/token')) return Response.json({ access_token: 'new-access', expires_in: 3600, scope: 'openid email profile drive.file' });
      if (String(input).includes('openidconnect.googleapis.com')) return Response.json({ email: 'info@inneranimals.com' });
      throw new Error('unexpected_provider_request:' + String(input));
    };
    const response = await withFetch(noRefreshToken, () => completeConnectorOAuth(callback, fixture.env));
    assert.equal(response.status, 409);

    const unchanged = fixture.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(installation.id);
    assert.equal(unchanged.client_id, null);
    const credentials = await getPluginOAuthCredentials(fixture.env, unchanged);
    assert.equal(credentials.access_token, 'legacy-access');
    assert.equal(credentials.refresh_token, 'legacy-refresh');
  } finally {
    fixture.sqlite.close();
  }
});

test('Google Drive reconnect retains the previously granted full-drive scope', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test',
      pluginKey: 'google-drive',
      providerKey: 'google_drive',
      instanceKey: 'info@inneranimals.com',
      providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test',
      pluginId: plugin.id,
      installationId: installation.id,
      providerKey: 'google_drive',
      providerAccountId: 'info@inneranimals.com',
      clientId: fixture.env.GOOGLE_CLIENT_ID,
      resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'old-access', refresh_token: 'old-refresh', expires_at: 2000000000, scopes: ['openid','email','https://www.googleapis.com/auth/drive'] },
      scopes: ['openid','email','https://www.googleapis.com/auth/drive'],
      expiresAt: 2000000000,
      metadata: { oauth_client_id: fixture.env.GOOGLE_CLIENT_ID },
    });
    const response = await beginConnectorOAuth(
      post('/api/work/connect/google_drive/start', { connection_id: 'google_drive:info@inneranimals.com' }),
      fixture.env,
      'au_test',
      'google_drive',
    );
    const authorize = new URL((await response.json()).authorize_url);
    const scopes = authorize.searchParams.get('scope').split(' ');
    assert.ok(scopes.includes('https://www.googleapis.com/auth/drive'));
    assert.ok(scopes.includes('https://www.googleapis.com/auth/drive.file'));
  } finally {
    fixture.sqlite.close();
  }
});

test('a selected connection cannot borrow another provider account or permission catalog', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const response = await beginConnectorOAuth(
      post('/api/work/connect/google_drive/start', { connection_id: 'github:SamPrimeaux' }),
      fixture.env,
      'au_test',
      'google_drive',
    );
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error, 'oauth_account_provider_mismatch');
  } finally {
    fixture.sqlite.close();
  }
});

test('provider grant identity requires the exact registered plugin and OAuth client', () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const def = connectorProvider('google_drive');
    assert.equal(isLocalStudioProviderGrant({
      grant_kind: 'provider',
      plugin_key: 'google-drive',
      provider_key: 'google_drive',
      client_id: fixture.env.GOOGLE_CLIENT_ID,
    }, fixture.env, def), true);
    assert.equal(isLocalStudioProviderGrant({
      grant_kind: 'provider',
      plugin_key: 'google-drive',
      provider_key: 'google_drive',
      client_id: 'another-client',
    }, fixture.env, def), false);
  } finally {
    fixture.sqlite.close();
  }
});

test('GitHub App settings may use a saved GitHub identity grant while provider tools stay disabled', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test',
      pluginKey: 'github',
      providerKey: 'github',
      instanceKey: 'samprimeaux',
      providerAccountId: 'SamPrimeaux',
    });
    const expiresAt = Math.floor(Date.now() / 1000) + 3600;
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test',
      pluginId: plugin.id,
      installationId: installation.id,
      grantKind: 'provider',
      providerKey: 'github',
      providerAccountId: 'SamPrimeaux',
      clientId: fixture.env.GITHUB_CLIENT_ID,
      resourceUrl: 'https://api.github.com/',
      issuerUrl: 'https://github.com',
      credentials: { access_token: 'github-user-access-token', expires_at: expiresAt },
      scopes: ['offline_access'],
      expiresAt,
      metadata: { github_account_id: 248626207, oauth_client_id: fixture.env.GITHUB_CLIENT_ID },
    });
    fixture.sqlite.prepare(
      "UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id=?",
    ).run(installation.id);

    const denied = await resolveGithubConnectorAccess(fixture.env, 'au_test', 'SamPrimeaux');
    assert.equal(denied.ok, false);
    assert.equal(denied.code, 'github_oauth_connection_disabled');

    const allowed = await resolveGithubConnectorAccess(fixture.env, 'au_test', 'SamPrimeaux', {
      allowDisabled: true,
    });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.accessToken, 'github-user-access-token');
    assert.equal(allowed.installationId, installation.id);
    const state = fixture.sqlite.prepare(
      'SELECT enabled,setup_status FROM agentsam_plugin_installations WHERE id=?',
    ).get(installation.id);
    assert.equal(state.enabled, 0);
    assert.equal(state.setup_status, 'disabled');
  } finally {
    fixture.sqlite.close();
  }
});

test('status uses the same refresh lease as Drive reads after token expiry', async () => {
  const fixture=createPluginOAuthTestFixture();
  try {
    await connect(fixture,'google_drive');
    const row=fixture.sqlite.prepare("SELECT id FROM agentsam_plugin_oauth_grants WHERE provider_key='google_drive'").get();
    // Force expiry in the persisted encrypted credential via the real store.
    const {updatePluginOAuthGrantCredentials}=await import('./plugin-oauth-store.js');
    const grant=fixture.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants WHERE id=?').get(row.id);
    const creds=await getPluginOAuthCredentials(fixture.env,grant);
    await updatePluginOAuthGrantCredentials(fixture.env,grant,{...creds,expires_at:1},{expiresAt:1,scopes:['openid','email','https://www.googleapis.com/auth/drive.readonly']});
    const calls=[];
    const state=await withFetch(async (input,init={})=>{
      calls.push(String(input));
      if(String(input).includes('/token'))return Response.json({access_token:'refreshed-drive-token',expires_in:3600});
      assert.equal(new Headers(init.headers).get('authorization'),'Bearer refreshed-drive-token');
      return Response.json({email:'info@inneranimals.com'});
    },()=>connectorStatus(fixture.env,'au_test','google_drive',{strict:true}));
    assert.equal(state[0].status,'connected');
    assert.equal(calls.filter(url=>url.includes('/token')).length,1);
  } finally { fixture.sqlite.close(); }
});

test('status route distinguishes database outage from an empty authorization list', async () => {
  const response=await handleConnectorWorkRequest(new Request(ORIGIN+'/api/work/connect/google_drive/status'),{DB:{prepare(){throw Error('storage unavailable')}}},'au_test');
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{ok:false,error:'oauth_connection_status_unavailable',provider:'google_drive'});
});
