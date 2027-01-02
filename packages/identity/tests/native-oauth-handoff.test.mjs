import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';
import { createIamCompatIdentityAdapter } from '../src/adapters/iam-compat/index.js';
import {
  isAllowedNativeRedirect,
  parseNativeStart,
} from '../src/oauth/native-handoff.js';
import { pkceChallenge, pkceVerifier } from '../src/oauth/pkce.js';
import { IDENTITY_ROUTE_IDS } from '../src/contracts/route-ids.js';
import { createRouteRegistry, defineRouteProjection } from '../src/contracts/route-projection.js';

const REDIRECT = 'agentsamstudio://auth/callback';

/** D1-shaped shim over node:sqlite so the real adapter + router run unmodified. */
function createTestD1() {
  const sqlite = new DatabaseSync(':memory:');
  const root = new URL('../../../migrations/d1/', import.meta.url);
  for (const f of ['0013_identity_oauth_states.sql', '0014_auth_event_log.sql', '0015_identity_oauth_state_app_id.sql', '0017_identity_native_oauth.sql']) {
    sqlite.exec(readFileSync(new URL(f, root), 'utf8'));
  }
  // Live-shaped subset of the account/session tables the adapter touches.
  sqlite.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY, email TEXT, display_name TEXT, status TEXT, type TEXT DEFAULT 'human', user_id TEXT,
      avatar_url TEXT, timezone TEXT, notification_email TEXT, meta_json TEXT,
      created_at INTEGER, updated_at INTEGER
    );
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT UNIQUE, display_name TEXT, name TEXT, is_verified INTEGER DEFAULT 0, verified_at INTEGER, password_hash TEXT, salt TEXT, status TEXT, default_account_id TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE auth_user_emails (id TEXT PRIMARY KEY, email TEXT UNIQUE, auth_user_id TEXT, kind TEXT, is_verified INTEGER, is_login_enabled INTEGER);
    CREATE TABLE account_memberships (account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY(account_id,user_id));
    CREATE TABLE account_identities (id TEXT PRIMARY KEY, account_id TEXT, provider TEXT, provider_subject TEXT, email TEXT, created_at INTEGER, updated_at INTEGER, UNIQUE(provider, provider_subject));
    CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id TEXT, email TEXT, provider TEXT, provider_subject TEXT, display_name TEXT,
      expires_at TEXT, created_at TEXT, last_active_at INTEGER, revoked_at TEXT, type TEXT NOT NULL DEFAULT 'browser');
    CREATE TABLE user_backup_codes (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, code_hash TEXT NOT NULL,
      used_at INTEGER, expires_at INTEGER, created_at INTEGER NOT NULL
    );
  `);
  sqlite.exec(readFileSync(new URL('0036_identity_auth_observability.sql', root), 'utf8'));
  const log = [];
  return {
    sqlite,
    log,
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
    prepare(sql) {
      log.push(sql);
      return {
        all: async () => ({ results: sqlite.prepare(sql).all() }),
        bind: (...args) => ({
          first: async () => sqlite.prepare(sql).get(...args) ?? null,
          run: async () => { sqlite.prepare(sql).run(...args); return { success: true }; },
          all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
        }),
      };
    },
  };
}

const app = { id: 'local-studio' };
const routeRegistry = createRouteRegistry([
  defineRouteProjection({
    appId: app.id,
    routes: {
      [IDENTITY_ROUTE_IDS.LOGIN]: '/auth/login',
      [IDENTITY_ROUTE_IDS.RECOVERY]: '/auth/reset',
      [IDENTITY_ROUTE_IDS.APP_AUTHENTICATED]: '/agentsam',
      [IDENTITY_ROUTE_IDS.OAUTH_CALLBACK]: '/api/oauth/:provider/callback',
    },
  }),
]);
const options = { app, routeRegistry, identityProfile: 'iam-compat' };
const cfEnv = (DB) => ({ DB, CLOUDFLARE_OAUTH_CLIENT_ID: 'cf-client', CLOUDFLARE_OAUTH_CLIENT_SECRET: 'cf-secret' });

/** Stub Cloudflare token + userinfo + /v4/user so the real callback runs offline. */
async function withCloudflareStub(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = String(input?.url || input);
    if (u.includes('/oauth2/token')) return Response.json({ access_token: 'cf_access', refresh_token: 'cf_refresh' });
    if (u.includes('/oauth2/userinfo')) return Response.json({ sub: 'cf-user-1' });
    if (u.includes('/client/v4/user')) return Response.json({ result: { email: 'sam@example.test', first_name: 'Sam' } });
    throw new Error(`unexpected_fetch:${u}`);
  };
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
}

async function nativeStart(env, { challenge, redirect = REDIRECT }) {
  const url = new URL('https://studio.test/api/oauth/cloudflare/start');
  url.searchParams.set('client', 'native');
  if (challenge) url.searchParams.set('native_challenge', challenge);
  url.searchParams.set('native_redirect', redirect);
  url.searchParams.set('client_id', 'agentsam-cli');
  url.searchParams.set('device_id', '123e4567-e89b-12d3-a456-426614174000');
  url.searchParams.set('device_name', 'Fixture Mac');
  url.searchParams.set('platform', 'darwin-arm64');
  url.searchParams.set('os_version', '14.4');
  url.searchParams.set('app_version', '2.6.20');
  url.searchParams.set('sdk_version', '2.6.20');
  url.searchParams.set('auth_method', 'oauth');
  return handleIdentityWorkerRequest(new Request(url), env, options);
}

test('native redirect allowlist: deep link + loopback only', () => {
  assert.equal(isAllowedNativeRedirect('agentsamstudio://auth/callback'), true);
  assert.equal(isAllowedNativeRedirect('http://127.0.0.1:53682/cb'), true);
  assert.equal(isAllowedNativeRedirect('http://localhost:1/cb'), true);
  assert.equal(isAllowedNativeRedirect('https://evil.example/cb'), false);
  assert.equal(isAllowedNativeRedirect('http://evil.example/cb'), false);
  assert.equal(isAllowedNativeRedirect('javascript:alert(1)'), false);
  assert.equal(isAllowedNativeRedirect('otherscheme://x'), false);
  assert.equal(isAllowedNativeRedirect('otherscheme://x', { IDENTITY_NATIVE_REDIRECT_SCHEMES: 'otherscheme' }), true);
});

test('parseNativeStart: browser requests are untouched; bad native params are rejected', async () => {
  const good = await pkceChallenge(pkceVerifier());
  assert.deepEqual(parseNativeStart(new URL('https://x.test/start')), { native: false });
  assert.equal(parseNativeStart(new URL(`https://x.test/start?client=native&native_challenge=short&native_redirect=${REDIRECT}`)).error, 'native_challenge_invalid');
  assert.equal(parseNativeStart(new URL(`https://x.test/start?client=native&native_challenge=${good}&native_redirect=https://evil.example`)).error, 'native_redirect_not_allowed');
  assert.equal(parseNativeStart(new URL(`https://x.test/start?client=native&native_challenge=${good}&native_redirect=${REDIRECT}`)).clientType, 'desktop');
});

