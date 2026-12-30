import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';
import { createIdentityService } from '../src/server/identity-service.js';
import { discoverSsoIssuer, ssoCredentials, verifySsoIdToken, ssoFetchJson, ssoAuthorizationUrl, exchangeSsoCode } from '../src/oauth/sso.js';

const origin = 'https://studio.example.test';
const issuer = 'https://idp.example.test';
const definition = { clientId: 'client-1', clientSecret: 'fixture',
  issuer, jwksUri: issuer + '/jwks', domain: 'acme.test', tokenAuthMethod: 'client_secret_post',
  authUrl: issuer + '/authorize', tokenUrl: issuer + '/token', userInfoUrl: issuer + '/userinfo', scopes: [] };
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test-key', alg: 'RS256', use: 'sig' };
const b64 = value => Buffer.from(JSON.stringify(value)).toString('base64url');
function idToken(nonce, overrides = {}, headerOverrides = {}) {
  const now = Math.floor(Date.now()/1000);
  const input = b64({ alg: 'RS256', kid: jwk.kid, ...headerOverrides }) + '.' + b64({
    iss: issuer, aud: definition.clientId, sub: '42', nonce, exp: now + 300, iat: now, ...overrides });
  return input + '.' + sign('RSA-SHA256', Buffer.from(input), keys.privateKey).toString('base64url');
}
const dns = url => Response.json({ Status: 0, Answer: new URL(url).searchParams.get('type') === 'A'
  ? [{ type: 1, data: '93.184.216.34' }] : [] });
function harness(profile, options = {}) {
  const states = new Map(), provisioned = [];
  let nonce;
  const config = {
    adapter: {
      logAuthEvent: async () => {}, saveOAuthState: async row => { states.set(row.state, row); },
      consumeOAuthState: async state => {
        const row = states.get(state); states.delete(state);
        return row && { ...row, code_verifier: row.codeVerifier, redirect_to: row.redirectTo, client_type: row.clientType };
      },
    },
    identity: {
      app: { id: 'app' }, routeRegistry: { resolve: () => '/auth/login' }, resolvePostLoginPath: () => '/',
      provisionOAuthUser: async user => { provisioned.push(user); return { sessionId: 's1', session: { id: 's1' } }; },
      buildLoginSuccessResponse: () => new Response(null, { status: 302, headers: { Location: '/' } }),
    },
    sso: { list: async () => [{ id: 'acme', label: 'Acme' }], load: async id => id === 'acme' ? definition : null },
  };
  const call = (path, headers) => handleIdentityWorkerRequest(new Request(origin + path, { headers }), {}, config);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://cloudflare-dns.com/')) return dns(url);
    if (String(url).endsWith('/token')) {
      assert.equal(init.method, 'POST');
      assert.ok(init.body.get('code_verifier'));
      return Response.json({ access_token: 'at', ...(options.noIdToken ? {} : { id_token: idToken(nonce, options.claims) }) });
    }
    if (String(url).endsWith('/jwks')) return Response.json({ keys: [jwk] });
    return Response.json(profile);
  };
  return { call, provisioned, setNonce: value => { nonce = value; }, restore: () => { globalThis.fetch = realFetch; } };
}
const validProfile = { sub: '42', email: 'a@acme.test', email_verified: true };
async function signIn(profile = validProfile, options = {}) {
  const h = harness(profile, options);
  try {
    const start = await h.call('/api/oauth/sso/acme/start');
    const authorize = new URL(start.headers.get('location'));
    h.setNonce(authorize.searchParams.get('nonce'));
    const state = authorize.searchParams.get('state');
    const cookie = options.noCookie ? '' : '__Host-agentsam-sso=' + state;
    assert.match(start.headers.get('set-cookie'), /__Host-agentsam-sso=/);
    const callback = await h.call('/api/oauth/sso/acme/callback?code=c&state=' + state, { cookie });
    const replay = await h.call('/api/oauth/sso/acme/callback?code=c&state=' + state, { cookie });
    return { authorize, callback, replay, provisioned: h.provisioned };
  } finally { h.restore(); }
}
test('SSO uses PKCE, nonce, browser binding and a verified subject', async () => {
  const { authorize, provisioned, replay } = await signIn();
  assert.equal(authorize.origin, issuer);
  assert.equal(authorize.searchParams.get('redirect_uri'), origin + '/api/oauth/sso/acme/callback');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(authorize.searchParams.get('nonce'));
  assert.equal(authorize.searchParams.get('scope'), 'openid email profile');
  assert.deepEqual([provisioned[0].provider, provisioned[0].providerSubject], ['sso:acme', '42']);
  assert.match(replay.headers.get('location'), /oauth_state_invalid/);
});
for (const [label, profile, options] of [
  ['unverified email', { ...validProfile, email_verified: false }, {}],
  ['string verified flag', { ...validProfile, email_verified: 'true' }, {}],
  ['wrong domain', { ...validProfile, email: 'owner@another.test' }, {}],
  ['wrong subject', { ...validProfile, sub: '99' }, {}],
  ['missing token', validProfile, { noIdToken: true }],
  ['wrong audience', validProfile, { claims: { aud: 'other' } }],
  ['wrong issuer', validProfile, { claims: { iss: 'https://other.test' } }],
  ['wrong nonce', validProfile, { claims: { nonce: 'wrong' } }],
  ['expired token', validProfile, { claims: { exp: 1 } }],
  ['no browser transaction', validProfile, { noCookie: true }],
]) test('rejects ' + label + ' before account provisioning', async () => {
  const result = await signIn(profile, options);
  assert.equal(result.provisioned.length, 0);
  assert.match(result.callback.headers.get('location'), /error=/);
});
test('rejects unsigned, invalid-signature and multi-audience tokens', async () => {
  const creds = ssoCredentials(definition, { id: 'acme', origin });
  const fetchImpl = async url => String(url).includes('cloudflare-dns.com') ? dns(url) : Response.json({ keys: [jwk] });
  await assert.rejects(() => verifySsoIdToken(creds, idToken('nonce', {}, { alg: 'none' }), 'nonce', fetchImpl));
  const token = idToken('nonce');
  const pieces = token.split('.');
  pieces[2] = Buffer.alloc(256).toString('base64url');
  await assert.rejects(() => verifySsoIdToken(creds, pieces.join('.'), 'nonce', fetchImpl));
  await assert.rejects(() => verifySsoIdToken(creds, idToken('nonce', { aud: ['client-1','other'] }), 'nonce', fetchImpl));
});
test('rejects private DNS answers before provider network traffic', async () => {
  let requests = 0;
  await assert.rejects(() => ssoFetchJson(issuer + '/token', { method: 'POST' }, async url => {
    requests++; assert.match(String(url), /cloudflare-dns/);
    return Response.json({ Status: 0, Answer: [{ type: 1, data: '127.0.0.1' }] });
  }), /sso_endpoint_not_public/);
  assert.equal(requests, 2);
});
test('unknown provider remains unavailable; only host-approved providers are listed', async () => {
  const h = harness({});
  try {
    assert.match((await h.call('/api/oauth/sso/nope/start')).headers.get('location'), /oauth_not_configured/);
    assert.deepEqual((await (await h.call('/api/oauth/sso/providers')).json()).providers, [{ id: 'acme', label: 'Acme' }]);
  } finally { h.restore(); }
});
test('SSO does not claim an existing account by matching email', async () => {
  const identity = createIdentityService({ adapter: {
    findUserByProvider: async () => null,
    findUserByEmail: async () => ({ id: 'owner', email: 'a@acme.test', status: 'active' }),
    createUser: async () => assert.fail('existing account must not be recreated'),
    upsertProviderIdentity: async () => assert.fail('existing account must not be linked'),
    createSession: async () => assert.fail('existing account must not issue a session'),
  }, app: { id: 'app' }, routeRegistry: { resolve: () => '/', assertAuthCapable: () => {}, resolveReturnTo: () => null } });
  await assert.rejects(() => identity.provisionOAuthUser({ provider: 'sso:acme', providerSubject: '42', email: 'a@acme.test' }),
    { code: 'sso_explicit_link_required' });
});

