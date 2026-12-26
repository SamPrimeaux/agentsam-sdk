import assert from 'node:assert/strict';
import test from 'node:test';
import {
  beginGmailOAuth,
  completeGmailOAuth,
  gmailConnectionStatus,
  isLocalStudioGmailGrant,
  listGmailConnections,
  selectReadableGmailConnection,
} from './gmail-service.js';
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

// Console events emitted while a callback runs. A successful connect may only report that the best-effort
// Gmail MCP tool sync was skipped (this fixture has no tool registry); any other event fails the test.
let capturedEvents = [];

async function withFetch(fetcher, callback) {
  const previous = globalThis.fetch;
  const previousWarn = console.warn;
  capturedEvents = [];
  globalThis.fetch = fetcher;
  console.warn = (...args) => { capturedEvents.push(args); };
  try { return await callback(); }
  finally {
    globalThis.fetch = previous;
    console.warn = previousWarn;
    for (const event of capturedEvents) assert.equal(event[0], 'google_gmail_mcp_sync_skipped', 'unexpected console event: ' + event[0]);
  }
}

async function start(fixture) {
  const response = await beginGmailOAuth(post('/api/oauth/google/start', { return_to: '/admin/mail' }), fixture.env, 'au_test');
  assert.equal(response.status, 200);
  const authorize = new URL((await response.json()).authorize_url);
  return { authorize, state: authorize.searchParams.get('state') };
}

function callback(state) {
  return new Request(ORIGIN + '/api/oauth/google/callback?code=gmail-code&state=' + encodeURIComponent(state));
}

function gmailFetch(scopes, options = {}) {
  return async input => {
    if (String(input).includes('/token')) {
      return Response.json({
        access_token: options.accessToken || 'gmail-access-token',
        ...(options.refreshToken === false ? {} : { refresh_token: options.refreshToken || 'gmail-refresh-token' }),
        expires_in: 3600,
        scope: scopes,
      });
    }
    if (String(input).includes('userinfo')) {
      return Response.json({ email: 'info@inneranimals.com', name: 'InnerAnimalMedia' });
    }
    throw new Error('unexpected_google_request:' + String(input));
  };
}

test('Gmail connect uses the AgentSam plugin state store and requests offline consent', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { authorize, state } = await start(fixture);
    assert.equal(authorize.host, 'accounts.google.com');
    assert.equal(authorize.searchParams.get('access_type'), 'offline');
    assert.equal(authorize.searchParams.get('prompt'), 'consent');
    assert.ok(authorize.searchParams.get('scope').includes('gmail.modify'));
    assert.ok(state.startsWith('gmail_'));
    const stateHash = (await import('node:crypto')).createHash('sha256').update(state).digest('hex');
    const row = fixture.sqlite.prepare(
      'SELECT flow_kind,provider_key,client_id,state_format FROM agentsam_plugin_oauth_states WHERE state_hash=?',
    ).get(stateHash);
    assert.equal(row.flow_kind, 'provider');
    assert.equal(row.provider_key, 'google_gmail');
    assert.equal(row.client_id, fixture.env.GOOGLE_CLIENT_ID);
    assert.equal(row.state_format, 'oauth-envelope-v1');
  } finally {
    fixture.sqlite.close();
  }
});

test('Gmail callback stores encrypted credentials in the google-gmail plugin grant', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { authorize, state } = await start(fixture);
    const response = await withFetch(gmailFetch(authorize.searchParams.get('scope')), () => completeGmailOAuth(callback(state), fixture.env));
    assert.deepEqual(capturedEvents.map((event) => event[0]), ['google_gmail_mcp_sync_skipped']);
    assert.equal(response.status, 302);
    assert.match(response.headers.get('location'), /gmail=connected/);

    const grant = fixture.sqlite.prepare(
      `SELECT g.*,p.plugin_key,i.setup_status,i.secret_ref
       FROM agentsam_plugin_oauth_grants g
       JOIN agentsam_plugins p ON p.id=g.plugin_id
       JOIN agentsam_plugin_installations i ON i.id=g.installation_id
       WHERE g.account_id='au_test' AND g.provider_key='google_gmail'`,
    ).get();
    assert.ok(grant);
    assert.equal(grant.plugin_key, 'google-gmail');
    assert.equal(grant.client_id, fixture.env.GOOGLE_CLIENT_ID);
    assert.equal(grant.credential_format, 'oauth-envelope-v1');
    assert.equal(grant.setup_status, 'connected');
    assert.match(grant.secret_ref, /^plugin-oauth-grant:/);
    assert.doesNotMatch(grant.credentials_ciphertext, /gmail-access-token|gmail-refresh-token/);
    const credentials = await getPluginOAuthCredentials(fixture.env, grant);
    assert.equal(credentials.access_token, 'gmail-access-token');
    assert.equal(credentials.refresh_token, 'gmail-refresh-token');

    const status = await gmailConnectionStatus(fixture.env, 'au_test', 'info@inneranimals.com');
    assert.equal(status.status, 'connected');
    assert.equal(status.accountIdentifier, 'info@inneranimals.com');
    const listed = await listGmailConnections(fixture.env, 'au_test');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].status, 'connected');
    assert.equal(fixture.log.some(entry => /user_oauth_tokens|oauth_state_nonces/.test(entry.sql)), false);
  } finally {
    fixture.sqlite.close();
  }
});