test('native start rejects a bad redirect before any transaction is stored', async () => {
  const db = createTestD1();
  const res = await nativeStart(cfEnv(db), { challenge: await pkceChallenge(pkceVerifier()), redirect: 'https://evil.example/cb' });
  assert.equal(res.status, 400);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) c FROM identity_oauth_states').get().c, 0);
});

test('full native Cloudflare login: desktop session, deep-link handoff, single-use PKCE exchange', async () => {
  const db = createTestD1();
  const env = cfEnv(db);
  const verifier = pkceVerifier();

  const start = await nativeStart(env, { challenge: await pkceChallenge(verifier) });
  assert.equal(start.status, 302);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const txn = db.sqlite.prepare('SELECT * FROM identity_oauth_states WHERE state = ?').get(state);
  assert.equal(txn.client_type, 'desktop');
  assert.equal(txn.native_redirect, REDIRECT);
  assert.ok(txn.flow_id);
  assert.equal(txn.client_id, 'agentsam-cli');
  assert.equal(txn.device_name, 'Fixture Mac');
  assert.equal(txn.platform, 'darwin-arm64');
  assert.equal(txn.app_version, '2.6.20');
  assert.match(txn.device_id_hash, /^[a-f0-9]{64}$/);

  const cb = await withCloudflareStub(() => handleIdentityWorkerRequest(
    new Request(`https://studio.test/api/oauth/cloudflare/callback?code=abc&state=${state}`), env, options,
  ));
  assert.equal(cb.status, 302);
  assert.equal(cb.headers.get('set-cookie'), null, 'native login must not set a browser cookie');
  const location = new URL(cb.headers.get('location'));
  assert.equal(`${location.protocol}//${location.host}${location.pathname}`, REDIRECT);
  const handoff = location.searchParams.get('handoff');
  assert.ok(handoff);

  const session = db.sqlite.prepare('SELECT * FROM auth_sessions').get();
  assert.equal(session.type, 'desktop');
  assert.equal(session.provider, 'cloudflare');
  assert.equal(session.client_id, 'agentsam-cli');
  assert.equal(session.device_name, 'Fixture Mac');
  assert.equal(session.platform, 'darwin-arm64');
  assert.equal(session.account_id, session.user_id);
  assert.equal(session.auth_flow_id, txn.flow_id);
  assert.ok(!location.toString().includes(session.id), 'session id must never appear in the deep link');
  // Identity only: a Cloudflare *login* must not create resource-grant rows.
  assert.equal(db.log.some((s) => /user_oauth_tokens/i.test(s)), false);

  const exchange = (body) => handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/native/exchange', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), env, options);

  const ok = await exchange({ handoff, code_verifier: verifier });
  assert.equal(ok.status, 200);
  const payload = await ok.json();
  assert.equal(payload.session_id, session.id);
  assert.equal(payload.user.email, 'sam@example.test');
  const handoffEvent = db.sqlite.prepare(`SELECT * FROM auth_event_log WHERE event_type='native_handoff.redeemed'`).get();
  assert.equal(handoffEvent.flow_id, txn.flow_id);
  assert.equal(handoffEvent.session_id, session.id);
  assert.equal(handoffEvent.account_id, session.account_id);
  assert.equal(handoffEvent.client_id, 'agentsam-cli');

  const verified = await handleIdentityWorkerRequest(new Request('https://studio.test/api/auth/me', {
    headers: { authorization: `Bearer ${session.id}` },
  }), env, options);
  assert.equal(verified.status, 200);
  const verifiedEvent = db.sqlite.prepare(`SELECT * FROM auth_event_log WHERE event_type='session.verified'`).get();
  assert.equal(verifiedEvent.flow_id, txn.flow_id);
  assert.equal(verifiedEvent.session_id, session.id);
  assert.equal(db.sqlite.prepare(`SELECT verified_at FROM auth_sessions WHERE id=?`).get(session.id).verified_at > 0, true);

  const replay = await exchange({ handoff, code_verifier: verifier });
  assert.equal(replay.status, 400, 'handoff is single-use');
});

