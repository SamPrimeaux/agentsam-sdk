import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { applyPortableIdentityMigrations, PORTABLE_IDENTITY_MIGRATIONS_DIR, resolveIdentitySchemaPack } from '../migrations/apply-portable.js';

const cols = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

test('manifest lists 010 and every oauth-server table including grants', () => {
  const { manifest } = resolveIdentitySchemaPack();
  assert.ok(manifest.sql.files['identity.oauth-server'].includes('010_identity_oauth_authorization_binding.sql'));
  assert.ok(manifest.tables['identity.oauth-server'].includes('identity_oauth_grants'));
  for (const f of manifest.sql.files['identity.oauth-server']) {
    assert.ok(fs.existsSync(path.join(PORTABLE_IDENTITY_MIGRATIONS_DIR, f)), f);
  }
});

test('fresh oauth-server install binds account and resource, registration method lives on the client only', async () => {
  const db = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  for (const t of ['identity_oauth_authorization_codes', 'identity_oauth_access_tokens', 'identity_oauth_refresh_tokens', 'identity_oauth_grants']) {
    assert.ok(cols(db, t).includes('account_id'), `${t}.account_id`);
    assert.ok(cols(db, t).includes('resource_id'), `${t}.resource_id`);
    assert.ok(!cols(db, t).includes('registration_method'), `${t} must not duplicate registration method`);
  }
  assert.ok(cols(db, 'identity_oauth_clients').includes('registration_method'));
  assert.deepEqual(cols(db, 'identity_oauth_authorization_codes').filter((c) => ['nonce', 'auth_time'].includes(c)).sort(), ['auth_time', 'nonce']);
  assert.ok(!cols(db, 'identity_oauth_access_tokens').includes('nonce'));
  assert.equal(db.prepare(`SELECT value FROM identity_schema_meta WHERE key='pack_oauth_server'`).get().value, '2');
});

test('registration method is constrained and defaults to static', async () => {
  const db = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  db.prepare(`INSERT INTO identity_oauth_clients (id,client_id,name,created_at,updated_at) VALUES ('c1','pub1','n',1,1)`).run();
  assert.equal(db.prepare(`SELECT registration_method m FROM identity_oauth_clients`).get().m, 'static');
  assert.throws(() => db.prepare(`INSERT INTO identity_oauth_clients (id,client_id,name,registration_method,created_at,updated_at) VALUES ('c2','pub2','n','bogus',1,1)`).run(), /CHECK/);
  for (const [i, m] of ['dcr', 'cimd'].entries()) {
    db.prepare(`INSERT INTO identity_oauth_clients (id,client_id,name,registration_method,created_at,updated_at) VALUES (?,?,?,?,1,1)`).run(`x${i}`, `p${i}`, 'n', m);
  }
});

