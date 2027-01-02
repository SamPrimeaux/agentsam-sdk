import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { IDENTITY_ROUTE_IDS } from '../src/contracts/route-ids.js';
import { createRouteRegistry, defineRouteProjection } from '../src/contracts/route-projection.js';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';

const origin = 'https://studio.example.test';
const issuer = 'https://auth.openai.com';
const callback = '/api/oauth/openai/callback';
const env = {
  OPENAI_CLIENT_ID: 'oaiapp_Fixture',
  AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: 'oidc-fixture',
  OPENAI_REDIRECT_URI: origin + callback,
};
const app = { id: 'studio' };
const routeRegistry = createRouteRegistry([defineRouteProjection({ appId: app.id, routes: {
  [IDENTITY_ROUTE_IDS.LOGIN]: '/auth/login',
  [IDENTITY_ROUTE_IDS.RECOVERY]: '/auth/reset',
  [IDENTITY_ROUTE_IDS.APP_AUTHENTICATED]: '/agentsam',
  [IDENTITY_ROUTE_IDS.OAUTH_CALLBACK]: '/api/oauth/:provider/callback',
} })]);
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' };
const encoded = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');

function idToken(nonce, overrides, validSignature) {
  const now = Math.floor(Date.now() / 1000);
  const payload = encoded({
    iss: issuer, aud: env.OPENAI_CLIENT_ID, sub: 'fixture-user', nonce, exp: now + 300, iat: now,
    email: 'member@example.test', email_verified: true, name: 'Test Member', ...overrides,
  });
  const data = encoded({ alg: 'RS256', kid: jwk.kid }) + '.' + payload;
  const signature = sign('RSA-SHA256', Buffer.from(data), keys.privateKey);
  if (!validSignature) signature[0] ^= 1;
  return data + '.' + signature.toString('base64url');
}

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, type TEXT DEFAULT 'human', email TEXT UNIQUE, display_name TEXT,
      status TEXT, created_at INTEGER, updated_at INTEGER, user_id TEXT);
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT UNIQUE, display_name TEXT, password_hash TEXT,
      salt TEXT, account_type TEXT, status TEXT, created_at INTEGER, updated_at INTEGER,
      default_account_id TEXT, is_verified INTEGER DEFAULT 0, verified_at INTEGER, name TEXT);
    CREATE TABLE auth_user_emails (id TEXT PRIMARY KEY, email TEXT UNIQUE, auth_user_id TEXT, kind TEXT, is_verified INTEGER, is_login_enabled INTEGER);
    CREATE TABLE account_memberships (account_id TEXT, user_id TEXT, role TEXT, status TEXT,
      created_at INTEGER, updated_at INTEGER, PRIMARY KEY (account_id, user_id));
    CREATE TABLE account_identities (id TEXT PRIMARY KEY, account_id TEXT, provider TEXT,
      provider_subject TEXT, email TEXT, created_at INTEGER, updated_at INTEGER, UNIQUE (provider, provider_subject));
    CREATE TABLE identity_oauth_states (state TEXT PRIMARY KEY, provider TEXT, code_verifier TEXT,
      redirect_to TEXT, app_id TEXT, client_type TEXT, expires_at INTEGER, created_at INTEGER);
    CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id TEXT, account_id TEXT, email TEXT, provider TEXT,
      provider_subject TEXT, display_name TEXT, expires_at INTEGER, created_at INTEGER, last_active_at INTEGER,
      revoked_at INTEGER, type TEXT);
    CREATE TABLE auth_event_log (id TEXT PRIMARY KEY, user_id TEXT, event_type TEXT, status TEXT,
      provider TEXT, metadata_json TEXT, ip_hash TEXT, user_agent_hash TEXT, created_at INTEGER);
  `);
  const d1 = {
    prepare(sql) {
      const bind = (...args) => ({
        first: async () => db.prepare(sql).get(...args),
        all: async () => ({ results: db.prepare(sql).all(...args) }),
        run: async () => db.prepare(sql).run(...args),
      });
      return { ...bind(), bind };
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        for (const statement of statements) await statement.run();
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
  let token;
  const exchangeRequests = [];
  let jwksRequests = 0;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    switch (String(url)) {
      case issuer + '/.well-known/openid-configuration':
        return Response.json({
          issuer, authorization_endpoint: issuer + '/authorize', token_endpoint: issuer + '/token',
          jwks_uri: issuer + '/jwks', id_token_signing_alg_values_supported: ['RS256'],
          authorization_response_iss_parameter_supported: true, code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_basic'],
        });
      case issuer + '/token':
        exchangeRequests.push(init);
        const authorization = new Headers(init.headers).get('authorization');
        const [, password] = Buffer.from(authorization.slice(6), 'base64').toString().split(':');
        if (decodeURIComponent(password) !== env.AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET) {
          return Response.json({ error: 'invalid_client' }, { status: 401 });
        }
        return Response.json({ id_token: token, token_type: 'Bearer', access_token: 'discarded' });
      case issuer + '/jwks':
        jwksRequests += 1;
        return Response.json({ keys: [jwk] });
      default:
        assert.fail('Unexpected network request: ' + url);
    }
  });

  const request = (path, headers, override, method = 'GET') => handleIdentityWorkerRequest(
    new Request(new URL(path, origin), { headers, method }),
    { ...env, DB: d1, ...override },
    { app, routeRegistry, identityProfile: 'iam-compat' },
  );
  const sessions = () => db.prepare('SELECT * FROM auth_sessions').all();
  const pending = () => db.prepare('SELECT * FROM identity_oauth_states').all();
  async function start(overrides = {}, validSignature = true) {
    const response = await request('/api/oauth/openai/start?next=%2Fagentsam%2Fprojects');
    assert.equal(response.status, 302);
    const authorize = new URL(response.headers.get('Location'));
    assert.equal(authorize.href.split('?')[0], issuer + '/authorize');
    const cookieHeader = response.headers.getSetCookie().find((value) => value.startsWith('__Host-agentsam-openai-'));
    assert.match(cookieHeader, /Max-Age=600; Secure; HttpOnly; SameSite=Lax/);
    const cookie = cookieHeader.split(';')[0];
    const params = authorize.searchParams;
    token = idToken(params.get('nonce'), overrides, validSignature);
    const path = callback + '?' + new URLSearchParams({ code: 'code', state: params.get('state'), iss: issuer });
    return { authorize, path, cookie };
  }
  return { db, request, start, sessions, pending, exchangeRequests,
    tokenRequests: () => exchangeRequests.length, jwksRequests: () => jwksRequests };
}

test('website sign-in requests identity only and issues one first-party session', async (t) => {
  const f = fixture(t);
  const { authorize, path, cookie } = await f.start();
  const params = authorize.searchParams;
  assert.equal(params.get('client_id'), env.OPENAI_CLIENT_ID);
  assert.equal(params.get('response_type'), 'code');
  assert.equal(params.get('scope'), 'openid email profile');
  assert.equal(params.get('redirect_uri'), env.OPENAI_REDIRECT_URI);
  assert.equal(params.get('code_challenge_method'), 'S256');
  for (const field of ['client_secret', 'resource', 'audience', 'access_type']) assert.equal(params.has(field), false);
  assert.notEqual(f.pending()[0].state, params.get('state'));

  const responses = await Promise.all([f.request(path, { cookie }), f.request(path, { cookie })]);
  const success = responses.find((r) => r.headers.get('Location').includes('globe_exit=1'));
  assert.ok(success);
  assert.equal(new URL(success.headers.get('Location')).searchParams.get('next'), '/agentsam/projects');
  const sessionCookie = success.headers.getSetCookie().find((value) => value.includes(f.sessions()[0].id));
  assert.match(sessionCookie, /HttpOnly; SameSite=Lax;.*Secure/);
  assert.ok(success.headers.getSetCookie().some((value) => value.includes('Max-Age=0')));
  assert.equal(f.tokenRequests(), 1);
  const exchange = f.exchangeRequests[0];
  assert.equal(exchange.method, 'POST');
  const authorization = new Headers(exchange.headers).get('authorization');
  assert.match(authorization, /^Basic /);
  assert.deepEqual(Buffer.from(authorization.slice(6), 'base64').toString().split(':').map(decodeURIComponent),
    [env.OPENAI_CLIENT_ID, env.AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET]);
  assert.equal(exchange.body.get('grant_type'), 'authorization_code');
  assert.equal(exchange.body.get('redirect_uri'), env.OPENAI_REDIRECT_URI);
  assert.equal(exchange.body.get('client_secret'), null);
  assert.equal(exchange.body.get('client_id'), env.OPENAI_CLIENT_ID);
  const codeChallenge = createHash('sha256').update(exchange.body.get('code_verifier')).digest('base64url');
  assert.equal(codeChallenge, params.get('code_challenge'));
  assert.equal(f.jwksRequests(), 1);
  assert.equal(f.sessions().length, 1);
  assert.equal(f.pending().length, 0);
  const identity = JSON.stringify([issuer, env.OPENAI_CLIENT_ID, 'fixture-user']);
  assert.equal(f.sessions()[0].provider_subject, identity);
  assert.equal(f.db.prepare('SELECT provider_subject FROM account_identities').get().provider_subject, identity);
  assert.equal(f.db.prepare('SELECT is_verified FROM auth_users').get().is_verified, 1);

  const returning = await f.start({ email: undefined, email_verified: false });
  assert.notEqual(returning.authorize.searchParams.get('nonce'), params.get('nonce'));
  assert.match((await f.request(returning.path, { cookie: returning.cookie })).headers.get('Location'), /globe_exit=1/);
  assert.equal(f.sessions().length, 2);
  assert.equal(f.db.prepare('SELECT count(*) AS n FROM auth_users').get().n, 1);
  const headers = { cookie: sessionCookie.split(';')[0] };
  assert.equal((await f.request('/api/auth/me', headers)).status, 200);
  assert.equal((await f.request('/api/auth/logout', headers, {}, 'POST')).status, 200);
  assert.equal((await f.request('/api/auth/me', headers)).status, 401);
  assert.equal(f.sessions().filter((session) => !session.revoked_at).length, 1);
});

test('website sign-in cancellation consumes the transaction and clears its cookie', async (t) => {
  const f = fixture(t);
  const { authorize, path, cookie } = await f.start();
  const canceled = await f.request(callback + '?error=access_denied&state=' + authorize.searchParams.get('state'), { cookie });
  assert.match(canceled.headers.get('Location'), /error=openai_cancelled/);
  assert.match(canceled.headers.get('Set-Cookie'), /Max-Age=0/);
  assert.match((await f.request(path, { cookie })).headers.get('Location'), /openai_invalid_callback/);
  assert.equal(f.tokenRequests(), 0);
  assert.equal(f.sessions().length, 0);
});

test('missing or wrong browser binding, mismatched state, malformed callbacks and expired transactions fail', async (t) => {
  const f = fixture(t);
  const { authorize, path, cookie } = await f.start();
  const state = authorize.searchParams.get('state');
  const wrongState = (state[0] === 'a' ? 'b' : 'a') + state.slice(1);
  for (const [input, binding] of [[path, ''], [path, cookie.split('=')[0] + '=' + 'a'.repeat(43)],
    [path.replace(state, wrongState), cookie], [path + '&state=' + state, cookie]]) {
    assert.match((await f.request(input, { cookie: binding })).headers.get('Location'), /openai_invalid_callback/);
  }
  f.db.exec('UPDATE identity_oauth_states SET expires_at = 0');
  assert.match((await f.request(path, { cookie })).headers.get('Location'), /openai_invalid_callback/);
  assert.equal(f.tokenRequests(), 0);
  assert.equal(f.sessions().length, 0);
  const malformed = await f.start();
  assert.match((await f.request(malformed.path + '&code=duplicate', { cookie: malformed.cookie })).headers.get('Location'), /openai_invalid_callback/);
  assert.equal(f.pending().length, 0);
});

for (const [label, claims, signature] of [
  ['signature', {}, false], ['issuer', { iss: 'https://wrong.example.test' }],
  ['audience', { aud: 'wrong' }], ['authorized party', { azp: 'wrong' }],
  ['expiry', { exp: 1 }], ['nonce', { nonce: 'wrong' }],
]) {
  test('website sign-in rejects invalid ID token ' + label, async (t) => {
    const f = fixture(t);
    const { path, cookie } = await f.start(claims, signature);
    assert.match((await f.request(path, { cookie })).headers.get('Location'), /openai_invalid_callback/);
    assert.equal(f.sessions().length, 0);
    assert.equal(f.tokenRequests(), 1);
    if (label === 'signature') assert.equal(f.jwksRequests(), 1);
  });
}

test('first sign-in requires a verified email and existing accounts require explicit linking', async (t) => {
  const f = fixture(t);
  const missingEmail = await f.start({ email_verified: false });
  assert.match((await f.request(missingEmail.path, { cookie: missingEmail.cookie })).headers.get('Location'), /openai_email_verification_required/);
  f.db.exec(`
    INSERT INTO accounts (id, email, status) VALUES ('existing', 'member@example.test', 'active');
    INSERT INTO auth_users (id, email, status, default_account_id)
      VALUES ('existing', 'member@example.test', 'active', 'existing');
  `);
  const unverifiedLocal = await f.start();
  assert.match((await f.request(unverifiedLocal.path, { cookie: unverifiedLocal.cookie })).headers.get('Location'), /openai_explicit_link_required/);
  assert.equal(f.sessions().length, 0);
  f.db.exec('UPDATE auth_users SET is_verified = 1');
  const verifiedLocal = await f.start();
  assert.match((await f.request(verifiedLocal.path, { cookie: verifiedLocal.cookie })).headers.get('Location'), /openai_explicit_link_required/);
  assert.equal(f.sessions().length, 0);
});

test('website sign-in requires the server secret and exact callback configuration', async (t) => {
  const f = fixture(t);
  for (const override of [{ AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: undefined }, { OPENAI_REDIRECT_URI: origin + callback + '/' }]) {
    const response = await f.request('/api/oauth/openai/start', {}, override);
    assert.equal(response.status, 503);
  }
  assert.equal(f.pending().length, 0);
  assert.equal(f.tokenRequests(), 0);
});
test('website sign-in fails closed when OpenAI rejects the client secret', async (t) => {
  const f = fixture(t);
  const { path, cookie } = await f.start();
  const response = await f.request(path, { cookie }, { AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: 'incorrect-fixture' });
  assert.match(response.headers.get('Location'), /openai_invalid_callback/);
  assert.equal(f.tokenRequests(), 1);
  assert.equal(f.jwksRequests(), 0);
  assert.equal(f.sessions().length, 0);
});
