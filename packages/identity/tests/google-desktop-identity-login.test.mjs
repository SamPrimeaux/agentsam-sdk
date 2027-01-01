import assert from 'node:assert/strict';
import test from 'node:test';
import {
  handleGoogleDesktopExchangeRequest,
  handleGoogleDesktopLoginExchangeRequest,
} from '../src/oauth/goaude.js';

const AGENT_DESKTOP_ID = 'agent-desktop.apps.googleusercontent.com';
const CLI_DESKTOP_ID = 'cli-desktop.apps.googleusercontent.com';

function request(body) {
  return new Request('https://agentsam.test/api/oauth/google/agent-desktop-login-exchange', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

test('Google Cloud desktop exchange accepts only GOOGLE_DESKTOP_CLIENT_ID', async () => {
  for (const clientId of [AGENT_DESKTOP_ID, 'web-client.apps.googleusercontent.com']) {
    const response = await handleGoogleDesktopExchangeRequest(
      new Request('https://agentsam.test/api/oauth/google/desktop-exchange', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'code', code_verifier: 'v'.repeat(64), redirect_uri: 'http://127.0.0.1:43123/callback', client_id: clientId }),
      }),
      {
        GOOGLE_AGENT_DESKTOP_CLIENT_ID: AGENT_DESKTOP_ID,
        GOOGLE_AGENT_DESKTOP_CLIENT_SECRET: 'agent-secret',
        GOOGLE_CLIENT_ID: 'web-client.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'web-secret',
      },
    );
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'google_desktop_client_id_required');
  }
});

test('AgentSam Desktop identity requires its own client, not the web or CLI client', async () => {
  for (const clientId of ['web-client.apps.googleusercontent.com', CLI_DESKTOP_ID]) {
    const response = await handleGoogleDesktopLoginExchangeRequest(
      request({ access_token: 'access', id_token: 'id-token', client_id: clientId }),
      {
        GOOGLE_AGENT_DESKTOP_CLIENT_ID: AGENT_DESKTOP_ID,
        GOOGLE_DESKTOP_CLIENT_ID: CLI_DESKTOP_ID,
        GOOGLE_CLIENT_ID: 'web-client.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'web-secret',
      },
      { identity: {}, adapter: {} },
    );
    assert.equal(response.status, 403);
    assert.equal((await response.json()).error, 'google_agent_desktop_client_id_required');
  }
});

test('AgentSam Desktop identity validates its token audience and provisions a desktop session', async () => {
  const calls = [];
  const identity = {
    async provisionOAuthUser(input) {
      calls.push(input);
      return {
        authUserId: 'au_1',
        sessionId: 'sess_desktop_1',
        session: { expires_at: '2026-10-29T00:00:00.000Z' },
      };
    },
  };
  const adapter = {
    async findUserById() {
      return { id: 'au_1', email: 'sam@example.com', display_name: 'Sam' };
    },
    async logAuthEvent() {},
  };

  const response = await handleGoogleDesktopLoginExchangeRequest(
    request({
      access_token: 'transient-access-token',
      id_token: 'transient-id-token',
      client_id: AGENT_DESKTOP_ID,
    }),
    { GOOGLE_AGENT_DESKTOP_CLIENT_ID: AGENT_DESKTOP_ID },
    {
      identity,
      adapter,
      fetchImpl: async (url) => {
        const parsed = new URL(String(url));
        assert.equal(parsed.hostname, 'oauth2.googleapis.com');
        assert.equal(parsed.searchParams.get('id_token'), 'transient-id-token');
        return Response.json({
          aud: AGENT_DESKTOP_ID,
          iss: 'https://accounts.google.com',
          exp: String(Math.floor(Date.now() / 1000) + 300),
          sub: 'google-user-1',
          email: 'sam@example.com',
          email_verified: 'true',
        });
      },
      fetchProfile: async (accessToken) => {
        assert.equal(accessToken, 'transient-access-token');
        return {
          sub: 'google-user-1',
          email: 'sam@example.com',
          name: 'Sam',
        };
      },
    },
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.session_id, 'sess_desktop_1');
  assert.equal(body.authenticated, true);
  assert.equal(body.exchange_mode, 'desktop_public_pkce_native_exchange');
  assert.equal(body.user.email, 'sam@example.com');
  assert.equal('access_token' in body, false);
  assert.equal('id_token' in body, false);
  assert.equal('refresh_token' in body, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].provider, 'google');
  assert.equal(calls[0].sessionType, 'desktop');
});