test('provider identity resolves the matching login principal instead of an arbitrary account alias', async () => {
  const db = createTestD1();
  const now = Math.floor(Date.now() / 1000);
  db.sqlite.prepare(
    `INSERT INTO accounts (id,email,display_name,status,created_at,updated_at)
     VALUES (?,?,?,'active',?,?)`,
  ).run('account-primary', 'info@inneranimals.com', 'Sam Primeaux', now, now);
  // Insert the canonical owner first so an unordered account join would pick it.
  db.sqlite.prepare(
    `INSERT INTO auth_users (id,email,display_name,password_hash,salt,status,default_account_id,created_at,updated_at)
     VALUES (?,?,?,?,?,'active',?,?,?)`,
  ).run('account-primary', 'info@inneranimals.com', 'Sam Primeaux', 'oauth', 'oauth', null, now, now);
  db.sqlite.prepare(
    `INSERT INTO auth_users (id,email,display_name,password_hash,salt,status,default_account_id,created_at,updated_at)
     VALUES (?,?,?,?,?,'active',?,?,?)`,
  ).run('user-alias', 'meauxbility@gmail.com', 'Sam Work CF', 'oauth', 'oauth', 'account-primary', now, now);
  db.sqlite.prepare(
    `INSERT INTO account_identities (id,account_id,provider,provider_subject,email,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?)`,
  ).run('identity-cloudflare', 'account-primary', 'cloudflare', 'cf-subject', 'meauxbility@gmail.com', now, now);

  const adapter = createIamCompatIdentityAdapter(db);
  const user = await adapter.findUserByProvider('cloudflare', 'cf-subject');
  assert.equal(user.id, 'user-alias');
  assert.equal(user.email, 'meauxbility@gmail.com');
  assert.equal(user.default_account_id, 'account-primary');
});

test('auth/me separates an alias login principal from its selected canonical account', async () => {
  const db = createTestD1();
  const now = Math.floor(Date.now() / 1000);
  const createdAt = new Date(now * 1000).toISOString();
  const expiresAt = new Date((now + 3600) * 1000).toISOString();

  db.sqlite.prepare(
    `INSERT INTO accounts (id,email,display_name,status,created_at,updated_at)
     VALUES (?,?,?,'active',?,?)`,
  ).run('account-primary', 'info@inneranimals.com', 'Sam Primeaux', now, now);
  db.sqlite.prepare(
    `INSERT INTO accounts (id,email,display_name,status,created_at,updated_at)
     VALUES (?,?,?,'active',?,?)`,
  ).run('account-selected', 'work@example.test', 'Selected workspace', now, now);
  db.sqlite.prepare(
    `INSERT INTO auth_users (id,email,display_name,password_hash,salt,status,default_account_id,created_at,updated_at)
     VALUES (?,?,?,?,?,'active',?,?,?)`,
  ).run('user-alias', 'meauxbility@gmail.com', 'Sam Work CF', 'oauth', 'oauth', 'account-primary', now, now);
  db.sqlite.prepare(
    `INSERT INTO auth_sessions
      (id,user_id,email,provider,display_name,expires_at,created_at,last_active_at,type,account_id)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run('session-alias', 'user-alias', 'meauxbility@gmail.com', 'cloudflare', 'Sam Work CF',
    expiresAt, createdAt, now * 1000, 'browser', 'account-selected');

  const response = await handleIdentityWorkerRequest(new Request('https://studio.test/api/auth/me', {
    headers: { authorization: 'Bearer session-alias' },
  }), cfEnv(db), options);
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.user.id, 'user-alias', 'the login principal remains the authenticated alias');
  assert.equal(payload.user.email, 'meauxbility@gmail.com');
  assert.equal(payload.user.accountId, 'account-selected', 'the active session account outranks the principal/default account id');

  const accountResponse = await handleIdentityWorkerRequest(new Request('https://studio.test/api/account', {
    headers: { authorization: 'Bearer session-alias' },
  }), cfEnv(db), options);
  assert.equal(accountResponse.status, 200);
  const accountPayload = await accountResponse.json();
  assert.equal(accountPayload.account.profile.id, 'account-selected', 'account profile follows the same selected account as auth/me');
  assert.equal(accountPayload.account.profile.email, 'work@example.test');
});

test('wrong PKCE verifier burns the handoff and revokes the desktop session', async () => {
  const db = createTestD1();
  const env = cfEnv(db);
  const verifier = pkceVerifier();
  const start = await nativeStart(env, { challenge: await pkceChallenge(verifier) });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const cb = await withCloudflareStub(() => handleIdentityWorkerRequest(
    new Request(`https://studio.test/api/oauth/cloudflare/callback?code=abc&state=${state}`), env, options,
  ));
  const handoff = new URL(cb.headers.get('location')).searchParams.get('handoff');

  const exchange = (v) => handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/native/exchange', {
    method: 'POST', body: JSON.stringify({ handoff, code_verifier: v }),
  }), env, options);
  assert.equal((await exchange(pkceVerifier())).status, 400);
  assert.equal((await exchange(verifier)).status, 400, 'code already burned even for the right verifier');
  assert.ok(db.sqlite.prepare('SELECT revoked_at FROM auth_sessions').get().revoked_at, 'session revoked');
});

