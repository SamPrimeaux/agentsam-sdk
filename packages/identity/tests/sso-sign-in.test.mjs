import test from 'node:test';
import assert from 'node:assert/strict';
import { ssoCredentials, ssoAuthorizationUrl, exchangeSsoCode } from '../src/oauth/sso.js';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';

const origin = 'https://studio.example.test';
const definition = {
  clientId: 'client-1', clientSecret: 'fixture',
  authUrl: 'https://idp.example.test/authorize', tokenUrl: 'https://idp.example.test/token',
  userInfoUrl: 'https://idp.example.test/userinfo', scopes: ['groups'],
};

function harness(profile) {
  const states = new Map();
  const provisioned = [];
  const options = {
    adapter: {
      logAuthEvent: async () => {},
      saveOAuthState: async (row) => { states.set(row.state, row); },
      consumeOAuthState: async (state) => {
        const row = states.get(state); states.delete(state);
        return row && { ...row, code_verifier: row.codeVerifier, redirect_to: row.redirectTo, client_type: row.clientType };
      },
    },
    identity: {
      app: { id: 'app' },
      routeRegistry: { resolve: () => '/auth/login' },
      resolvePostLoginPath: () => '/',
      provisionOAuthUser: async (user) => { provisioned.push(user); return { sessionId: 's1', session: { id: 's1' } }; },
      buildLoginSuccessResponse: () => new Response(null, { status: 302, headers: { Location: '/' } }),
    },
    sso: { list: async () => [{ id: 'acme', label: 'Acme' }], load: async (id) => (id === 'acme' ? definition : null) },
  };
  const call = (path) => handleIdentityWorkerRequest(new Request(origin + path), {}, options);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => Response.json(String(url).endsWith('/token') ? { access_token: 'at' } : profile);
  return { call, provisioned, restore: () => { globalThis.fetch = realFetch; } };
}

async function signIn(profile) {
  const h = harness(profile);
  try {
    const start = await h.call('/api/oauth/sso/acme/start');
    const authorize = new URL(start.headers.get('location'));
    const callback = await h.call(`/api/oauth/sso/acme/callback?code=c&state=${authorize.searchParams.get('state')}`);
    return { authorize, callback, provisioned: h.provisioned };
  } finally { h.restore(); }
}

test('a configured provider signs in with PKCE under its own provider key', async () => {
  const { authorize, provisioned } = await signIn({ sub: '42', email: 'a@acme.test', email_verified: true });
  assert.equal(authorize.origin, 'https://idp.example.test');
  assert.equal(authorize.searchParams.get('redirect_uri'), `${origin}/api/oauth/sso/acme/callback`);
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.get('scope'), 'openid email profile groups');
  assert.deepEqual([provisioned[0].provider, provisioned[0].providerSubject], ['sso:acme', '42']);
});

test('an unverified email never reaches account linking', async () => {
  const { callback, provisioned } = await signIn({ sub: '42', email: 'a@acme.test' });
  assert.equal(provisioned.length, 0);
  assert.match(callback.headers.get('location'), /error=provider_profile_incomplete/);
});

test('unknown providers are refused and enabled ones are listed', async () => {
  const h = harness({});
  try {
    assert.match((await h.call('/api/oauth/sso/nope/start')).headers.get('location'), /oauth_not_configured/);
    assert.deepEqual((await (await h.call('/api/oauth/sso/providers')).json()).providers, [{ id: 'acme', label: 'Acme' }]);
  } finally { h.restore(); }
});

test('a public client keeps its resource parameter and sends no secret', async () => {
  const creds = ssoCredentials({ ...definition, clientSecret: null, authUrl: definition.authUrl + '?resource=https%3A%2F%2Fapi.example.test' }, { id: 'acme', origin });
  assert.equal(new URL(ssoAuthorizationUrl(creds, { state: 's', codeChallenge: 'c' })).searchParams.get('resource'), 'https://api.example.test');
  let body;
  await exchangeSsoCode(creds, { code: 'c', codeVerifier: 'v' }, async (_url, init) => { body = init.body; return Response.json({}); });
  assert.equal(body.has('client_secret'), false);
});
