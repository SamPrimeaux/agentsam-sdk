import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { hashPassword } from '../src/core/password-crypto.js';
import { createAccountLifecycle } from '../src/lifecycle/account-lifecycle.js';
import { handleLifecycleRequest } from '../src/lifecycle/lifecycle-routes.js';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE accounts (id TEXT PRIMARY KEY, display_name TEXT);
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT UNIQUE, display_name TEXT, status TEXT DEFAULT 'active',
      is_verified INTEGER NOT NULL DEFAULT 0, verified_at INTEGER, default_account_id TEXT,
      mfa_enabled INTEGER DEFAULT 0, password_hash TEXT, salt TEXT, meta_json TEXT);
    CREATE TABLE account_memberships (account_id TEXT, user_id TEXT, role TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, PRIMARY KEY (account_id, user_id));
    CREATE TABLE teams (id TEXT, account_id TEXT, name TEXT);
    CREATE TABLE team_members (id TEXT PRIMARY KEY, team_id TEXT, account_id TEXT, user_id TEXT, role TEXT, invited_by TEXT, status TEXT, UNIQUE(team_id, user_id));
    CREATE TABLE identity_recovery_attempts (id TEXT PRIMARY KEY, user_id TEXT, email TEXT NOT NULL, channel TEXT, purpose TEXT, code_hash TEXT,
      status TEXT, attempt_count INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER, updated_at INTEGER);
    CREATE UNIQUE INDEX one_pending ON identity_recovery_attempts(lower(email), channel, purpose) WHERE status = 'pending';
    INSERT INTO accounts VALUES ('owner','Owner Co'), ('guest','Guest');
    INSERT INTO auth_users (id,email,display_name,default_account_id) VALUES ('owner','owner@example.test','Owner','owner'), ('guest','guest@example.test','Guest','guest');
    INSERT INTO account_memberships VALUES ('owner','owner','owner','active',0,0), ('guest','guest','owner','active',0,0);
    INSERT INTO teams VALUES ('team_a','owner','A');
  `);
  const statement = (sql, values = []) => ({
    bind: (...next) => statement(sql, next),
    first: async () => sqlite.prepare(sql).get(...values) ?? null,
    all: async () => ({ results: sqlite.prepare(sql).all(...values) }),
    run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...values).changes) } }),
  });
  const db = {
    prepare: (sql) => statement(sql),
    batch: async (list) => {
      sqlite.exec('BEGIN');
      try { const out = []; for (const s of list) out.push(await s.run()); sqlite.exec('COMMIT'); return out; }
      catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
  const sent = [];
  const lifecycle = createAccountLifecycle({ db, secret: 'test-secret', sendEmail: async (m) => { sent.push(m); } });
  return { sqlite, db, sent, lifecycle };
}
const tokenFrom = (message) => new URL(message.path, 'https://example.test').searchParams.get('token');

test('email verification consumes the mailed code once', async () => {
  const { lifecycle, sent } = fixture();
  assert.equal((await lifecycle.requestEmailVerification('guest')).sent, true);
  const { code } = sent[0];
  assert.equal((await lifecycle.confirmEmail('guest', code === '000000' ? '000001' : '000000')).error, 'invalid_code');
  assert.equal((await lifecycle.confirmEmail('owner', code)).ok, false);
  assert.equal((await lifecycle.confirmEmail('guest', code)).verified, true);
  assert.equal((await lifecycle.confirmEmail('guest', code)).ok, false);
  assert.equal((await lifecycle.onboardingState('guest')).complete, true);
});

test('guesses are capped', async () => {
  const { lifecycle, sent } = fixture();
  await lifecycle.requestEmailVerification('guest');
  const wrong = sent[0].code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 8; i += 1) await lifecycle.confirmEmail('guest', wrong);
  assert.equal((await lifecycle.confirmEmail('guest', sent[0].code)).error, 'too_many_attempts');
});

test('invitation grants membership only to the invited address, once', async () => {
  const { lifecycle, sent, sqlite } = fixture();
  assert.equal((await lifecycle.createInvitation({ actorId: 'guest', accountId: 'owner', email: 'x@example.test' })).error, 'forbidden');
  assert.equal((await lifecycle.createInvitation({ actorId: 'owner', accountId: 'owner', email: 'x@example.test', role: 'owner' })).error, 'role_not_grantable');
  await lifecycle.createInvitation({ actorId: 'owner', accountId: 'owner', email: 'Guest@example.test', teamId: 'team_a' });
  const token = tokenFrom(sent[0]);
  assert.equal((await lifecycle.acceptInvitation({ userId: 'owner', token })).error, 'invitation_for_another_email');
  assert.equal((await lifecycle.acceptInvitation({ userId: 'guest', token: `${token}x` })).ok, false);
  assert.equal((await lifecycle.acceptInvitation({ userId: 'guest', token })).accountId, 'owner');
  assert.equal((await lifecycle.acceptInvitation({ userId: 'guest', token })).ok, false);
  assert.equal(sqlite.prepare("SELECT role FROM account_memberships WHERE account_id='owner' AND user_id='guest'").get().role, 'member');
  assert.equal(sqlite.prepare("SELECT status FROM team_members WHERE user_id='guest'").get().status, 'active');
});

test('two accounts can hold invitations for one address, and resending replaces the first', async () => {
  const { lifecycle, sent } = fixture();
  await lifecycle.createInvitation({ actorId: 'owner', accountId: 'owner', email: 'x@example.test' });
  await lifecycle.createInvitation({ actorId: 'guest', accountId: 'guest', email: 'x@example.test' });
  await lifecycle.createInvitation({ actorId: 'owner', accountId: 'owner', email: 'x@example.test' });
  assert.equal(sent.length, 3);
});

test('an invitation dies with the inviter authority', async () => {
  const { lifecycle, sent, sqlite } = fixture();
  await lifecycle.createInvitation({ actorId: 'owner', accountId: 'owner', email: 'guest@example.test' });
  sqlite.exec("UPDATE account_memberships SET status='removed' WHERE account_id='owner' AND user_id='owner'");
  assert.equal((await lifecycle.acceptInvitation({ userId: 'guest', token: tokenFrom(sent[0]) })).error, 'invitation_revoked');
});

test('routes require a session and refuse cross-origin posts', async () => {
  const { db } = fixture();
  const deps = { db, secret: 's', sendEmail: async () => {}, loginPath: '/auth/login' };
  const anonymous = { sessionFromRequest: async () => null, isNativeSessionRequest: () => false };
  const signedIn = { ...anonymous, sessionFromRequest: async () => ({ user: { id: 'guest' } }) };
  const url = 'https://example.test/api/account/verify-email/request';
  assert.equal((await handleLifecycleRequest(new Request(url, { method: 'POST' }), { ...deps, identity: anonymous })).status, 401);
  const crossOrigin = new Request(url, { method: 'POST', headers: { origin: 'https://evil.test', 'content-type': 'application/json' } });
  assert.equal((await handleLifecycleRequest(crossOrigin, { ...deps, identity: signedIn })).status, 403);
  assert.equal(await handleLifecycleRequest(new Request('https://example.test/other'), { ...deps, identity: anonymous }), null);
});

test('the Worker router mails a code with a working brand sender and verifies it', async () => {
  const { db, sqlite } = fixture();
  const mail = [];
  const company = { name: 'Portal Co', supportEmail: 'help@portal.test', meta: {} };
  const adapter = { backend: 'iam-compat', getCompanyByHost: async () => company, getDefaultCompany: async () => company };
  const identity = {
    app: { id: 'app.test' },
    routeRegistry: { resolve: () => '/auth/login' },
    sessionFromRequest: async () => ({ user: { id: 'guest' }, session: { account_id: 'guest' } }),
    isNativeSessionRequest: () => false,
  };
  const call = (path, body) => handleIdentityWorkerRequest(
    new Request(`https://portal.test${path}`, body
      ? { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://portal.test' }, body: JSON.stringify(body) }
      : undefined),
    { DB: db, IDENTITY_RECOVERY_HMAC_SECRET: 'secret' },
    { adapter, identity, sendTransactionalEmail: async (message) => { mail.push(message); return { ok: true }; } },
  );

  assert.equal((await call('/api/account/verify-email/request', {})).status, 200);
  assert.equal(mail[0].from, 'help@portal.test');
  const code = mail[0].text.match(/\b\d{6}\b/)[0];
  assert.equal((await call('/api/account/verify-email/confirm', { code })).status, 200);
  assert.equal(sqlite.prepare("SELECT is_verified FROM auth_users WHERE id='guest'").get().is_verified, 1);

  await call('/api/account/invitations', { email: 'new@portal.test' });
  assert.match(mail.at(-1).text, /https:\/\/portal\.test\/auth\/invite\?token=/);
  assert.match(await (await call('/auth/invite?token=x')).text(), /Accept invitation/);
  assert.match(await (await call('/auth/onboarding')).text(), /Save reminder preference/);
  assert.equal((await (await call('/api/account/onboarding', { reminders: true })).json()).remindersOptIn, true);
  assert.match(await (await call('/auth/verify-email?next=%2F%0A%2Fevil.test')).text(), /href="\/"[^>]*>Go to the dashboard/);
});