test('browser Cloudflare login records browser client metadata and keeps native handoffs unused', async () => {
  const db = createTestD1();
  const env = cfEnv(db);
  const start = await handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/cloudflare/start'), env, options);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const browserTxn = db.sqlite.prepare('SELECT * FROM identity_oauth_states WHERE state = ?').get(state);
  assert.equal(browserTxn.client_type, 'browser');
  assert.equal(browserTxn.client_id, 'local-studio:web');
  assert.ok(browserTxn.flow_id);
  assert.match(browserTxn.device_id_hash, /^[a-f0-9]{64}$/);

  const cb = await withCloudflareStub(() => handleIdentityWorkerRequest(
    new Request(`https://studio.test/api/oauth/cloudflare/callback?code=abc&state=${state}`), env, options,
  ));
  assert.equal(cb.status, 302);
  assert.match(cb.headers.get('set-cookie') || '', /HttpOnly/);
  assert.match(cb.headers.get('location'), /globe_exit=1/);
  assert.equal(db.sqlite.prepare('SELECT type FROM auth_sessions').get().type, 'browser');
  assert.ok(db.log.filter((s) => /INSERT INTO auth_sessions/.test(s)).every((s) => /type/.test(s)));
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) c FROM identity_native_handoffs').get().c, 0);
});

// ── Provider-agnostic proof ────────────────────────────────────────────────
// The native handoff is transport only. Every lane Local Studio can expose must
// complete identically: desktop session, deep-link handoff, PKCE exchange, and
// no provider-grant (user_oauth_tokens) writes. IAM is one optional lane, never required.
const EMAIL = 'sam@example.test';
const LANES = [
  {
    name: 'cloudflare (identity sign-in)',
    start: '/api/oauth/cloudflare/start', callback: '/api/oauth/cloudflare/callback', sessionProvider: 'cloudflare',
    env: { CLOUDFLARE_OAUTH_CLIENT_ID: 'cf-client', CLOUDFLARE_OAUTH_CLIENT_SECRET: 'cf-secret' },
  },
  {
    name: 'google (BYOK)',
    start: '/api/oauth/google/start', callback: '/api/oauth/google/callback', sessionProvider: 'google',
    env: { GOOGLE_CLIENT_ID: 'g-client', GOOGLE_CLIENT_SECRET: 'g-secret' },
  },
  {
    name: 'github (BYOK)',
    start: '/api/oauth/github/start', callback: '/api/oauth/github/callback', sessionProvider: 'github',
    env: { GITHUB_CLIENT_ID: 'gh-client', GITHUB_CLIENT_SECRET: 'gh-secret' },
  },
  {
    name: 'github (dedicated OAuth App alongside GitHub App)',
    start: '/api/oauth/github/start', callback: '/api/auth/github/oauth/callback', sessionProvider: 'github',
    env: {
      GITHUB_OAUTH_CLIENT_ID: 'identity-client', GITHUB_OAUTH_CLIENT_SECRET: 'identity-secret',
      GITHUB_OAUTH_REDIRECT_URI: 'https://studio.test/api/auth/github/oauth/callback',
      GITHUB_CLIENT_ID: 'gh-app-client', GITHUB_CLIENT_SECRET: 'gh-app-secret',
    },
  },
  {
    name: 'inneranimalmedia (optional IAM platform lane)',
    start: '/api/oauth/inneranimalmedia/start', callback: '/api/oauth/inneranimalmedia/callback', sessionProvider: 'iam',
    env: { IAM_CLIENT_ID: 'iam-client', IAM_CLIENT_SECRET: 'iam-secret', IAM_OAUTH_ISSUER: 'https://iam.test' },
  },
];

async function withAllProviderStubs(fn) {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const u = String(input?.url || input);
    if (u.includes('/oauth2/token')) return Response.json({ access_token: 'cf_access' });
    if (u.includes('/oauth2/userinfo')) return Response.json({ sub: 'cf-user-1' });
    if (u.includes('/client/v4/user')) return Response.json({ result: { email: EMAIL, first_name: 'Sam' } });
    if (u.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'g_access' });
    if (u.includes('openidconnect.googleapis.com')) return Response.json({ sub: 'g-1', email: EMAIL, name: 'Sam' });
    if (u.includes('github.com/login/oauth')) return Response.json({ access_token: 'gh_access' });
    if (u.includes('api.github.com/user/emails')) return Response.json([{ email: EMAIL, primary: true, verified: true }]);
    if (u.includes('api.github.com/user')) return Response.json({ id: 42, login: 'sam', name: 'Sam' });
    if (u.startsWith('https://iam.test') && /token/.test(u)) return Response.json({ ok: true, access_token: 'iam_access' });
    if (u.startsWith('https://iam.test')) return Response.json({ sub: 'iam-1', email: EMAIL, email_verified: true, name: 'Sam' });
    throw new Error(`unexpected_fetch:${u}`);
  };
  try { return await fn(); } finally { globalThis.fetch = realFetch; }
}

