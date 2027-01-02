import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { createCloudflareEmailAdapter } from '../../agentsam-communications/src/adapters.js';
import { hashPassword } from '../src/core/password-crypto.js';
import { createD1PasswordResetService } from '../src/recovery/d1-password-reset.js';
import { test } from 'node:test';
import { createIamCompatIdentityAdapter } from '../src/adapters/iam-compat/index.js';
import { createIdentityService } from '../src/server/identity-service.js';
import { handleIdentityWorkerRequest } from '../src/server/worker-router.js';
import { IDENTITY_ROUTE_IDS } from '../src/contracts/route-ids.js';
import { createRouteRegistry, defineRouteProjection } from '../src/contracts/route-projection.js';

// Hosted D1 ownership constraints, including the trigger from migration 1460.
// No production data; real SQLite foreign keys and transactional D1-style batch.
function boot() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts (id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'human', email TEXT UNIQUE, display_name TEXT NOT NULL, password_hash TEXT, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT, password_hash TEXT NOT NULL, salt TEXT NOT NULL, account_type TEXT NOT NULL DEFAULT 'human' CHECK(account_type IN ('human','agent')), status TEXT DEFAULT 'active', created_at TEXT, updated_at TEXT, default_account_id TEXT REFERENCES accounts(id));
    CREATE TABLE account_memberships (account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE, user_id TEXT NOT NULL REFERENCES auth_users(id) ON DELETE CASCADE, role TEXT NOT NULL DEFAULT 'member', status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()), PRIMARY KEY(account_id,user_id));
    CREATE TRIGGER trg_accounts_requires_auth_user BEFORE INSERT ON accounts FOR EACH ROW WHEN NEW.id IS NOT NULL AND NEW.type <> 'system' BEGIN SELECT RAISE(ABORT, 'accounts.id must match an existing auth_users.id') WHERE NOT EXISTS (SELECT 1 FROM auth_users WHERE id=NEW.id); END;
    CREATE TABLE account_identities (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), provider TEXT NOT NULL, provider_subject TEXT NOT NULL, email TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, UNIQUE(provider,provider_subject));
    CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES auth_users(id), account_id TEXT REFERENCES accounts(id), expires_at TEXT NOT NULL, created_at TEXT NOT NULL, revoked_at TEXT, last_active_at INTEGER, revoke_reason TEXT, type TEXT NOT NULL DEFAULT 'browser');
    CREATE TABLE identity_recovery_attempts (id TEXT PRIMARY KEY, user_id TEXT, email TEXT NOT NULL, channel TEXT NOT NULL, purpose TEXT NOT NULL, code_hash TEXT, status TEXT NOT NULL DEFAULT 'pending', attempt_count INTEGER NOT NULL DEFAULT 0, expires_at INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()));
    CREATE UNIQUE INDEX idx_recovery_one_pending ON identity_recovery_attempts(lower(email),channel,purpose) WHERE status='pending';`);
  const db = {
    prepare(sql) {
      const bind = (...args) => ({
        first: async () => sqlite.prepare(sql).get(...args) ?? null,
        all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
        run: async () => sqlite.prepare(sql).run(...args),
      });
      return { ...bind(), bind };
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (err) { sqlite.exec('ROLLBACK'); throw err; }
    },
  };
  const adapter = createIamCompatIdentityAdapter(db);
  const app = { id: 'hosted-onboarding-test' };
  const routeRegistry = createRouteRegistry([defineRouteProjection({ appId: app.id, routes: {
    [IDENTITY_ROUTE_IDS.LOGIN]: '/auth/login', [IDENTITY_ROUTE_IDS.RECOVERY]: '/auth/reset',
    [IDENTITY_ROUTE_IDS.APP_AUTHENTICATED]: '/agentsam', [IDENTITY_ROUTE_IDS.OAUTH_CALLBACK]: '/api/oauth/:provider/callback',
  } })]);
  return { sqlite, db, adapter, app, routeRegistry, identity: createIdentityService({ adapter, app, routeRegistry }) };
}

function assertOwner(sqlite, userId, accountId) {
  const row = sqlite.prepare(`SELECT a.id, m.role FROM auth_users u JOIN accounts a ON a.id=u.default_account_id AND a.status='active' JOIN account_memberships m ON m.account_id=a.id AND m.user_id=u.id AND m.status='active' WHERE u.id=?`).get(userId);
  assert.equal(row?.id, accountId, 'new principal resolves an active canonical account');
  assert.equal(row?.role, 'owner');
}

test('hosted password and first-time OAuth provisioning produce separate usable account owners', async () => {
  const { sqlite, identity } = boot();
  const email = await identity.signup({ email: 'new-password@example.test', password: 'strong-test-password' });
  assert.equal(email.ok, true);
  assertOwner(sqlite, email.user.id, email.accountId);
  const google = await identity.provisionOAuthUser({ provider: 'google', providerSubject: 'fixture-new-google-subject', email: 'new-google@example.test', displayName: 'New Google User' });
  assert.equal(google.ok, true);
  assertOwner(sqlite, google.authUserId, google.accountId);
  assert.notEqual(email.accountId, google.accountId);
  assert.equal(sqlite.prepare('SELECT count(*) AS n FROM account_memberships WHERE user_id=? AND account_id=?').get(google.authUserId, email.accountId).n, 0);
  assert.equal(sqlite.prepare('SELECT account_id FROM auth_sessions WHERE id=?').get(email.sessionId).account_id, email.accountId);
  assert.equal(sqlite.prepare('SELECT account_id FROM auth_sessions WHERE id=?').get(google.sessionId).account_id, google.accountId);
});

test('a failed owner-membership insert cannot leave a principal or account behind', async () => {
  const { sqlite, adapter } = boot();
  sqlite.exec(`CREATE TRIGGER reject_membership BEFORE INSERT ON account_memberships BEGIN SELECT RAISE(ABORT, 'membership unavailable'); END;`);
  await assert.rejects(adapter.createUser({ email: 'failed@example.test', passwordHash: 'hash', salt: 'salt', displayName: 'Failed' }), /membership unavailable/);
  for (const table of ['auth_users', 'accounts', 'account_memberships']) assert.equal(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
});

test('hosted signup HTTP endpoint returns a session for an account with owner authority', async () => {
  const { db, sqlite, adapter, identity, app, routeRegistry } = boot();
  const response = await handleIdentityWorkerRequest(new Request('https://studio.test/api/auth/signup', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'http-signup@example.test', password: 'strong-test-password', accountType: 'agent', account_type: 'agent', type: 'system' }),
  }), { DB: db }, { adapter, identity, app, routeRegistry });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  const cookie = response.headers.get('set-cookie');
  assert.ok(cookie, 'signup delivers a browser session');
  const user = sqlite.prepare('SELECT id, default_account_id FROM auth_users WHERE email=?').get('http-signup@example.test');
  assertOwner(sqlite, user.id, user.default_account_id);
  assert.equal(sqlite.prepare('SELECT account_type FROM auth_users WHERE id=?').get(user.id).account_type, 'human');
  assert.equal(sqlite.prepare('SELECT type FROM accounts WHERE id=?').get(user.default_account_id).type, 'human');
});

test('hosted login and verified recovery use only the principal hash, never a stale account copy', async () => {
  const { sqlite, db, adapter, identity, app, routeRegistry } = boot();
  const email = 'recover@example.test';
  const oldPassword = 'original-test-password';
  const nextPassword = 'replacement-test-password';
  const registered = await identity.signup({ email, password: oldPassword });
  assert.equal(registered.ok, true);
  const stale = await hashPassword('obsolete-account-password');
  sqlite.prepare('UPDATE accounts SET password_hash=? WHERE id=?').run(stale.hashHex, registered.accountId);
  const call = (route, body) => handleIdentityWorkerRequest(new Request(`https://studio.test${route}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { DB: db }, { adapter, identity, app, routeRegistry, passwordReset });
  let emailed;
  const passwordReset = createD1PasswordResetService({
    db, hashPassword,
    hashCode: async ({ email, attemptId, code }) => createHash('sha256').update(`fixture:${email}:${attemptId}:${code}`).digest('hex'),
    findEligibleUser: async (email) => {
      const u = await adapter.findUserByEmail(email);
      return u?.status === 'active' && u.account_status === 'active' ? { id: u.id, email: u.email, accountId: u.default_account_id } : null;
    },
    sendResetEmail: async ({ code }) => { emailed = code; },
  });
  assert.equal((await call('/api/auth/login', { email, password: oldPassword })).status, 200);
  assert.equal((await call('/api/auth/login', { email, password: 'obsolete-account-password' })).status, 401);
  assert.equal((await call('/api/auth/password-reset/request', { email })).status, 200);
  assert.match(emailed, /^\d{6}$/);
  const reset = await call('/api/auth/password-reset/confirm', { email, code: emailed, password: nextPassword, confirm_password: nextPassword });
  assert.equal(reset.status, 200);
  assert.equal((await call('/api/auth/login', { email, password: oldPassword })).status, 401);
  assert.equal((await call('/api/auth/login', { email, password: nextPassword })).status, 200);
  assert.equal(sqlite.prepare('SELECT revoke_reason FROM auth_sessions WHERE id=?').get(registered.sessionId).revoke_reason, 'password_reset');
  assertOwner(sqlite, registered.user.id, registered.accountId);
});

