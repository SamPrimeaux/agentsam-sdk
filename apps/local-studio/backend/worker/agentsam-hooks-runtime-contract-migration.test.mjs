import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migration = readFileSync(new URL('../migrations/1469_agentsam_hooks_runtime_contract.sql', import.meta.url), 'utf8');
const portableMigration = readFileSync(new URL('../../../../migrations/d1/0035_agentsam_hooks_runtime_contract.sql', import.meta.url), 'utf8');

function fixture({ orphan = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agentsam_hook(
      id TEXT PRIMARY KEY, account_id TEXT, user_id TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'system',
      trigger TEXT NOT NULL, command TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '',
      metadata TEXT DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1, run_count INTEGER DEFAULT 0,
      last_run_at TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), event_type TEXT,
      hook_key TEXT, handler_type TEXT DEFAULT 'log_only', handler_config TEXT DEFAULT '{}',
      priority INTEGER DEFAULT 100, updated_at TEXT, workflow_id TEXT, external_id TEXT
    );
    CREATE TABLE agentsam_hook_execution(
      id TEXT PRIMARY KEY, account_id TEXT, hook_id TEXT NOT NULL, user_id TEXT NOT NULL,
      workflow_run_id TEXT, source TEXT, event_type TEXT, actor TEXT, status TEXT NOT NULL DEFAULT 'success',
      duration_ms INTEGER, ran_at TEXT NOT NULL DEFAULT (datetime('now')), ran_at_unix INTEGER,
      created_at_unix INTEGER, receipt_status TEXT, receipt_json TEXT, invocation_id TEXT,
      input_keys_json TEXT, output_keys_json TEXT, error_code TEXT, error_message TEXT,
      correlation_json TEXT, metadata_json TEXT DEFAULT '{}'
    );
    INSERT INTO agentsam_hook(id,account_id,user_id,provider,trigger,event_type,hook_key,handler_type,metadata,handler_config,created_at,updated_at)
      VALUES
      ('hook_account','acct_1','user_1','account','stop','workflow.completed','order-hook','workflow',
        '{"name":"Order hook","description":"Order completed"}',
        '{"timeout_ms":5000,"failure_mode":"closed","filter":{"payload":{"kind":"order"}}}',
        '2026-12-01 00:00:00','2026-12-02 00:00:00'),
      ('hook_system',NULL,'system','system','post_deploy','post_deploy','platform-hook','log_only','{}','{}',
        '2026-12-01 00:00:00','2026-12-02 00:00:00'),
      ('hook_sam',NULL,'sam','system','pre_commit','pre_commit','legacy-platform-hook','log_only','{}','{}',
        '2026-12-01 00:00:00','2026-12-02 00:00:00'),
      ('hook_provider_system','acct_1','user_1','system','start','workflow.started','provider-system','log_only','{}','{}',
        '2026-12-01 00:00:00','2026-12-02 00:00:00');
    INSERT INTO agentsam_hook_execution(id,account_id,hook_id,user_id,workflow_run_id,status,ran_at)
      VALUES ('exec_account','acct_1','hook_account','user_1','wrun_1','success','2026-12-02 00:00:00'),
             ('exec_system',NULL,'hook_system','system',NULL,'success','2026-12-02 00:00:00');
  `);
  if (orphan) db.exec("INSERT INTO agentsam_hook(id,account_id,user_id,provider,trigger) VALUES ('orphan',NULL,'orphan-user','account','start')");
  return db;
}

test('Local Studio and D1 hook runtime migrations are identical', () => {
  assert.equal(portableMigration.replace(/^-- agentsam-engine: d1\n/, ''), migration);
});

test('runtime contract migration adds fields without repeating account ownership or receipt columns', () => {
  const db = fixture();
  db.exec(migration);
  const hookColumns = db.prepare("PRAGMA table_info('agentsam_hook')").all().map(row => row.name);
  const executionColumns = db.prepare("PRAGMA table_info('agentsam_hook_execution')").all().map(row => row.name);
  assert.equal(hookColumns.filter(name => name === 'account_id').length, 1);
  assert.equal(executionColumns.filter(name => name === 'account_id').length, 1);
  assert.equal(executionColumns.filter(name => name === 'receipt_json').length, 1);

  const account = db.prepare("SELECT * FROM agentsam_hook WHERE id='hook_account'").get();
  assert.equal(account.account_id, 'acct_1');
  assert.equal(account.scope_type, 'account');
  assert.equal(account.scope_ref, 'acct_1');
  assert.equal(account.source_kind, 'stored');
  assert.deepEqual(JSON.parse(account.handler_config_json), {
    timeout_ms: 5000, failure_mode: 'closed', filter: { payload: { kind: 'order' } },
  });
  assert.deepEqual(JSON.parse(account.match_json), { payload: { kind: 'order' } });
  assert.deepEqual(JSON.parse(account.metadata_json), { name: 'Order hook', description: 'Order completed' });
  assert.equal(account.failure_mode, 'closed');
  assert.equal(account.timeout_ms, 5000);
  assert.equal(account.description, 'Order completed');
  assert.equal(account.revision, 1);
  assert.ok(account.created_at_unix > 0);
  assert.ok(account.updated_at_unix > 0);

  const system = db.prepare("SELECT scope_type,scope_ref,source_kind FROM agentsam_hook WHERE id='hook_system'").get();
  assert.deepEqual({ ...system }, { scope_type: 'global', scope_ref: null, source_kind: 'system' });
  const legacySystem = db.prepare("SELECT scope_type,scope_ref,source_kind FROM agentsam_hook WHERE id='hook_sam'").get();
  assert.deepEqual({ ...legacySystem }, { scope_type: 'global', scope_ref: null, source_kind: 'system' });
  const providerSystem = db.prepare("SELECT scope_type,scope_ref,source_kind FROM agentsam_hook WHERE id='hook_provider_system'").get();
  assert.deepEqual({ ...providerSystem }, { scope_type: 'account', scope_ref: 'acct_1', source_kind: 'stored' });

  assert.equal(db.prepare("SELECT source_kind FROM agentsam_hook_execution WHERE id='exec_account'").get().source_kind, 'stored');
  assert.equal(db.prepare("SELECT source_kind FROM agentsam_hook_execution WHERE id='exec_system'").get().source_kind, 'system');
  assert.ok(executionColumns.includes('decision'));
  assert.ok(executionColumns.includes('reason'));
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND name='idx_agentsam_hook_account_scope_active_priority'").get());
  db.close();
});

test('runtime contract migration refuses unmapped owners and can retry safely after the owner is resolved', () => {
  const db = fixture({ orphan: true });
  assert.throws(() => db.exec(migration), /CHECK constraint failed/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM pragma_table_info('agentsam_hook') WHERE name='scope_type'").get().count, 0,
    'failed preflight must not leave partial schema changes');
  assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='_agentsam_hook_runtime_contract_guard'").get(),
    'failed preflight guard is recoverable on retry');
  db.prepare("UPDATE agentsam_hook SET account_id='acct_recovered' WHERE id='orphan'").run();
  db.exec(migration);
  const recovered = db.prepare("SELECT account_id,scope_type,scope_ref,source_kind FROM agentsam_hook WHERE id='orphan'").get();
  assert.deepEqual({ ...recovered }, { account_id:'acct_recovered',scope_type:'account',scope_ref:'acct_recovered',source_kind:'stored' });
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='_agentsam_hook_runtime_contract_guard'").get().count, 0,
    'successful retry removes its guard table');
  db.close();
});
