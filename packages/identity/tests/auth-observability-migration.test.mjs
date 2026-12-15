import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migrations = new URL('../../../migrations/d1/', import.meta.url);
const apply = (db, file) => db.exec(readFileSync(new URL(file, migrations), 'utf8'));

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

test('auth observability migration replaces tenant ownership and backfills account ownership', () => {
  const db = new DatabaseSync(':memory:');
  apply(db, '0013_identity_oauth_states.sql');
  apply(db, '0014_auth_event_log.sql');
  apply(db, '0015_identity_oauth_state_app_id.sql');
  apply(db, '0017_identity_native_oauth.sql');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
    CREATE TABLE auth_users (
      id TEXT PRIMARY KEY, email TEXT, display_name TEXT, password_hash TEXT, salt TEXT,
      status TEXT, default_account_id TEXT, created_at INTEGER, updated_at INTEGER
    );
    CREATE TABLE auth_sessions (
      id TEXT PRIMARY KEY, user_id TEXT NOT NULL, email TEXT, provider TEXT, provider_subject TEXT,
      display_name TEXT, expires_at TEXT NOT NULL, created_at TEXT, last_active_at INTEGER,
      revoked_at TEXT, type TEXT NOT NULL DEFAULT 'browser'
    );
    INSERT INTO accounts (id,status) VALUES ('acct_primary','active');
    INSERT INTO auth_users (id,email,status,default_account_id) VALUES ('usr_1','owner@example.test','active','acct_primary');
    INSERT INTO auth_sessions (id,user_id,expires_at,type) VALUES ('sess_1','usr_1','2099-01-01T00:00:00.000Z','browser');
    INSERT INTO auth_event_log (id,tenant_id,user_id,event_type,status,provider,metadata_json)
      VALUES ('evt_1','tenant_legacy_1','usr_1','login','ok','google','{}');
  `);

  apply(db, '0036_identity_auth_observability.sql');

  const eventColumns = columns(db, 'auth_event_log');
  assert.ok(eventColumns.includes('account_id'));
  assert.ok(eventColumns.includes('legacy_tenant_id'));
  assert.ok(!eventColumns.includes('tenant_id'));
  const event = db.prepare(`SELECT * FROM auth_event_log WHERE id='evt_1'`).get();
  assert.equal(event.account_id, 'acct_primary');
  assert.equal(event.legacy_tenant_id, 'tenant_legacy_1');

  const sessionColumns = columns(db, 'auth_sessions');
  for (const name of ['account_id','auth_flow_id','client_id','device_id_hash','app_version','sdk_version','verified_at']) {
    assert.ok(sessionColumns.includes(name), `auth_sessions missing ${name}`);
  }
  assert.equal(db.prepare(`SELECT account_id FROM auth_sessions WHERE id='sess_1'`).get().account_id, 'acct_primary');

  const oauthColumns = columns(db, 'identity_oauth_states');
  for (const name of ['flow_id','client_id','device_id_hash','app_version','sdk_version','auth_method']) {
    assert.ok(oauthColumns.includes(name), `identity_oauth_states missing ${name}`);
  }
  assert.ok(columns(db, 'identity_native_handoffs').includes('flow_id'));
  const indexes = db.prepare(`SELECT name FROM sqlite_master WHERE type='index'`).all().map((row) => row.name);
  assert.ok(indexes.includes('idx_auth_event_log_account_created'));
  assert.ok(indexes.includes('idx_auth_event_log_flow_created'));
  db.close();
});


test('hosted Worker migration mirrors the portable D1 migration exactly', () => {
  const portable = readFileSync(new URL('0036_identity_auth_observability.sql', migrations), 'utf8');
  const hosted = readFileSync(
    new URL('../../../apps/local-studio/backend/migrations/1470_identity_auth_observability.sql', import.meta.url),
    'utf8',
  );
  assert.equal(hosted, portable);
});
