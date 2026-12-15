import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migration = readFileSync(
  new URL('../migrations/1461_agentsam_hooks_account_contract.sql', import.meta.url),
  'utf8',
);
const portableMigration = readFileSync(
  new URL('../../../../migrations/d1/0034_agentsam_hooks_account_contract.sql', import.meta.url),
  'utf8',
);
const runtimeMigration = readFileSync(
  new URL('../migrations/1469_agentsam_hooks_runtime_contract.sql', import.meta.url),
  'utf8',
);

test('Wrangler owns the D1 migration ledger instead of the SQL file inserting its own row', () => {
  assert.doesNotMatch(migration, /INSERT\s+(?:OR\s+IGNORE\s+)?INTO\s+d1_migrations/i);
  assert.doesNotMatch(runtimeMigration, /INSERT\s+(?:OR\s+IGNORE\s+)?INTO\s+d1_migrations/i);
});

function fixture({ orphanCustomerHook = false } = {}) {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT NOT NULL,user_id TEXT);
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,default_account_id TEXT);
    CREATE TABLE account_memberships(account_id TEXT NOT NULL,user_id TEXT NOT NULL,status TEXT NOT NULL);
    CREATE TABLE d1_migrations(id INTEGER PRIMARY KEY AUTOINCREMENT,name TEXT UNIQUE,applied_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO accounts(id,status,user_id) VALUES
      ('acct_current','active',NULL),('acct_legacy','active','legacy_user');
    INSERT INTO auth_users(id,default_account_id) VALUES ('user_current','acct_current');
    INSERT INTO account_memberships(account_id,user_id,status) VALUES ('acct_current','user_current','active');

    CREATE TABLE agentsam_hook(
      id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,user_id TEXT NOT NULL,provider TEXT NOT NULL DEFAULT 'system',
      trigger TEXT NOT NULL,command TEXT NOT NULL DEFAULT '',target_id TEXT NOT NULL DEFAULT '',metadata TEXT DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1,run_count INTEGER DEFAULT 0,last_run_at TEXT,subagent_slug TEXT,person_uuid TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),event_type TEXT,hook_key TEXT,handler_type TEXT DEFAULT 'log_only',
      handler_config TEXT DEFAULT '{}',priority INTEGER DEFAULT 100,updated_at TEXT,workflow_id TEXT
    );
    CREATE TABLE agentsam_hook_execution(
      id TEXT PRIMARY KEY,tenant_id TEXT,workspace_id TEXT,hook_id TEXT NOT NULL,user_id TEXT NOT NULL,agent_id TEXT,
      session_id TEXT,plan_id TEXT,todo_id TEXT,command_run_id TEXT,workflow_run_id TEXT,execution_step_id TEXT,
      capability_key TEXT,workflow_key TEXT,tool_key TEXT,handler_key TEXT,route_key TEXT,source TEXT,event_type TEXT,
      action TEXT,actor TEXT,target_type TEXT,target_id TEXT,payload_json TEXT DEFAULT '{}',metadata_json TEXT DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'success',duration_ms INTEGER,output TEXT,error TEXT,person_uuid TEXT,
      ran_at TEXT NOT NULL DEFAULT (datetime('now')),created_at INTEGER DEFAULT (unixepoch()),created_at_unix INTEGER,
      agent_run_id TEXT,conversation_id TEXT,resolved INTEGER NOT NULL DEFAULT 0,resolved_at INTEGER
    );
    INSERT INTO agentsam_hook(id,user_id,provider,trigger,event_type,hook_key,handler_type,metadata,priority)
      VALUES
      ('hook_current','user_current','account','stop','workflow.completed','current-hook','log_only','{}',10),
      ('hook_legacy','legacy_user','cloudflare','post_deploy','post_deploy','legacy-hook','log_only','{}',20),
      ('hook_platform','system','system','post_deploy','post_deploy','platform-hook','log_only','{}',30),
      ('hook_platform_legacy','sam','system','pre_commit','pre_commit','platform-legacy-hook','log_only','{}',35),
      ('hook_provider_system_current','user_current','system','post_deploy','post_deploy','provider-system-current-hook','log_only','{}',40),
      ('hook_provider_system_legacy','legacy_user','system','post_deploy','post_deploy','provider-system-legacy-hook','log_only','{}',45);
    INSERT INTO agentsam_hook_execution(id,hook_id,user_id,workflow_run_id,source,event_type,actor,status,duration_ms,ran_at,created_at_unix,payload_json,output)
      VALUES
      ('exec_current','hook_current','user_current','wrun_current','local-studio','workflow.completed','user_current','success',20,'2026-12-15 00:00:00',1797292800,'{\"event_id\":\"event_current\",\"trigger\":\"stop\",\"payload_keys\":[\"runId\"]}','{\"output_keys\":[\"workflowRunId\"]}'),
      ('exec_legacy','hook_legacy','legacy_user',NULL,'local-studio','post_deploy','legacy_user','fail',35,'2026-12-15 00:01:00',1797292860,'{\"event_id\":\"event_legacy\",\"payload_keys\":[\"deliveryId\"]}','{\"output_keys\":[]}'),
      ('exec_platform','hook_platform','system',NULL,'platform','post_deploy','system','success',10,'2026-12-15 00:02:00',1797292920,'{}','{}'),
      ('exec_platform_legacy','hook_platform_legacy','sam',NULL,'platform','pre_commit','system','success',10,'2026-12-15 00:03:00',1797292980,'{}','{}'),
      ('exec_provider_system_current','hook_provider_system_current','user_current',NULL,'local-studio','post_deploy','user_current','success',10,'2026-12-15 00:04:00',1797293040,'{}','{}'),
      ('exec_provider_system_legacy','hook_provider_system_legacy','legacy_user',NULL,'local-studio','post_deploy','legacy_user','success',10,'2026-12-15 00:05:00',1797293100,'{}','{}');
  `);
  if (orphanCustomerHook) {
    db.prepare(`INSERT INTO agentsam_hook(id,user_id,provider,trigger,event_type,hook_key,handler_type,metadata)
      VALUES('hook_unmapped','unknown_user','cloudflare','post_deploy','post_deploy','unmapped','log_only','{}')`).run();
  }
  return db;
}

test('account hook migration backfills unambiguous ownership and durable portable receipts', () => {
  const db = fixture();
  db.exec(migration);
  const hooks = db.prepare('SELECT id,account_id FROM agentsam_hook ORDER BY id').all().map(row=>({id:row.id,account_id:row.account_id}));
  assert.deepEqual(hooks, [
    { id: 'hook_current', account_id: 'acct_current' },
    { id: 'hook_legacy', account_id: 'acct_legacy' },
    { id: 'hook_platform', account_id: null },
    { id: 'hook_platform_legacy', account_id: null },
    { id: 'hook_provider_system_current', account_id: 'acct_current' },
    { id: 'hook_provider_system_legacy', account_id: 'acct_legacy' },
  ]);
  const executions = db.prepare(`SELECT id,account_id,receipt_status,receipt_json,error_code,error_message,invocation_id,input_keys_json,output_keys_json
    FROM agentsam_hook_execution ORDER BY id`).all();
  assert.deepEqual(executions.map(row=>[row.id,row.account_id,row.receipt_status]),[
    ['exec_current','acct_current','completed'],
    ['exec_legacy','acct_legacy','failed'],
    ['exec_platform',null,'completed'],
    ['exec_platform_legacy',null,'completed'],
    ['exec_provider_system_current','acct_current','completed'],
    ['exec_provider_system_legacy','acct_legacy','completed'],
  ]);
  const failed = executions.find(row=>row.id==='exec_legacy');
  const receipt = JSON.parse(failed.receipt_json);
  assert.equal(receipt.schema,'agentsam.hook-execution-receipt.v1');
  assert.equal(receipt.status,'failed');
  assert.equal(receipt.hookKey,'legacy-hook');
  assert.equal(failed.error_code,'HOOK_EXECUTION_FAILED');
  assert.equal(failed.error_message,null,'native exception text is not backfilled');
  assert.equal(failed.invocation_id,'event_legacy');
  assert.deepEqual(JSON.parse(failed.input_keys_json),['deliveryId']);
  assert.deepEqual(JSON.parse(failed.output_keys_json),[]);
  assert.deepEqual(JSON.parse(failed.receipt_json).metadata.inputKeys,['deliveryId']);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM d1_migrations WHERE name='1461_agentsam_hooks_account_contract.sql'").get().count,0,'Wrangler records the migration after successful SQL execution');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='index' AND name IN ('idx_agentsam_hook_account_active_priority','idx_agentsam_hook_execution_account_hook_ran_at')").get().count,2);
  db.close();
});

test('account hook migration refuses to guess an unmapped customer owner', () => {
  const db = fixture({orphanCustomerHook:true});
  assert.throws(() => db.exec(migration), /CHECK constraint failed/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM pragma_table_info('agentsam_hook') WHERE name='account_id'").get().count,0,'failed preflight must not leave partial DDL');
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM d1_migrations WHERE name='1461_agentsam_hooks_account_contract.sql'").get().count,0);
  db.close();
});


test('portable D1 and Local Studio migrations share the same account and receipt contract', () => {
  assert.equal(portableMigration.trim(), migration.trim());
});

test('runtime contract migration composes after account ownership migration without duplicating existing columns', () => {
  const db = fixture();
  db.exec(migration);
  db.exec(runtimeMigration);
  const hooks = db.prepare('SELECT id,account_id,scope_type,scope_ref,source_kind FROM agentsam_hook ORDER BY id').all();
  assert.deepEqual(hooks.map(row => [row.id,row.account_id,row.scope_type,row.scope_ref,row.source_kind]), [
    ['hook_current','acct_current','account','acct_current','stored'],
    ['hook_legacy','acct_legacy','account','acct_legacy','stored'],
    ['hook_platform',null,'global',null,'system'],
    ['hook_platform_legacy',null,'global',null,'system'],
    ['hook_provider_system_current','acct_current','account','acct_current','stored'],
    ['hook_provider_system_legacy','acct_legacy','account','acct_legacy','stored'],
  ]);
  const executions = db.prepare('SELECT id,source_kind FROM agentsam_hook_execution ORDER BY id').all();
  assert.deepEqual(executions.map(row => [row.id,row.source_kind]), [
    ['exec_current','stored'],
    ['exec_legacy','stored'],
    ['exec_platform','system'],
    ['exec_platform_legacy','system'],
    ['exec_provider_system_current','stored'],
    ['exec_provider_system_legacy','stored'],
  ]);
  const hookColumns = db.prepare("PRAGMA table_info('agentsam_hook')").all().map(row=>row.name);
  const executionColumns = db.prepare("PRAGMA table_info('agentsam_hook_execution')").all().map(row=>row.name);
  for (const column of ['account_id','scope_type','scope_ref','source_kind','handler_config_json','match_json','failure_mode','timeout_ms','description','revision','created_at_unix','updated_at_unix'])
    assert.equal(hookColumns.filter(value=>value===column).length,1,`agentsam_hook.${column} is defined once`);
  for (const column of ['account_id','receipt_status','receipt_json','source_kind','decision','reason'])
    assert.equal(executionColumns.filter(value=>value===column).length,1,`agentsam_hook_execution.${column} is defined once`);
  db.close();
});
