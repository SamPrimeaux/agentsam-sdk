import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import {
  createD1PasswordResetService,
  createPasswordResetCodeHasher,
} from '../src/recovery/d1-password-reset.js';

function wrapD1(sqlite) {
  return {
    prepare(sql) {
      return {
        bind(...values) {
          const statement = sqlite.prepare(sql);
          return {
            async first() { return statement.get(...values) ?? null; },
            async all() { return { results: statement.all(...values) }; },
            async run() {
              const result = statement.run(...values);
              return { meta: { changes: Number(result.changes || 0) } };
            },
          };
        },
      };
    },
    async batch(statements) {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

function createDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE auth_users (
      id TEXT PRIMARY KEY NOT NULL,
      password_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      default_account_id TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY NOT NULL,
      user_id TEXT NOT NULL,
      revoked_at TEXT,
      revoke_reason TEXT,
      last_active_at INTEGER
    );
    CREATE TABLE identity_recovery_attempts (
      id TEXT PRIMARY KEY,
      user_id TEXT,
      email TEXT NOT NULL,
      channel TEXT NOT NULL,
      purpose TEXT NOT NULL,
      code_hash TEXT,
      status TEXT NOT NULL DEFAULT 'pending',
      attempt_count INTEGER NOT NULL DEFAULT 0,
      expires_at INTEGER,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE UNIQUE INDEX idx_recovery_one_pending
      ON identity_recovery_attempts(lower(email), channel, purpose) WHERE status='pending';
    INSERT INTO accounts (id, status, updated_at) VALUES ('acct_1', 'active', unixepoch());
    INSERT INTO auth_users (id, password_hash, salt, status, default_account_id)
      VALUES ('user_1', 'oauth', 'oauth', 'active', 'acct_1');
    INSERT INTO auth_sessions (id, user_id) VALUES ('session_1', 'user_1');
  `);
  return { sqlite, db: wrapD1(sqlite) };
}

function testCodeHasher() {
  return async ({ email, attemptId, code }) => createHash('sha256')
    .update(`test-only:${attemptId}:${email}:${code}`)
    .digest('hex');
}

describe('D1 password recovery', () => {
  it('stores only a code hash, changes password atomically, and revokes sessions', async () => {
    const { sqlite, db } = createDb();
    let emailed;
    const service = createD1PasswordResetService({
      db,
      findEligibleUser: async (email) => email === 'user@example.test'
        ? { id: 'user_1', accountId: 'acct_1', email, name: 'User' }
        : null,
      hashPassword: async () => ({ hashHex: 'new-password-hash', saltHex: 'new-password-salt' }),
      hashCode: testCodeHasher(),
      sendResetEmail: async (args) => { emailed = args; },
    });

    assert.deepEqual(await service.requestReset({ email: 'USER@example.test' }), { ok: true });
    assert.match(emailed.code, /^\d{6}$/);
    const attempt = sqlite.prepare('SELECT * FROM identity_recovery_attempts').get();
    assert.equal(attempt.status, 'pending');
    assert.notEqual(attempt.code_hash, emailed.code);

    const bad = await service.confirmReset({
      email: 'user@example.test', code: '000000',
      password: 'new-recovery-password', confirmPassword: 'new-recovery-password',
    });
    assert.equal(bad.ok, false);
    assert.equal(sqlite.prepare('SELECT attempt_count FROM identity_recovery_attempts').get().attempt_count, 1);

    const confirmed = await service.confirmReset({
      email: 'user@example.test', code: emailed.code,
      password: 'new-recovery-password', confirmPassword: 'new-recovery-password',
    });
    assert.deepEqual(confirmed, { ok: true });
    const updatedUser = sqlite.prepare('SELECT password_hash, salt FROM auth_users WHERE id=?').get('user_1');
    assert.equal(updatedUser.password_hash, 'new-password-hash');
    assert.equal(updatedUser.salt, 'new-password-salt');
    assert.equal(sqlite.prepare('SELECT status FROM identity_recovery_attempts').get().status, 'consumed');
    assert.equal(sqlite.prepare('SELECT revoke_reason FROM auth_sessions WHERE id=?').get('session_1').revoke_reason, 'password_reset');
    assert.equal((await service.confirmReset({
      email: 'user@example.test', code: emailed.code,
      password: 'new-recovery-password', confirmPassword: 'new-recovery-password',
    })).ok, false, 'the same recovery code cannot be reused');
    sqlite.close();
  });

  it('does not disclose unknown accounts and locks a code after the attempt limit', async () => {
    const { sqlite, db } = createDb();
    let emailed;
    const service = createD1PasswordResetService({
      db,
      findEligibleUser: async (email) => email === 'user@example.test'
        ? { id: 'user_1', accountId: 'acct_1', email, name: 'User' }
        : null,
      hashPassword: async () => ({ hashHex: 'hash', saltHex: 'salt' }),
      hashCode: testCodeHasher(),
      sendResetEmail: async (args) => { emailed = args; },
      maxAttempts: 2,
    });
    assert.deepEqual(await service.requestReset({ email: 'missing@example.test' }), { ok: true });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS count FROM identity_recovery_attempts').get().count, 0);

    await service.requestReset({ email: 'user@example.test' });
    const first = await service.confirmReset({
      email: 'user@example.test', code: '000000', password: 'recovery-fixture-password', confirmPassword: 'recovery-fixture-password',
    });
    assert.equal(first.status, 400);
    const second = await service.confirmReset({
      email: 'user@example.test', code: '000000', password: 'recovery-fixture-password', confirmPassword: 'recovery-fixture-password',
    });
    assert.equal(second.status, 429);
    assert.equal(sqlite.prepare('SELECT status FROM identity_recovery_attempts').get().status, 'locked');
    sqlite.close();
  });

  it('derives a purpose-specific keyed code hash', async () => {
    const hash = await createPasswordResetCodeHasher('test-root-secret');
    const first = await hash({ email: 'user@example.test', attemptId: 'attempt_1', code: '123456' });
    const second = await hash({ email: 'user@example.test', attemptId: 'attempt_2', code: '123456' });
    assert.match(first, /^[a-f0-9]{64}$/);
    assert.notEqual(first, second);
  });
});