test('upgrade keeps pre-existing rows intact and NULL-bound (nothing is manufactured)', async () => {
  const db = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  // Rebuild the pre-010 shape of one table by hand: apply everything except 010, insert, then apply 010.
  const old = new DatabaseSync(':memory:');
  for (const f of ['001_identity_core.sql', '002_identity_oauth_client.sql', '005_identity_company_native.sql', '006_identity_account_security.sql', '007_identity_session_revoke_reason.sql', '008_identity_accounts.sql', '009_identity_scope.sql', '003_identity_oauth_server.sql', '004_identity_oauth_consent_catalog.sql']) {
    old.exec(fs.readFileSync(path.join(PORTABLE_IDENTITY_MIGRATIONS_DIR, f), 'utf8'));
  }
  old.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES ('u1','a@example.test',1,1)`).run();
  old.prepare(`INSERT INTO identity_oauth_access_tokens (token_hash,client_id,user_id,expires_at,created_at) VALUES ('h','c','u1',99,1)`).run();
  old.exec(fs.readFileSync(path.join(PORTABLE_IDENTITY_MIGRATIONS_DIR, '010_identity_oauth_authorization_binding.sql'), 'utf8'));
  const row = old.prepare(`SELECT * FROM identity_oauth_access_tokens`).get();
  assert.equal(row.token_hash, 'h');
  assert.equal(row.account_id, null);
  assert.equal(row.resource_id, null);
  assert.deepEqual(old.prepare('PRAGMA foreign_key_check').all(), []);
  assert.equal(old.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  assert.throws(() => old.exec(fs.readFileSync(path.join(PORTABLE_IDENTITY_MIGRATIONS_DIR, '010_identity_oauth_authorization_binding.sql'), 'utf8')), /duplicate column/);
});

test('oauth server cannot be installed without the account mirror', async () => {
  await assert.rejects(applyPortableIdentityMigrations(new DatabaseSync(':memory:'), { includeOAuthServer: true, includeAccountMirror: false }), /identity_oauth_server_requires_account_mirror/);
});

test('package runner: reapplying the full pack is safe and idempotent', async () => {
  const db = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  db.prepare(`INSERT INTO identity_oauth_clients (id,client_id,name,registration_method,created_at,updated_at) VALUES ('c','pub','n','dcr',1,1)`).run();
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  assert.equal(db.prepare(`SELECT registration_method m FROM identity_oauth_clients WHERE id='c'`).get().m, 'dcr');
  assert.equal(cols(db, 'identity_oauth_access_tokens').filter((c) => c === 'account_id').length, 1);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});

test('package runner: finishes a partially applied 010 without losing rows', async () => {
  const db = new DatabaseSync(':memory:');
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  // Simulate an interrupted upgrade: drop two of the new columns/indexes from the finished shape.
  db.exec('DROP INDEX idx_identity_oauth_access_tokens_resource');
  db.exec('ALTER TABLE identity_oauth_access_tokens DROP COLUMN resource_id');
  db.exec('ALTER TABLE identity_oauth_grants DROP COLUMN resource_id');
  db.prepare(`INSERT INTO identity_users (id,email,created_at,updated_at) VALUES ('u','a@example.test',1,1)`).run();
  db.prepare(`INSERT INTO identity_oauth_access_tokens (token_hash,client_id,user_id,expires_at,created_at) VALUES ('h','c','u',9,1)`).run();
  await applyPortableIdentityMigrations(db, { includeOAuthServer: true });
  for (const t of ['identity_oauth_access_tokens', 'identity_oauth_grants']) assert.ok(cols(db, t).includes('resource_id'), t);
  const row = db.prepare(`SELECT token_hash, account_id, resource_id FROM identity_oauth_access_tokens`).get();
  assert.deepEqual({ ...row }, { token_hash: 'h', account_id: null, resource_id: null });
  assert.ok(db.prepare(`SELECT 1 FROM sqlite_master WHERE name='idx_identity_oauth_access_tokens_resource'`).get());
});

// Minimal asynchronous D1-shaped binding over node:sqlite: every call resolves on a later tick,
// exec() takes ONE statement, and the log records the order work actually ran.
function asyncD1(sqlite, { failOn } = {}) {
  const log = [];
  const tick = () => new Promise((r) => setTimeout(r, 1));
  const run = async (sql) => {
    await tick();
    if (failOn && failOn.test(sql)) throw new Error('d1_forced_failure');
    log.push(sql.trim().split(/\s+/).slice(0, 3).join(' '));
    sqlite.exec(sql);
  };
  return {
    log,
    prepare: (sql) => ({ run: () => run(sql), bind() { return this; } }),
    exec: (sql) => { if (/;\s*\S/.test(sql.trim())) return Promise.reject(new Error('d1_exec_single_statement_only')); return run(sql); },
    batch: async (stmts) => { for (const s of stmts) await s.run(); },
  };
}

test('async D1 binding: pack applies in order, statement by statement', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const d1 = asyncD1(sqlite);
  await applyPortableIdentityMigrations(d1, { includeOAuthServer: true });
  assert.ok(cols(sqlite, 'identity_oauth_access_tokens').includes('resource_id'));
  const iCore = d1.log.findIndex((l) => /identity_users|CREATE TABLE IF NOT EXISTS identity_schema_meta/.test(l));
  const i010 = d1.log.findIndex((l) => l === 'ALTER TABLE identity_oauth_clients');
  assert.ok(iCore >= 0 && i010 > iCore, 'core before 010');
});

test('async D1 binding: a rejected statement rejects the runner and stops later files', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const d1 = asyncD1(sqlite, { failOn: /registered_scope/ });
  await assert.rejects(applyPortableIdentityMigrations(d1, { includeOAuthServer: true }), /d1_forced_failure/);
  assert.equal(sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE name='idx_identity_oauth_clients_method'`).get(), undefined);
});

test('async D1 binding: reapplying an applied or interrupted 010 converges', async () => {
  const sqlite = new DatabaseSync(':memory:');
  const d1 = asyncD1(sqlite);
  await applyPortableIdentityMigrations(d1, { includeOAuthServer: true });
  await applyPortableIdentityMigrations(d1, { includeOAuthServer: true });
  sqlite.exec('DROP INDEX idx_identity_oauth_grants_account_client');
  sqlite.exec('ALTER TABLE identity_oauth_refresh_tokens DROP COLUMN resource_id');
  await applyPortableIdentityMigrations(d1, { includeOAuthServer: true });
  assert.ok(cols(sqlite, 'identity_oauth_refresh_tokens').includes('resource_id'));
  assert.ok(sqlite.prepare(`SELECT 1 FROM sqlite_master WHERE name='idx_identity_oauth_grants_account_client'`).get());
});

test('exec-only async target: exec is awaited and its rejection is not swallowed', async () => {
  const target = { exec: () => new Promise((_, rej) => setTimeout(() => rej(new Error('async_exec_failed')), 1)) };
  await assert.rejects(applyPortableIdentityMigrations(target, {}), /async_exec_failed/);
});