// Run the same successful identity flow through the CLI's ephemeral loopback
// redirect as well as the Tauri scheme used by all the original cases.
LANES.push({ ...LANES.find(l => l.env.GITHUB_OAUTH_CLIENT_ID),
  name: 'github (dedicated OAuth App CLI loopback)',
  nativeRedirect: 'http://127.0.0.1:58395/callback?state=cli-state',
});

for (const lane of LANES) {
  test(`[${lane.name}] native login: desktop session → handoff → PKCE exchange, no grant writes`, async () => {
    const db = createTestD1();
    const env = { DB: db, ...lane.env };
    const verifier = pkceVerifier();

    const startUrl = new URL(`https://studio.test${lane.start}`);
    startUrl.searchParams.set('client', 'native');
    startUrl.searchParams.set('native_challenge', await pkceChallenge(verifier));
    const nativeRedirect = lane.nativeRedirect || REDIRECT;
    startUrl.searchParams.set('native_redirect', nativeRedirect);
    const start = await handleIdentityWorkerRequest(new Request(startUrl), env, options);
    assert.equal(start.status, 302);
    const authorize = new URL(start.headers.get('location'));
    const state = authorize.searchParams.get('state');
    if (lane.env.GITHUB_OAUTH_CLIENT_ID) {
      assert.equal(authorize.searchParams.get('client_id'), 'identity-client');
      assert.equal(authorize.searchParams.get('redirect_uri'), lane.env.GITHUB_OAUTH_REDIRECT_URI);
      assert.equal(authorize.searchParams.get('scope'), 'read:user user:email');
      assert.match(state, /^github_login_/);
    }
    if (lane.name === 'github (BYOK)') {
      assert.equal(authorize.searchParams.get('client_id'), 'gh-client');
      assert.equal(authorize.searchParams.get('scope'), null);
    }
    assert.equal(db.sqlite.prepare('SELECT client_type FROM identity_oauth_states WHERE state = ?').get(state).client_type, 'desktop');

    const cb = await withAllProviderStubs(() => handleIdentityWorkerRequest(
      new Request(`https://studio.test${lane.callback}?code=abc&state=${state}`), env, options,
    ));
    assert.equal(cb.status, 302);
    assert.equal(cb.headers.get('set-cookie'), null, 'no browser cookie on native login');
    const location = new URL(cb.headers.get('location'));
    const expected = new URL(nativeRedirect);
    assert.equal(location.protocol + '//' + location.host + location.pathname, expected.protocol + '//' + expected.host + expected.pathname);
    if (lane.nativeRedirect) assert.equal(location.searchParams.get('state'), 'cli-state');
    const handoff = location.searchParams.get('handoff');
    assert.ok(handoff);

    const session = db.sqlite.prepare('SELECT * FROM auth_sessions').get();
    assert.equal(session.type, 'desktop');
    assert.equal(session.provider, lane.sessionProvider);
    assert.ok(!location.toString().includes(session.id));
    assert.equal(db.log.some((s) => /user_oauth_tokens/i.test(s)), false, 'sign-in never writes provider grants');

    const exchange = () => handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/native/exchange', {
      method: 'POST', body: JSON.stringify({ handoff, code_verifier: verifier }),
    }), env, options);
    const ok = await exchange();
    assert.equal(ok.status, 200);
    const payload = await ok.json();
    assert.equal(payload.session_id, session.id);
    assert.equal(payload.user.email, EMAIL);
    assert.ok(payload.expires_at > 0);
    assert.equal((await exchange()).status, 400, 'single-use');
  });
}

test('IAM is optional: Cloudflare native sign-in works with no IAM config, and the IAM lane reports not-configured', async () => {
  const db = createTestD1();
  const env = { DB: db, ...LANES[0].env }; // no IAM_* at all
  const iamStart = await handleIdentityWorkerRequest(
    new Request('https://studio.test/api/oauth/inneranimalmedia/start'), env, options,
  );
  assert.equal(iamStart.status, 503);
  assert.equal((await iamStart.json()).error, 'inneranimalmedia_oauth_not_configured');

  const cfStart = await nativeStart(env, { challenge: await pkceChallenge(pkceVerifier()) });
  assert.equal(cfStart.status, 302);
});