test('trusted public PKCE client retains resource parameter and sends no secret', async () => {
  const creds = ssoCredentials({ ...definition, clientSecret: null, tokenAuthMethod: 'none',
    authUrl: definition.authUrl + '?resource=https%3A%2F%2Fapi.example.test' }, { id: 'acme', origin });
  assert.equal(new URL(ssoAuthorizationUrl(creds, { state: 's', nonce: 'n', codeChallenge: 'c' })).searchParams.get('resource'), 'https://api.example.test');
  await exchangeSsoCode(creds, { code: 'c', codeVerifier: 'v' }, async (url, init) => {
    if (String(url).includes('cloudflare-dns.com')) return dns(url);
    assert.equal(init.body.has('client_secret'), false);
    assert.equal(init.body.get('client_id'), 'client-1');
    return Response.json({});
  });
});

test('Better Auth discovery validation rejects missing or mismatched issuer metadata without weakening public endpoint policy', async () => {
  const valid = { issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
    userinfo_endpoint: issuer + '/userinfo', jwks_uri: issuer + '/jwks',
    id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['client_secret_basic', 'none'] };
  const fetchDoc = doc => async url => String(url).startsWith('https://cloudflare-dns.com/') ? dns(url) : Response.json(doc);
  assert.equal((await discoverSsoIssuer(issuer, fetchDoc(valid))).issuer, issuer);
  for (const invalid of [
    { ...valid, issuer: 'https://another.example.test' },
    { ...valid, jwks_uri: undefined },
    { ...valid, token_endpoint: 'https://127.0.0.1/token' },
    { ...valid, code_challenge_methods_supported: ['plain'] },
  ]) await assert.rejects(() => discoverSsoIssuer(issuer, fetchDoc(invalid)), /sso_discovery_unsupported/);
});
