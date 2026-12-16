import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migration = readFileSync(new URL('../migrations/1473_agentsam_hook_invocation_idempotency.sql', import.meta.url), 'utf8');
const portableMigration = readFileSync(new URL('../../../../migrations/d1/0037_agentsam_hook_invocation_idempotency.sql', import.meta.url), 'utf8');

function fixture({ duplicate = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    CREATE TABLE agentsam_hook(id TEXT PRIMARY KEY, account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE);
    CREATE TABLE agentsam_hook_execution(
      id TEXT PRIMARY KEY,
      account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      hook_id TEXT NOT NULL REFERENCES agentsam_hook(id) ON DELETE CASCADE,
      invocation_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('success','fail','timeout','skipped')),
      receipt_status TEXT CHECK(receipt_status IN ('queued','running','completed','failed','cancelled')),
      ran_at_unix INTEGER,
      created_at_unix INTEGER
    );
    INSERT INTO accounts(id) VALUES ('acct_a'),('acct_b');
    INSERT INTO agentsam_hook(id,account_id) VALUES ('hook_a','acct_a'),('hook_b','acct_b');
    INSERT INTO agentsam_hook_execution(id,account_id,hook_id,invocation_id,status,receipt_status,ran_at_unix,created_at_unix)
      VALUES ('exec_completed','acct_a','hook_a','event_completed','success','completed',1797384000,1797384000),
             ('exec_failed','acct_a','hook_a','event_failed','fail','failed',1797384100,1797384100),
             ('exec_running','acct_a','hook_a','event_running','success','running',1797384200,1797384200),
             ('exec_cancelled','acct_a','hook_a','event_cancelled','skipped','cancelled',1797384300,1797384300);
  `);
  if (duplicate) db.exec("INSERT INTO agentsam_hook_execution(id,account_id,hook_id,invocation_id,status,receipt_status) VALUES ('exec_duplicate','acct_a','hook_a','event_completed','success','completed')");
  return db;
}

test('Local Studio and portable D1 idempotency migrations are identical', () => {
  assert.equal(portableMigration.replace(/^-- agentsam-engine: d1\n/, '').trim(), migration.trim());
});

test('migration backfills historical receipts into durable claims and installs unique invocation constraints', () => {
  const db = fixture();
  db.exec(migration);
  const claims = db.prepare(`SELECT account_id,hook_id,invocation_id,execution_id,status,started_at_unix,completed_at_unix
    FROM agentsam_hook_invocation_claims ORDER BY invocation_id`).all();
  assert.deepEqual(claims.map(row => [row.invocation_id,row.execution_id,row.status]), [
    ['event_cancelled','exec_cancelled','cancelled'],
    ['event_completed','exec_completed','completed'],
    ['event_failed','exec_failed','failed'],
    ['event_running','exec_running','running'],
  ]);
  assert.equal(claims.find(row => row.invocation_id === 'event_running').completed_at_unix, null);
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_agentsam_hook_execution_invocation_unique'").get());
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_agentsam_hook_invocation_claims_status'").get());

  const duplicateClaim = db.prepare(`INSERT INTO agentsam_hook_invocation_claims
    (account_id,hook_id,invocation_id,execution_id,status,metadata_json)
    VALUES ('acct_a','hook_a','event_completed','exec_replay','running','{}') ON CONFLICT DO NOTHING`).run();
  assert.equal(duplicateClaim.changes, 0, 'an existing invocation claim prevents a replay');
  const otherAccount = db.prepare(`INSERT INTO agentsam_hook_invocation_claims
    (account_id,hook_id,invocation_id,execution_id,status,metadata_json)
    VALUES ('acct_b','hook_b','event_completed','exec_other_account','running','{}')`).run();
  assert.equal(otherAccount.changes, 1, 'the same event key is isolated by account and hook');
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agentsam_hook_invocation_claims').get().count, 5);
  db.close();
});

test('migration refuses ambiguous historical duplicate receipts and can retry after reconciliation', () => {
  const db = fixture({ duplicate: true });
  assert.throws(() => db.exec(migration), /CHECK constraint failed/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='index' AND name='idx_agentsam_hook_execution_invocation_unique'").get().count, 0,
    'the failed preflight does not install a partial uniqueness rule');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='agentsam_hook_invocation_claims'").get().count, 0,
    'the failed preflight does not create a partial claims table');
  db.prepare("DELETE FROM agentsam_hook_execution WHERE id='exec_duplicate'").run();
  db.exec(migration);
  assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agentsam_hook_invocation_claims').get().count, 4);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='_agentsam_hook_invocation_idempotency_guard'").get().count, 0);
  db.close();
});