test('Gmail does not create a plugin grant when Google omits the refresh token', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { authorize, state } = await start(fixture);
    const response = await withFetch(gmailFetch(authorize.searchParams.get('scope'), { refreshToken: false }), () => completeGmailOAuth(callback(state), fixture.env));
    assert.equal(response.status, 409);
    assert.equal(fixture.sqlite.prepare('SELECT COUNT(*) AS count FROM agentsam_plugin_oauth_grants').get().count, 0);
  } finally {
    fixture.sqlite.close();
  }
});

test('Gmail will not overwrite an existing provider grant owned by another OAuth client', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test',
      pluginKey: 'google-gmail',
      providerKey: 'google_gmail',
      instanceKey: 'info@inneranimals.com',
      providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test',
      pluginId: plugin.id,
      installationId: installation.id,
      providerKey: 'google_gmail',
      providerAccountId: 'info@inneranimals.com',
      clientId: 'previous-google-client',
      resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'old-gmail-access', refresh_token: 'old-gmail-refresh', expires_at: 2000000000, scopes: ['gmail.readonly'] },
      scopes: ['gmail.readonly'],
      expiresAt: 2000000000,
      metadata: { oauth_client_id: 'previous-google-client' },
    });
    const { authorize, state } = await start(fixture);
    const response = await withFetch(gmailFetch(authorize.searchParams.get('scope')), () => completeGmailOAuth(callback(state), fixture.env));
    assert.equal(response.status, 409);
    const unchanged = fixture.sqlite.prepare(
      'SELECT client_id FROM agentsam_plugin_oauth_grants WHERE installation_id=?',
    ).get(installation.id);
    assert.equal(unchanged.client_id, 'previous-google-client');
  } finally {
    fixture.sqlite.close();
  }
});

test('legacy Gmail grant is adopted only after explicit OAuth reauthorization with a fresh refresh token', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test',
      pluginKey: 'google-gmail',
      providerKey: 'google_gmail',
      instanceKey: 'info@inneranimals.com',
      providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test',
      pluginId: plugin.id,
      installationId: installation.id,
      providerKey: 'google_gmail',
      providerAccountId: 'info@inneranimals.com',
      clientId: 'legacy-inneranimalmedia',
      resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'legacy-access', refresh_token: 'legacy-refresh', expires_at: 2000000000, scopes: ['gmail.readonly'] },
      scopes: ['gmail.readonly'],
      expiresAt: 2000000000,
      metadata: { legacy_oauth_client_id: 'legacy-inneranimalmedia', oauth_owner: 'inneranimalmedia' },
    });
    fixture.sqlite.prepare(`UPDATE agentsam_plugin_oauth_grants SET client_id=NULL WHERE installation_id=?`).run(installation.id);

    const { authorize, state } = await start(fixture);
    const response = await withFetch(gmailFetch(authorize.searchParams.get('scope')), () => completeGmailOAuth(callback(state), fixture.env));
    assert.equal(response.status, 302);

    const updated = fixture.sqlite.prepare(
      'SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?',
    ).get(installation.id);
    assert.equal(updated.client_id, fixture.env.GOOGLE_CLIENT_ID);
    const metadata = JSON.parse(updated.metadata_json);
    assert.equal(metadata.oauth_client_id, fixture.env.GOOGLE_CLIENT_ID);
    assert.equal(metadata.legacy_oauth_client_id, undefined);
    const credentials = await getPluginOAuthCredentials(fixture.env, updated);
    assert.equal(credentials.access_token, 'gmail-access-token');
    assert.equal(credentials.refresh_token, 'gmail-refresh-token');
  } finally {
    fixture.sqlite.close();
  }
});