test('browser OAuth records account, app, device and verified session lifecycle', async () => {
  const db = createTestD1();
  const env = cfEnv(db);
  const start = await handleIdentityWorkerRequest(
    new Request('https://studio.test/api/oauth/cloudflare/start', {
      headers: { 'user-agent': 'Fixture Browser/1.0', 'sec-ch-ua-platform': '"macOS"' },
    }),
    env,
    options,
  );
  assert.equal(start.status, 302);
  const deviceCookie = start.headers.get('set-cookie');
  assert.match(deviceCookie, /agentsam_device_id=/);
  assert.match(deviceCookie, /HttpOnly/);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const txn = db.sqlite.prepare('SELECT * FROM identity_oauth_states WHERE state = ?').get(state);
  assert.equal(txn.client_type, 'browser');
  assert.equal(txn.client_id, 'local-studio:web');
  assert.match(txn.device_id_hash, /^[a-f0-9]{64}$/);

  const callback = await withCloudflareStub(() => handleIdentityWorkerRequest(
    new Request(`https://studio.test/api/oauth/cloudflare/callback?code=browser-code&state=${state}`, {
      headers: { 'user-agent': 'Fixture Browser/1.0' },
    }),
    env,
    options,
  ));
  assert.equal(callback.status, 302);
  const sessionCookie = callback.headers.get('set-cookie');
  assert.ok(sessionCookie);
  const session = db.sqlite.prepare('SELECT * FROM auth_sessions').get();
  assert.equal(session.type, 'browser');
  assert.equal(session.client_id, 'local-studio:web');
  assert.equal(session.device_id_hash, txn.device_id_hash);
  assert.equal(session.device_name, 'Web browser');
  assert.equal(session.platform, '"macOS"');
  assert.equal(session.account_id, session.user_id);

  const cookie = `${sessionCookie.split(';')[0]}; ${deviceCookie.split(';')[0]}`;
  const me = await handleIdentityWorkerRequest(new Request('https://studio.test/api/auth/me', {
    headers: { cookie, 'user-agent': 'Fixture Browser/1.0' },
  }), env, options);
  assert.equal(me.status, 200);
  const events = db.sqlite.prepare(
    `SELECT event_type, status, flow_id, session_id, account_id, client_id
     FROM auth_event_log WHERE flow_id = ? ORDER BY created_at, rowid`,
  ).all(txn.flow_id);
  const types = new Set(events.map((event) => event.event_type));
  for (const type of ['auth.started', 'oauth.callback.received', 'login', 'session.delivery.issued', 'session.verified']) {
    assert.ok(types.has(type), `missing browser auth event ${type}`);
  }
  assert.ok(events.filter((event) => event.session_id).every((event) => event.session_id === session.id));
  assert.ok(events.filter((event) => event.account_id).every((event) => event.account_id === session.account_id));
  assert.ok(events.filter((event) => event.client_id).every((event) => event.client_id === 'local-studio:web'));
});


test('dedicated GitHub OAuth browser sign-in exchanges with identity credentials and never writes plugin grants', async () => {
  const db = createTestD1();
  const env = { DB: db, ...LANES.find(l => l.env.GITHUB_OAUTH_CLIENT_ID).env };
  const start = await handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/github/start'), env, options);
  assert.equal(start.status, 302);
  const authorize = new URL(start.headers.get('location'));
  const state = authorize.searchParams.get('state');
  const cbUrl = new URL(env.GITHUB_OAUTH_REDIRECT_URI);
  cbUrl.searchParams.set('code', 'abc');
  cbUrl.searchParams.set('state', state);
  const wrong = await handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/github/callback?code=abc&state=' + state), env, options);
  assert.match(wrong.headers.get('location'), /oauth_callback_mismatch/);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) c FROM identity_oauth_states').get().c, 1);
  const realFetch = globalThis.fetch;
  let exchanged = 0;
  try {
    globalThis.fetch = async (input, init) => {
      const url = String(input?.url || input);
      if (url.includes('github.com/login/oauth/access_token')) {
        exchanged++;
        const params = new URLSearchParams(init.body);
        assert.equal(params.get('client_id'), 'identity-client');
        assert.equal(params.get('client_secret'), 'identity-secret');
        assert.equal(params.get('redirect_uri'), env.GITHUB_OAUTH_REDIRECT_URI);
        assert.ok(params.get('code_verifier'));
        return Response.json({ access_token: 'gh_access' });
      }
      if (url.includes('api.github.com/user/emails')) return Response.json([{ email: EMAIL, primary: true, verified: true }]);
      if (url.includes('api.github.com/user')) return Response.json({ id: 42, login: 'sam', name: 'Sam' });
      throw new Error('unexpected provider request');
    };
    const response = await handleIdentityWorkerRequest(new Request(cbUrl), env, options);
    assert.equal(response.status, 302);
    assert.match(response.headers.get('set-cookie') || '', /HttpOnly/);
    assert.equal(db.sqlite.prepare('SELECT type FROM auth_sessions').get().type, 'browser');
    assert.equal(exchanged, 1);
    const replay = await handleIdentityWorkerRequest(new Request(cbUrl), env, options);
    assert.match(replay.headers.get('location'), /oauth_state_invalid/);
    assert.equal(exchanged, 1);
    assert.equal(db.log.some(s => /user_oauth_tokens/i.test(s)), false);
  } finally { globalThis.fetch = realFetch; }
});

