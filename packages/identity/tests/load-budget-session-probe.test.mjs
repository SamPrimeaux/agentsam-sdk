/**
 * Load budget, 10k concurrent users: session resolution runs on every
 * authenticated request. It must cost the session row plus at most one
 * schema probe — not one probe per optional column (~11 statements
 * before the row itself, as before).
 */
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import { createIamCompatIdentityAdapter } from '../src/adapters/iam-compat/index.js';

function countingDb(sqlite, stats) {
  return {
    prepare(sql) {
      const bound = (...args) => ({
        first: async () => { stats.push(sql); return sqlite.prepare(sql).get(...args) ?? null; },
        run: async () => { stats.push(sql); sqlite.prepare(sql).run(...args); return { success: true }; },
        all: async () => { stats.push(sql); return { results: sqlite.prepare(sql).all(...args) }; },
      });
      return { bind: (...args) => bound(...args), first: bound().first, run: bound().run, all: bound().all };
    },
  };
}

describe('session resolution statement budget', () => {
  it('getSession costs one schema probe plus the session row, then zero probes', async () => {
    const sqlite = new DatabaseSync(':memory:');
    sqlite.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, status TEXT,
        created_at INTEGER, updated_at INTEGER, last_active_at INTEGER);
      CREATE TABLE auth_users (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, password_hash TEXT,
        salt TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, default_account_id TEXT);
      CREATE TABLE auth_sessions (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT, provider TEXT,
        provider_subject TEXT, display_name TEXT, expires_at INTEGER NOT NULL, revoked_at INTEGER,
        created_at INTEGER NOT NULL, last_active_at INTEGER, type TEXT NOT NULL DEFAULT 'browser',
        account_id TEXT, auth_flow_id TEXT, app_id TEXT, client_id TEXT, device_id_hash TEXT,
        device_name TEXT, platform TEXT, os_version TEXT, app_version TEXT, sdk_version TEXT,
        auth_method TEXT, verified_at INTEGER, revoke_reason TEXT);
      INSERT INTO accounts (id, email, status, created_at, updated_at)
        VALUES ('au_test', 'user123@example.test', 'active', 1, 1);
      INSERT INTO auth_users (id, email, status, created_at, updated_at, default_account_id)
        VALUES ('au_test', 'user123@example.test', 'active', 1, 1, 'au_test');
    `);
    const stats = [];
    const adapter = createIamCompatIdentityAdapter(countingDb(sqlite, stats));
    const session = await adapter.createSession({ userId: 'au_test', email: 'user123@example.test', provider: 'google' });

    stats.length = 0;
    const resolved = await adapter.getSession(session.id);
    assert.equal(resolved.user_id, 'au_test');
    const probes = stats.filter(sql => sql.includes('pragma_table_info'));
    assert.ok(probes.length <= 1, `expected at most 1 schema probe, saw ${probes.length}: ${stats.join(' | ')}`);
    assert.ok(stats.length <= 2, `expected <=2 statements, saw ${stats.length}`);

    // 10k further resolutions in the same isolate: no probes at all.
    stats.length = 0;
    for (let i = 0; i < 10_000; i += 1) await adapter.getSession(session.id);
    assert.equal(stats.filter(sql => sql.includes('pragma_table_info')).length, 0);
    assert.equal(stats.length, 10_000, 'exactly one statement per session resolution');
  });
});