test('legacy Gmail credentials are preserved when reauthorization does not return a new-client refresh token', async () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    const { plugin, installation } = await ensurePluginOAuthInstallation(fixture.env, {
      accountId: 'au_test',
      pluginKey: 'google-gmail',
      providerKey: 'google_gmail',
      instanceKey: 'info@inneranimals.com',
      providerAccountId: 'info@inneranimals.com',
    });
    await savePluginOAuthGrant(fixture.env, {
      accountId: 'au_test', pluginId: plugin.id, installationId: installation.id,
      providerKey: 'google_gmail', providerAccountId: 'info@inneranimals.com',
      clientId: 'legacy-inneranimalmedia', resourceUrl: 'https://www.googleapis.com/',
      issuerUrl: 'https://accounts.google.com',
      credentials: { access_token: 'legacy-access', refresh_token: 'legacy-refresh', expires_at: 2000000000, scopes: ['gmail.readonly'] },
      scopes: ['gmail.readonly'], expiresAt: 2000000000,
      metadata: { legacy_oauth_client_id: 'legacy-inneranimalmedia', oauth_owner: 'inneranimalmedia' },
    });
    fixture.sqlite.prepare(`UPDATE agentsam_plugin_oauth_grants SET client_id=NULL WHERE installation_id=?`).run(installation.id);

    const { authorize, state } = await start(fixture);
    const response = await withFetch(
      gmailFetch(authorize.searchParams.get('scope'), { refreshToken: false }),
      () => completeGmailOAuth(callback(state), fixture.env),
    );
    assert.equal(response.status, 409);

    const unchanged = fixture.sqlite.prepare(
      'SELECT * FROM agentsam_plugin_oauth_grants WHERE installation_id=?',
    ).get(installation.id);
    assert.equal(unchanged.client_id, null);
    const credentials = await getPluginOAuthCredentials(fixture.env, unchanged);
    assert.equal(credentials.access_token, 'legacy-access');
    assert.equal(credentials.refresh_token, 'legacy-refresh');
    assert.equal(JSON.parse(unchanged.metadata_json).legacy_oauth_client_id, 'legacy-inneranimalmedia');
  } finally {
    fixture.sqlite.close();
  }
});

test('mailbox auto-selection ignores reconnect and insufficient-scope records', () => {
  const connections = [
    { id: 'legacy', status: 'reconnect_required', capabilities: [] },
    { id: 'identity-only', status: 'needs_scope', capabilities: [] },
    { id: 'usable', status: 'connected', capabilities: ['mail.read', 'mail.send'] },
  ];
  assert.equal(selectReadableGmailConnection(connections), 'usable');
  assert.equal(selectReadableGmailConnection(connections, 'legacy'), 'usable');
  assert.equal(selectReadableGmailConnection(connections, 'usable'), 'usable');
  assert.equal(selectReadableGmailConnection([
    ...connections,
    { id: 'second-usable', status: 'connected', capabilities: ['mail.read'] },
  ]), '');
});

test('Gmail grant identity requires the exact google-gmail plugin and configured client', () => {
  const fixture = createPluginOAuthTestFixture();
  try {
    assert.equal(isLocalStudioGmailGrant({
      grant_kind: 'provider',
      plugin_key: 'google-gmail',
      provider_key: 'google_gmail',
      client_id: fixture.env.GOOGLE_CLIENT_ID,
    }, fixture.env), true);
    assert.equal(isLocalStudioGmailGrant({
      grant_kind: 'provider',
      plugin_key: 'google-gmail',
      provider_key: 'google_gmail',
      client_id: 'another-client',
    }, fixture.env), false);
    assert.equal(isLocalStudioGmailGrant({
      grant_kind: 'provider',
      plugin_key: 'google-drive',
      provider_key: 'google_gmail',
      client_id: fixture.env.GOOGLE_CLIENT_ID,
    }, fixture.env), false);
  } finally {
    fixture.sqlite.close();
  }
});