test('partial dedicated GitHub config and mismatched callback host fail closed', async () => {
  const env = { DB: createTestD1(), GITHUB_CLIENT_ID: 'legacy', GITHUB_CLIENT_SECRET: 'legacy-secret',
    GITHUB_OAUTH_CLIENT_ID: 'identity-client' };
  const request = new Request('https://studio.test/api/oauth/github/start');
  const incomplete = await handleIdentityWorkerRequest(request, env, options);
  assert.equal(incomplete.status, 503);
  assert.equal((await incomplete.json()).error, 'github_oauth_not_configured');
  const mismatched = await handleIdentityWorkerRequest(request, {
    ...env, GITHUB_OAUTH_CLIENT_SECRET: 'identity-secret',
    GITHUB_OAUTH_REDIRECT_URI: 'https://other.test/api/auth/github/oauth/callback',
  }, options);
  assert.equal(mismatched.status, 503);
  assert.equal((await mismatched.json()).error, 'github_oauth_redirect_uri_mismatch');
});


test('GitHub native CLI consent denial returns a state-bound error to the loopback listener', async () => {
  const db = createTestD1();
  const env = { DB: db, ...LANES.find(l => l.env.GITHUB_OAUTH_CLIENT_ID).env };
  const redirect = 'http://127.0.0.1:58395/callback?state=cli-state';
  const startUrl = new URL('https://studio.test/api/oauth/github/start');
  startUrl.searchParams.set('client', 'native');
  startUrl.searchParams.set('native_challenge', await pkceChallenge(pkceVerifier()));
  startUrl.searchParams.set('native_redirect', redirect);
  const response = await handleIdentityWorkerRequest(new Request(startUrl), env, options);
  const state = new URL(response.headers.get('location')).searchParams.get('state');
  const callback = new URL(env.GITHUB_OAUTH_REDIRECT_URI);
  callback.searchParams.set('error', 'access_denied');
  callback.searchParams.set('state', state);
  const denied = await handleIdentityWorkerRequest(new Request(callback), env, options);
  const location = new URL(denied.headers.get('location'));
  assert.equal(location.origin + location.pathname, 'http://127.0.0.1:58395/callback');
  assert.equal(location.searchParams.get('state'), 'cli-state');
  assert.equal(location.searchParams.get('error'), 'provider_denied');
  assert.equal(location.searchParams.get('handoff'), null);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) c FROM auth_sessions').get().c, 0);
});


test('Chrome native callback is exact and explicitly configured', () => {
  const redirect = 'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.chromiumapp.org/oauth';
  const env = { IDENTITY_CHROME_EXTENSION_REDIRECT: redirect };
  assert.equal(isAllowedNativeRedirect(redirect, env), true);
  assert.equal(isAllowedNativeRedirect(redirect), false);
  for (const bad of [redirect + '?x=1', redirect + '#x', redirect + '/', redirect.replace('aaaa','bbbb'), 'https://evil.example/oauth']) {
    assert.equal(isAllowedNativeRedirect(bad, env), false);
  }
});