test('hosted signup rejects bad password length before creating any account or session', async () => {
  const { db, sqlite, adapter, identity, app, routeRegistry } = boot();
  for (const [password, error] of [['x', 'password_too_short'], ['x'.repeat(14), 'password_too_short'], ['x'.repeat(129), 'password_too_long'], [1234567890123456, 'password_required']]) {
    const res = await handleIdentityWorkerRequest(new Request('https://studio.test/api/auth/signup', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'invalid@example.test', password }),
    }), { DB: db }, { adapter, identity, app, routeRegistry });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, error);
  }
  for (const table of ['accounts', 'auth_users', 'account_memberships', 'auth_sessions']) {
    assert.equal(sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n, 0);
  }
});
test('existing short password can still authenticate', async () => {
  const { identity, adapter } = boot();
  const { saltHex, hashHex } = await hashPassword('short');
  await adapter.createUser({ email: 'legacy@example.test', passwordHash: hashHex, salt: saltHex });
  assert.equal((await identity.loginWithPassword({ email: 'legacy@example.test', password: 'short' })).ok, true);
});

test('hosted recovery delivers the code and completion notice through the Cloudflare adapter without Resend', async () => {
  const { db, sqlite, adapter, identity, app, routeRegistry } = boot();
  const email = 'cloudflare-reset@example.test';
  await identity.signup({ email, password: 'original-test-password' });
  const outbound = [];
  const company = { name: 'AgentSam Test', supportEmail: 'support@example.test' };
  const mailAdapter = createCloudflareEmailAdapter({ sendEmail: async ({ message }) => {
    outbound.push(message);
    return { messageId: 'fixture-message-' + outbound.length };
  } });
  const brandedAdapter = { ...adapter, getCompanyByHost: async () => company, getDefaultCompany: async () => company };
  const call = (path, body) => handleIdentityWorkerRequest(new Request('https://studio.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { DB: db, IDENTITY_RECOVERY_HMAC_SECRET: 'test-only-recovery-secret' }, {
    adapter: brandedAdapter, identity, app, routeRegistry,
    resolveCredential: async () => { throw new Error('must not resolve a Resend key'); },
    sendTransactionalEmail: (message) => mailAdapter.send({ message }),
  });
  assert.equal((await call('/api/auth/password-reset/request', { email })).status, 200);
  assert.equal(outbound.length, 1);
  const code = outbound[0].text.match(/\b\d{6}\b/)[0];
  assert.ok(outbound[0].html.includes(code));
  assert.equal(outbound[0].from, company.supportEmail);
  assert.equal(outbound[0].to, email);
  const recovery = sqlite.prepare('SELECT code_hash FROM identity_recovery_attempts').get();
  assert.notEqual(recovery.code_hash, code);
  assert.equal((await call('/api/auth/password-reset/confirm', { email, code, password: 'replacement-test-password' })).status, 200);
  assert.equal(outbound.length, 2);
  assert.match(outbound[1].subject, /password was changed/);
  assert.ok(!outbound[1].text.includes(code));
  assert.equal((await call('/api/auth/login', { email, password: 'replacement-test-password' })).status, 200);
});

