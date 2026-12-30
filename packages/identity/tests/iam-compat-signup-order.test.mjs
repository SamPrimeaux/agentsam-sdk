import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createIamCompatIdentityAdapter } from '../src/adapters/iam-compat/index.js';

// Hosted schema shape: accounts rows are rejected unless the auth_users row already exists.
const SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'human', email TEXT UNIQUE,
  display_name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at INTEGER, updated_at INTEGER);
CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, display_name TEXT,
  password_hash TEXT NOT NULL, salt TEXT NOT NULL, status TEXT DEFAULT 'active', created_at TEXT, updated_at TEXT,
  default_account_id TEXT REFERENCES accounts(id));
CREATE TABLE account_memberships (account_id TEXT NOT NULL REFERENCES accounts(id), user_id TEXT NOT NULL REFERENCES auth_users(id), role TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER, updated_at INTEGER, PRIMARY KEY(account_id,user_id));
CREATE TRIGGER trg_accounts_requires_auth_user BEFORE INSERT ON accounts
FOR EACH ROW WHEN NEW.type <> 'system'
BEGIN SELECT RAISE(ABORT, 'accounts.id must match an existing auth_users.id')
  WHERE NOT EXISTS (SELECT 1 FROM auth_users WHERE id = NEW.id); END;
`;

function d1(sqlite) {
  const prepare = (sql) => {
    let values = [];
    return {
      bind(...args) { values = args; return this; },
      async first() { return sqlite.prepare(sql).get(...values) ?? null; },
      async all() { return { results: sqlite.prepare(sql).all(...values) }; },
      async run() { return { meta: sqlite.prepare(sql).run(...values) }; },
    };
  };
  return {
    prepare,
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const out = [];
        for (const statement of statements) out.push(await statement.run());
        sqlite.exec('COMMIT');
        return out;
      } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
    },
  };
}

for (const [label, passwordHash, salt] of [['password', 'hash', 'salt'], ['OAuth', null, null]]) {
  test(`${label} signup creates the login and account rows under the account guard trigger`, async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(SCHEMA);
    const adapter = createIamCompatIdentityAdapter(d1(sqlite));
    const user = await adapter.createUser({ email: 'New@Example.com', passwordHash, salt, displayName: 'New' });
    assert.equal(user.email, 'new@example.com');
    assert.equal(user.default_account_id, user.id);
    assert.equal(sqlite.prepare('SELECT role FROM account_memberships WHERE account_id=? AND user_id=?').get(user.id,user.id).role, 'owner');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM accounts WHERE id = ?').get(user.id).n, 1);
  });
}