test('two-factor: off by default, then a password sign-in needs the mailed code before any session exists', async () => {
  const { db, sqlite } = fixture();
  const { saltHex, hashHex } = await hashPassword('correct horse battery staple');
  sqlite.prepare("UPDATE auth_users SET password_hash=?, salt=? WHERE id='guest'").run(hashHex, saltHex);
  const mail = [];
  const sessions = [];
  const company = { name: 'Portal Co', supportEmail: 'help@portal.test', meta: {} };
  const user = { id: 'guest', email: 'guest@example.test', status: 'active', default_account_id: 'guest', password_hash: hashHex, salt: saltHex };
  const adapter = {
    backend: 'iam-compat', getCompanyByHost: async () => company, getDefaultCompany: async () => company,
    findUserById: async () => user, logAuthEvent: async () => {},
    createSession: async (input) => { sessions.push(input); return { id: 'sess_1' }; },
  };
  const identity = {
    app: { id: 'app.test' },
    routeRegistry: { resolve: () => '/auth/login' },
    sessionFromRequest: async () => ({ user, session: { account_id: 'guest' } }),
    isNativeSessionRequest: (request) => request.headers.get('x-agentsam-native-client') === '1',
    buildNativeLoginSuccessResponse: (result) => Response.json({ ok: true, session_id: result.sessionId }),
    loginWithPassword: async () => { throw new Error('a session must not be created before the code'); },
    buildLoginSuccessResponse: () => new Response(JSON.stringify({ ok: true, redirect: '/agentsam' })),
  };
  const call = (path, body, method = 'POST', secret = 'secret', native = false) => handleIdentityWorkerRequest(
    new Request(`https://portal.test${path}`, {
      method, body: body ? JSON.stringify(body) : undefined,
      headers: { 'content-type': 'application/json', origin: 'https://portal.test', 'cf-connecting-ip': '203.0.113.7', 'user-agent': 'TestBrowser/1.0', ...(native ? { 'x-agentsam-native-client': '1' } : {}) },
    }),
    { DB: db, IDENTITY_RECOVERY_HMAC_SECRET: secret },
    { adapter, identity, appPaths: { dashboard: '/agentsam', security: '/admin/settings/general?view=account' },
      sendTransactionalEmail: async (message) => { mail.push(message); return { ok: true }; } },
  );
  const codeIn = (message) => message.text.match(/^\d{6}$/m)?.[0] ?? message.text.match(/\b\d{6}\b/)[0];

  await call('/api/account/two-factor/request', {});
  assert.equal((await call('/api/account/two-factor/confirm', { code: codeIn(mail.at(-1)) })).status, 200);
  const enabled = mail.at(-1);
  assert.match(enabled.text, /Two-factor authentication/);
  assert.match(enabled.text, /Download and store your backup codes: https:\/\/portal\.test\/admin\/settings\/general\?view=account/);
  assert.match(enabled.text, /User: guest@example\.test/);
  assert.match(enabled.text, /IP address: 203\.0\.113\.7/);
  assert.match(enabled.text, /User agent: TestBrowser\/1\.0/);
  assert.match(enabled.text, /Go to the dashboard: https:\/\/portal\.test\/agentsam/);

  assert.equal((await call('/api/auth/login', { email: user.email, password: 'correct horse battery staple' }, 'POST', '')).status, 503);
  assert.equal(sessions.length, 0);
  const login = await (await call('/api/auth/login', { email: user.email, password: 'correct horse battery staple' })).json();
  assert.equal(login.mfa_required, true);
  assert.equal(sessions.length, 0);
  const code = codeIn(mail.at(-1));
  assert.equal((await call('/api/auth/two-factor', { challenge: login.challenge, code: code === '000000' ? '000001' : '000000' })).status, 400);
  assert.equal((await call('/api/auth/two-factor', { challenge: login.challenge, code })).status, 200);
  assert.equal(sessions.length, 1);
  assert.equal((await call('/api/auth/two-factor', { challenge: login.challenge, code })).status, 400);

  const native = await (await call('/api/auth/login', { email: user.email, password: 'correct horse battery staple' }, 'POST', 'secret', true)).json();
  assert.equal(native.mfa_required, true);
  assert.equal(native.session_id, undefined);
  const nativeCode = codeIn(mail.at(-1));
  const nativeSession = await (await call('/api/auth/two-factor', { challenge: native.challenge, code: nativeCode }, 'POST', 'secret', true)).json();
  assert.equal(nativeSession.session_id, 'sess_1');
  assert.equal(sessions.length, 2);
  assert.equal(sessions.at(-1).type, 'desktop');

  const stale = await (await call('/api/auth/login', { email: user.email, password: 'correct horse battery staple' })).json();
  const staleCode = codeIn(mail.at(-1));
  assert.equal((await call('/api/account/two-factor/disable', { current_password: 'wrong' })).status, 403);
  assert.equal((await call('/api/account/two-factor/disable', { current_password: 'correct horse battery staple' })).status, 200);
  assert.equal(sqlite.prepare("SELECT mfa_enabled FROM auth_users WHERE id='guest'").get().mfa_enabled, 0);
  assert.equal((await call('/api/auth/two-factor', { challenge: stale.challenge, code: staleCode })).status, 400);
});