const oidcEnv = DB => ({
  DB, AGENTSAM_OPENAI_OAUTH_CLIENT_ID: 'oaiapp_test',
  AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: 'fixture-secret',
  AGENTSAM_OPENAI_OAUTH_REDIRECT_URI: 'https://studio.test/api/oauth/openai/callback',
});
const issuer = 'https://auth.openai.com';
const openaiDiscovery = { issuer, authorization_endpoint: issuer+'/api/accounts/authorize', token_endpoint:issuer+'/api/accounts/oauth/token', jwks_uri:issuer+'/.well-known/jwks.json', id_token_signing_alg_values_supported:['RS256'], code_challenge_methods_supported:['S256'], token_endpoint_auth_methods_supported:['client_secret_basic'] };
async function withOpenAIStub(fn) {
  const prior=globalThis.fetch;
  const pair=await crypto.subtle.generateKey({name:'RSASSA-PKCS1-v1_5',modulusLength:2048,publicExponent:new Uint8Array([1,0,1]),hash:'SHA-256'},true,['sign','verify']);
  const key={...await crypto.subtle.exportKey('jwk',pair.publicKey),kid:'key1',alg:'RS256',use:'sig'};
  let nonce='', email='chatgpt@example.test', subject='provider-subject', exchanges=0;
  globalThis.fetch=async(input,init)=>{
    const url=String(input);
    if(url.endsWith('/openid-configuration')) return Response.json(openaiDiscovery);
    if(url.endsWith('/jwks.json')) return Response.json({keys:[key]});
    if(url.endsWith('/oauth/token')){
      exchanges++;
      assert.ok(init.headers.Authorization.startsWith('Basic '));
      assert.equal(init.body.get('redirect_uri'),'https://studio.test/api/oauth/openai/callback');
      const now=Math.floor(Date.now()/1000);
      const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
      const value=encode({alg:'RS256',kid:'key1'})+'.'+encode({iss:issuer,aud:'oaiapp_test',sub:subject,nonce,email,email_verified:true,iat:now,exp:now+300});
      const signature=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',pair.privateKey,new TextEncoder().encode(value));
      return Response.json({id_token:value+'.'+Buffer.from(signature).toString('base64url'),access_token:'discard-me',refresh_token:'discard-me'});
    }
    throw Error('unexpected fetch');
  };
  try{await fn({ setNonce:x=>{nonce=x;}, setEmail:x=>{email=x;}, setSubject:x=>{subject=x;}, exchanges:()=>exchanges });}
  finally{globalThis.fetch=prior;}
}
async function beginOpenAI(env,stub,init={},query=''){
  const response=await handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/openai/start'+query,init),env,options);
  assert.equal(response.status,302);
  const location=new URL(response.headers.get('location'));
  stub.setNonce(location.searchParams.get('nonce'));
  const cookie=response.headers.getSetCookie().find(c=>c.startsWith('__Host-agentsam-openai=')).split(';')[0];
  return {state:location.searchParams.get('state'),cookie};
}
function callbackOpenAI(env,transaction, cookie=transaction.cookie){
  return handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/openai/callback?code=fixture&state='+transaction.state,{headers:{Cookie:cookie}}),env,options);
}
test('OpenAI browser flow uses canonical D1 rows, verified email and one-time browser-bound state',async()=>{
  const db=createTestD1(),env=oidcEnv(db);
  await withOpenAIStub(async stub=>{
    const bad=await beginOpenAI(env,stub);
    const denied=await callbackOpenAI(env,bad,'');
    assert.match(denied.headers.get('location'),/oauth_state_invalid/);
    assert.equal(stub.exchanges(),0);
    const txn=await beginOpenAI(env,stub);
    const result=await callbackOpenAI(env,txn);
    assert.equal(result.status,302);
    assert.doesNotMatch(result.headers.get('location'),/error=/);
    const identity=db.sqlite.prepare("SELECT * FROM account_identities WHERE provider='openai'").get();
    const owner=db.sqlite.prepare('SELECT * FROM account_memberships WHERE account_id=?').get(identity.account_id);
    const user=db.sqlite.prepare('SELECT * FROM auth_users WHERE id=?').get(owner.user_id);
    assert.equal(user.is_verified,1);
    assert.equal(db.sqlite.prepare('SELECT auth_user_id FROM auth_user_emails WHERE email=?').get(user.email).auth_user_id,user.id);
    assert.equal(db.sqlite.prepare("SELECT account_id FROM auth_sessions WHERE provider='openai'").get().account_id,identity.account_id);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM identity_oauth_states').get().n,0);
    assert.equal(db.log.some(q=>/user_oauth_tokens|access_token_enc|refresh_token_enc/.test(q)),false);
    const replay=await callbackOpenAI(env,txn);
    assert.match(replay.headers.get('location'),/oauth_state_invalid/);
    assert.equal(stub.exchanges(),1);
    stub.setEmail('changed@example.test');
    const returning=await beginOpenAI(env,stub);
    assert.doesNotMatch((await callbackOpenAI(env,returning)).headers.get('location'),/error=/);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM accounts').get().n,1);
  });
});
test('OpenAI existing email fails closed, explicit same-origin linking succeeds',async()=>{
  const db=createTestD1(),env=oidcEnv(db),adapter=createIamCompatIdentityAdapter(db);
  const user=await adapter.createUser({email:'chatgpt@example.test',displayName:'Existing',passwordHash:null,salt:null});
  const session=await adapter.createSession({userId:user.id,accountId:user.id,email:user.email,provider:'email',type:'browser'});
  await withOpenAIStub(async stub=>{
    const unsolicited=await beginOpenAI(env,stub);
    assert.match((await callbackOpenAI(env,unsolicited)).headers.get('location'),/openai_explicit_link_required/);
    assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM account_identities').get().n,0);
    const sessionCookie='session='+session.id;
    const csrf=await handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/openai/start',{method:'POST',headers:{Origin:'https://other.test',Cookie:sessionCookie}}),env,options);
    assert.equal(csrf.status,403);
    const linked=await beginOpenAI(env,stub,{method:'POST',headers:{Origin:'https://studio.test',Cookie:sessionCookie}});
    const response=await callbackOpenAI(env,linked,linked.cookie+'; '+sessionCookie);
    assert.doesNotMatch(response.headers.get('location'),/error=/);
    assert.equal(db.sqlite.prepare("SELECT account_id FROM account_identities WHERE provider='openai'").get().account_id,user.id);
  });
});
test('OpenAI native hosted login retains native PKCE handoff and does not set a browser session',async()=>{
  const db=createTestD1(),env=oidcEnv(db);
  const verifier=pkceVerifier(),challenge=await pkceChallenge(verifier);
  await withOpenAIStub(async stub=>{
    const txn=await beginOpenAI(env,stub,{},'?client=native&native_challenge='+challenge+'&native_redirect='+encodeURIComponent(REDIRECT));
    const result=await callbackOpenAI(env,txn);
    const location=new URL(result.headers.get('location'));
    assert.equal(location.protocol,'agentsamstudio:');
    const handoff=location.searchParams.get('handoff');
    assert.ok(handoff);
    assert.equal(result.headers.getSetCookie().some(c=>c.startsWith('session=')),false);
    const exchange=await handleIdentityWorkerRequest(new Request('https://studio.test/api/oauth/native/exchange',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({handoff,code_verifier:verifier})}),env,options);
    assert.equal(exchange.status,200);
    assert.equal(db.sqlite.prepare("SELECT type FROM auth_sessions WHERE provider='openai'").get().type,'desktop');
  });
});