test('AgentSam Desktop identity exchanges PKCE code with its own optional provider secret', async () => {
  const identity = {
    async provisionOAuthUser() {
      return {
        authUserId: 'au_code',
        sessionId: 'sess_code',
        session: { expires_at: '2026-10-29T00:00:00.000Z' },
      };
    },
  };
  const adapter = {
    async findUserById() {
      return { id: 'au_code', email: 'code@example.com', display_name: 'Code User' };
    },
    async logAuthEvent() {},
  };

  let tokenExchangeSeen = false;
  let tokenInfoSeen = false;
  const response = await handleGoogleDesktopLoginExchangeRequest(
    request({
      code: 'one-time-code',
      code_verifier: 'v'.repeat(64),
      redirect_uri: 'http://127.0.0.1:43123/callback',
      client_id: AGENT_DESKTOP_ID,
    }),
    {
      GOOGLE_AGENT_DESKTOP_CLIENT_ID: AGENT_DESKTOP_ID,
      GOOGLE_AGENT_DESKTOP_CLIENT_SECRET: 'agent-desktop-provider-secret',
      GOOGLE_DESKTOP_CLIENT_ID: CLI_DESKTOP_ID,
      GOOGLE_DESKTOP_CLIENT_SECRET: 'cli-provider-secret',
    },
    {
      identity,
      adapter,
      fetchImpl: async (url, init = {}) => {
        const parsed = new URL(String(url));
        if (parsed.pathname === '/token') {
          tokenExchangeSeen = true;
          const form = new URLSearchParams(String(init.body || ''));
          assert.equal(form.get('client_id'), AGENT_DESKTOP_ID);
          assert.equal(form.get('client_secret'), 'agent-desktop-provider-secret');
          assert.equal(form.get('code'), 'one-time-code');
          assert.equal(form.get('code_verifier'), 'v'.repeat(64));
          return Response.json({
            access_token: 'server-exchanged-access',
            id_token: 'server-exchanged-id',
          });
        }
        if (parsed.pathname === '/tokeninfo') {
          tokenInfoSeen = true;
          assert.equal(parsed.searchParams.get('id_token'), 'server-exchanged-id');
          return Response.json({
            aud: AGENT_DESKTOP_ID,
            iss: 'https://accounts.google.com',
            exp: String(Math.floor(Date.now() / 1000) + 300),
            sub: 'google-code-user',
            email: 'code@example.com',
            email_verified: 'true',
          });
        }
        throw new Error('unexpected_google_url:' + parsed.toString());
      },
      fetchProfile: async (accessToken) => {
        assert.equal(accessToken, 'server-exchanged-access');
        return {
          sub: 'google-code-user',
          email: 'code@example.com',
          name: 'Code User',
        };
      },
    },
  );

  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.authenticated, true);
  assert.equal(body.session_id, 'sess_code');
  assert.equal(tokenExchangeSeen, true);
  assert.equal(tokenInfoSeen, true);
});


test('AgentSam Desktop identity never falls back to the CLI Google Cloud client', async () => {
  const response = await handleGoogleDesktopLoginExchangeRequest(
    request({ access_token: 'access', id_token: 'id-token', client_id: CLI_DESKTOP_ID }),
    { GOOGLE_DESKTOP_CLIENT_ID: CLI_DESKTOP_ID, GOOGLE_DESKTOP_CLIENT_SECRET: 'cli-secret' },
    { identity: {}, adapter: {} },
  );
  assert.equal(response.status, 403);
  assert.equal((await response.json()).error, 'google_agent_desktop_client_id_required');
});

test('AgentSam Desktop identity rejects a Google token minted for another client', async () => {
  const response = await handleGoogleDesktopLoginExchangeRequest(
    request({
      access_token: 'access',
      id_token: 'id-token',
      client_id: AGENT_DESKTOP_ID,
    }),
    { GOOGLE_AGENT_DESKTOP_CLIENT_ID: AGENT_DESKTOP_ID },
    {
      identity: {},
      adapter: {},
      fetchImpl: async () => Response.json({
        aud: 'another-client.apps.googleusercontent.com',
        iss: 'https://accounts.google.com',
        exp: String(Math.floor(Date.now() / 1000) + 300),
        sub: 'google-user-1',
        email: 'sam@example.com',
        email_verified: 'true',
      }),
    },
  );
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'google_id_token_audience_mismatch');
});

test('desktop exchange accepts the agent client only with purpose agent_cloud', async () => {
  const env = { GOOGLE_AGENT_DESKTOP_CLIENT_ID: AGENT_DESKTOP_ID, GOOGLE_DESKTOP_CLIENT_ID: CLI_DESKTOP_ID };
  const call = (clientId) => handleGoogleDesktopExchangeRequest(
    new Request('https://agentsam.test/api/oauth/google/desktop-exchange', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: 'code', code_verifier: 'v'.repeat(64), redirect_uri: 'http://127.0.0.1:43123/callback', client_id: clientId, purpose: 'agent_cloud' }),
    }),
    env,
    { fetchImpl: async () => new Response(JSON.stringify({ access_token: 'token' })) },
  );
  assert.equal((await call(AGENT_DESKTOP_ID)).status, 200);
  assert.equal((await call(CLI_DESKTOP_ID)).status, 403);
});