test('team list shows pending invitations and only an inviter can revoke one', async () => {
  const { lifecycle, sent } = fixture();
  await lifecycle.createInvitation({ actorId: 'owner', accountId: 'owner', email: 'x@example.test' });
  const team = await lifecycle.listTeam({ actorId: 'owner', accountId: 'owner' });
  assert.equal(team.invitations.length, 1);
  const invitationId = team.invitations[0].id;
  assert.equal((await lifecycle.revokeInvitation({ actorId: 'guest', accountId: 'owner', invitationId })).ok, false);
  assert.equal((await lifecycle.revokeInvitation({ actorId: 'owner', accountId: 'owner', invitationId })).ok, true);
  assert.equal((await lifecycle.acceptInvitation({ userId: 'guest', token: tokenFrom(sent[0]) })).ok, false);
});

test('reminder consent is explicit, per identity, revocable and preserves other metadata', async () => {
  const { lifecycle, sqlite } = fixture();
  sqlite.exec(`UPDATE auth_users SET meta_json='{"other":"keep"}' WHERE id='guest'`);
  assert.equal((await lifecycle.onboardingState('guest')).remindersOptIn, false);
  assert.equal((await lifecycle.setOnboardingReminders('guest', 'true')).ok, false);
  assert.equal((await lifecycle.setOnboardingReminders('guest', true)).remindersOptIn, true);
  assert.equal((await lifecycle.onboardingState('owner')).remindersOptIn, false);
  assert.equal((await lifecycle.onboardingState('guest')).remindersOptIn, true);
  assert.equal(JSON.parse(sqlite.prepare("SELECT meta_json FROM auth_users WHERE id='guest'").get().meta_json).other, 'keep');
  await lifecycle.setOnboardingReminders('guest', false);
  assert.equal((await lifecycle.onboardingState('guest')).remindersOptIn, false);
  sqlite.exec("UPDATE auth_users SET default_account_id='owner' WHERE id='guest'");
  assert.equal((await lifecycle.onboardingState('guest')).accountId, 'guest');
});

test('email two-factor enrollment requires a local password and cannot verify a replaced email', async () => {
  const { lifecycle, sent, sqlite } = fixture();
  assert.equal((await lifecycle.startTwoFactor('guest')).error, 'local_password_required');
  const { saltHex, hashHex } = await hashPassword('correct horse battery staple');
  sqlite.prepare("UPDATE auth_users SET password_hash=?,salt=? WHERE id='guest'").run(hashHex,saltHex);
  assert.equal((await lifecycle.startTwoFactor('guest')).ok, true);
  sqlite.exec("UPDATE auth_users SET email='replacement@example.test' WHERE id='guest'");
  assert.equal((await lifecycle.confirmTwoFactor('guest', sent.at(-1).code)).error, 'code_expired_or_invalid');
  assert.equal(sqlite.prepare("SELECT is_verified,mfa_enabled FROM auth_users WHERE id='guest'").get().is_verified, 0);
});