test('Cloudflare transport failures never fall through to Resend, and completion notice failure cannot undo reset', async () => {
  const { db, adapter, identity, app, routeRegistry } = boot();
  const email = 'email-failure@example.test';
  await identity.signup({ email, password: 'original-test-password' });
  const company = { name: 'AgentSam Test', supportEmail: 'support@example.test' };
  const brandedAdapter = { ...adapter, getCompanyByHost: async () => company, getDefaultCompany: async () => company };
  let fail = true;
  let code;
  let legacyResolutions = 0;
  const call = (path, body) => handleIdentityWorkerRequest(new Request('https://studio.test' + path, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }), { DB: db, IDENTITY_RECOVERY_HMAC_SECRET: 'test-only-recovery-secret' }, {
    adapter: brandedAdapter, identity, app, routeRegistry,
    resolveCredential: async () => { legacyResolutions++; return { value: 'not-used' }; },
    sendTransactionalEmail: async (message) => {
      if (fail) return { ok: false };
      code = message.text.match(/\b\d{6}\b/)?.[0] || code;
      return { ok: true };
    },
  });
  assert.equal((await call('/api/auth/password-reset/request', { email })).status, 503);
  assert.equal(legacyResolutions, 0);
  fail = false;
  assert.equal((await call('/api/auth/password-reset/request', { email })).status, 200);
  assert.ok(code);
  fail = true;
  assert.equal((await call('/api/auth/password-reset/confirm', { email, code, password: 'replacement-test-password' })).status, 200);
  assert.equal((await call('/api/auth/login', { email, password: 'replacement-test-password' })).status, 200);
  assert.equal(legacyResolutions, 0);
});
