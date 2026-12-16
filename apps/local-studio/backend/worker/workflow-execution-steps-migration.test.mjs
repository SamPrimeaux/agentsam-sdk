import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { recordToolCall } from '@inneranimalmedia/agentsam-sdk/plugins';

const migration = name => readFileSync(new URL(`../migrations/${name}`, import.meta.url), 'utf8');

function legacyDatabase(t) {
  const DB = createSqliteD1();
  t.after(() => DB.close());
  DB.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    CREATE TABLE agentsam_executions(id TEXT PRIMARY KEY, account_id TEXT, execution_type TEXT NOT NULL, run_id TEXT NOT NULL, UNIQUE(execution_type,run_id));
    CREATE TABLE agentsam_agent_run(id TEXT PRIMARY KEY, account_id TEXT NOT NULL);
    CREATE TABLE agentsam_workflow_runs(id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), UNIQUE(account_id,id));
    CREATE TABLE agentsam_approval_queue(
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      agent_run_id TEXT REFERENCES agentsam_agent_run(id) ON DELETE SET NULL,
      workflow_run_id TEXT REFERENCES agentsam_workflow_runs(id) ON DELETE SET NULL,
      execution_step_id TEXT REFERENCES agentsam_execution_steps(id) ON DELETE SET NULL,
      action_summary TEXT NOT NULL DEFAULT '', sanitized_input_json TEXT NOT NULL DEFAULT '{}',
      response_json TEXT NOT NULL DEFAULT '{}', metadata_json TEXT NOT NULL DEFAULT '{}',
      risk_level TEXT NOT NULL DEFAULT 'medium', approval_type TEXT NOT NULL DEFAULT 'workflow',
      status TEXT NOT NULL DEFAULT 'pending', approved_by TEXT, decided_at INTEGER,
      expires_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_execution_steps (
      id TEXT PRIMARY KEY, execution_id TEXT NOT NULL REFERENCES agentsam_executions(id) ON DELETE CASCADE,
      workflow_run_id TEXT REFERENCES agentsam_workflow_runs(id) ON DELETE SET NULL,
      agent_run_id TEXT REFERENCES agentsam_agent_run(id) ON DELETE SET NULL,
      node_key TEXT NOT NULL, node_type TEXT, step_type TEXT, tool_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','success','failed','skipped','approval_pending','timed_out','retrying')),
      input_json TEXT DEFAULT '{}', output_json TEXT DEFAULT '{}', error_json TEXT DEFAULT '{}',
      started_at INTEGER, completed_at INTEGER, latency_ms INTEGER, attempt INTEGER NOT NULL DEFAULT 1,
      edge_taken TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0, quality_score REAL,
      approval_id TEXT REFERENCES agentsam_approval_queue(id) ON DELETE SET NULL,
      created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), account_id TEXT,
      capability_key TEXT, tool_id TEXT, tool_key TEXT, connection_id TEXT,
      runtime_lease_id TEXT, orchestration_key TEXT
    );
    CREATE TABLE agentsam_execution_context(id TEXT PRIMARY KEY, execution_step_id TEXT REFERENCES agentsam_execution_steps(id) ON DELETE SET NULL);
    CREATE TABLE agentsam_hook_execution(id TEXT PRIMARY KEY, execution_step_id TEXT REFERENCES agentsam_execution_steps(id) ON DELETE SET NULL);
    CREATE TABLE agentsam_imessage_approvals(id TEXT PRIMARY KEY, execution_step_id TEXT REFERENCES agentsam_execution_steps(id) ON DELETE SET NULL);
    CREATE TABLE agentsam_plan_tasks(id TEXT PRIMARY KEY, execution_step_id TEXT REFERENCES agentsam_execution_steps(id) ON DELETE SET NULL);
    CREATE TABLE agentsam_tool_call_log(
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, agent_run_id TEXT, conversation_id TEXT,
      call_index INTEGER, tool_key TEXT NOT NULL, status TEXT NOT NULL, duration_ms INTEGER NOT NULL DEFAULT 0,
      error_code TEXT NOT NULL DEFAULT '', failure_origin TEXT, cost_usd REAL NOT NULL DEFAULT 0,
      input_tokens INTEGER NOT NULL DEFAULT 0, output_tokens INTEGER NOT NULL DEFAULT 0,
      cost_basis TEXT NOT NULL DEFAULT 'unknown', source_client TEXT NOT NULL DEFAULT 'unknown',
      cache_hit INTEGER NOT NULL DEFAULT 0, external_execution INTEGER NOT NULL DEFAULT 1,
      result_source TEXT, created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
      cache_eligible INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO accounts VALUES ('acct_a'),('acct_b');
    INSERT INTO agentsam_executions(id,account_id,execution_type,run_id) VALUES ('exec_a','acct_a','legacy','run_a'),('exec_b','acct_b','legacy','run_b');
    INSERT INTO agentsam_agent_run VALUES ('arun_a','acct_a'),('arun_b','acct_b');
    INSERT INTO agentsam_workflow_runs(id,account_id) VALUES ('wrun_a','acct_a'),('wrun_b','acct_b');
    INSERT INTO agentsam_execution_steps(
      id,execution_id,workflow_run_id,agent_run_id,node_key,node_type,step_type,status,
      input_json,output_json,error_json,started_at,completed_at,latency_ms,attempt,
      created_at_unix,account_id,capability_key,tool_id,tool_key,orchestration_key
    ) VALUES (
      'estep_legacy','exec_a','wrun_a','arun_a','legacy-node','action','tool','success',
      '{"in":1}','{"out":1}','{}',100,101,1000,2,99,'acct_a','cap.legacy','tool_legacy','legacy.tool','legacy-orchestration'
    );
    INSERT INTO agentsam_approval_queue(id,account_id,agent_run_id,workflow_run_id,execution_step_id,action_summary)
      VALUES ('appr_legacy','acct_a','arun_a','wrun_a','estep_legacy','Legacy approval');
    UPDATE agentsam_execution_steps SET approval_id='appr_legacy' WHERE id='estep_legacy';
    INSERT INTO agentsam_execution_context VALUES ('ctx_legacy','estep_legacy');
    INSERT INTO agentsam_hook_execution VALUES ('hook_legacy','estep_legacy');
    INSERT INTO agentsam_imessage_approvals VALUES ('imsg_legacy','estep_legacy');
    INSERT INTO agentsam_plan_tasks VALUES ('task_legacy','estep_legacy');
    INSERT INTO agentsam_tool_call_log(id,account_id,tool_key,status) VALUES ('atcl_legacy','acct_a','legacy.tool','success');
  `);
  return DB;
}

test('canonical execution-step migration preserves legacy rows and every inbound reference', async t => {
  const DB = legacyDatabase(t);
  DB.exec(migration('1425_execution_steps_workflow_run_linkage.sql'));
  DB.exec(migration('1426_tool_call_log_workflow_correlation.sql'));
  DB.exec(migration('1427_tool_call_log_workflow_scope.sql'));

  const row = await DB.prepare('SELECT * FROM agentsam_execution_steps WHERE id=?').bind('estep_legacy').first();
  assert.equal(row.execution_id, 'exec_a');
  assert.equal(row.workflow_run_id, 'wrun_a');
  assert.equal(row.agent_run_id, 'arun_a');
  assert.equal(row.account_id, 'acct_a');
  assert.equal(row.approval_id, 'appr_legacy');
  assert.equal(row.tool_key, 'legacy.tool');
  assert.equal(row.attempt, 2);
  assert.equal(row.workflow_revision, null);
  assert.equal((await awaitResult(DB, 'SELECT execution_step_id FROM agentsam_approval_queue WHERE id=?', 'appr_legacy')).execution_step_id, 'estep_legacy');
  for (const [table,id] of [
    ['agentsam_execution_context','ctx_legacy'], ['agentsam_hook_execution','hook_legacy'],
    ['agentsam_imessage_approvals','imsg_legacy'], ['agentsam_plan_tasks','task_legacy'],
  ]) assert.equal((await awaitResult(DB, `SELECT execution_step_id FROM ${table} WHERE id=?`, id)).execution_step_id, 'estep_legacy');
  assert.equal((await awaitResult(DB, 'SELECT COUNT(*) AS n FROM agentsam_tool_call_log', undefined)).n, 1);
  assert.deepEqual(await awaitResult(DB, 'PRAGMA foreign_key_check', undefined, true), []);
});

async function awaitResult(DB, sql, value, all = false) {
  const query = DB.prepare(sql);
  return all ? (await query.all()).results : value === undefined ? await query.first() : await query.bind(value).first();
}


test('tool telemetry remains compatible before workflow correlation columns are migrated', async t => {
  const DB = legacyDatabase(t);
  const id = await recordToolCall(DB, {
    accountId: 'acct_a', toolKey: 'legacy.tool', status: 'success', durationMs: 8,
    workflowRunId: 'wrun_a', executionStepId: 'estep_legacy', workflowNodeKey: 'legacy-node', workflowRevision: 1,
  });
  const row = await awaitResult(DB, 'SELECT id,tool_key,status FROM agentsam_tool_call_log WHERE id=?', id);
  assert.equal(row.id, id);
  assert.equal(row.tool_key, 'legacy.tool');
  assert.equal(row.status, 'success');
});

test('workflow-only and generic execution steps are both supported with strict account ownership', async t => {
  const DB = legacyDatabase(t);
  DB.exec(migration('1425_execution_steps_workflow_run_linkage.sql'));
  DB.exec(migration('1426_tool_call_log_workflow_correlation.sql'));
  DB.exec(migration('1427_tool_call_log_workflow_scope.sql'));

  await DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,execution_id,workflow_run_id,node_key,node_type,step_type,status,account_id,workflow_revision,
     authorized_operation,resource_type,resource_id,orchestration_key)
    VALUES (?,?,?,'send-email','action','action','running',?,3,'email.send','message','msg_1','wrun_a:3:send-email:1')`)
    .bind('estep_workflow', null, 'wrun_a', 'acct_a').run();
  await DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,execution_id,workflow_run_id,node_key,status,account_id)
    VALUES ('estep_generic','exec_b',NULL,'legacy-generic','running','acct_b')`).run();

  assert.equal((await awaitResult(DB, 'SELECT execution_id FROM agentsam_execution_steps WHERE id=?', 'estep_workflow')).execution_id, null);
  assert.equal((await awaitResult(DB, 'SELECT workflow_run_id FROM agentsam_execution_steps WHERE id=?', 'estep_workflow')).workflow_run_id, 'wrun_a');
  assert.equal((await awaitResult(DB, 'SELECT account_id FROM agentsam_execution_steps WHERE id=?', 'estep_generic')).account_id, 'acct_b');

  await assert.rejects(DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,execution_id,workflow_run_id,node_key,status,account_id)
    VALUES ('estep_cross_run',NULL,'wrun_a','bad','running','acct_b')`).run(), /FOREIGN KEY|execution_step_account_scope_mismatch/);
  await assert.rejects(DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,execution_id,workflow_run_id,node_key,status,account_id)
    VALUES ('estep_cross_exec','exec_a',NULL,'bad','running','acct_b')`).run(), /FOREIGN KEY|execution_step_account_scope_mismatch/);
  await assert.rejects(DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,execution_id,workflow_run_id,node_key,status,account_id)
    VALUES ('estep_orphan',NULL,'wrun_a','bad','running','acct_missing')`).run(), /FOREIGN KEY|execution_step_account_scope_mismatch/);
  await assert.rejects(DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,execution_id,workflow_run_id,node_key,status,account_id,attempt)
    VALUES ('estep_duplicate',NULL,'wrun_a','send-email','running','acct_a',1)`).run(), /UNIQUE/);

  const toolCallId = await recordToolCall(DB, {
    accountId: 'acct_a', toolKey: 'email.send', status: 'success', durationMs: 42,
    sourceClient: 'workflow-canvas', workflowRunId: 'wrun_a', executionStepId: 'estep_workflow',
    workflowNodeKey: 'send-email', workflowRevision: 3,
  });
  const toolCall = await awaitResult(DB, `SELECT agent_run_id,workflow_run_id,execution_step_id,workflow_node_key,workflow_revision
    FROM agentsam_tool_call_log WHERE id=?`, toolCallId);
  assert.equal(toolCall.agent_run_id, null);
  assert.equal(toolCall.workflow_run_id, 'wrun_a');
  assert.equal(toolCall.execution_step_id, 'estep_workflow');
  assert.equal(toolCall.workflow_node_key, 'send-email');
  assert.equal(toolCall.workflow_revision, 3);
  await assert.rejects(DB.prepare(`INSERT INTO agentsam_tool_call_log
    (id,account_id,tool_key,status,workflow_run_id,execution_step_id)
    VALUES ('atcl_cross','acct_b','email.send','success','wrun_a','estep_workflow')`).run(), /tool_call_workflow_scope_mismatch/);
  assert.deepEqual(await awaitResult(DB, 'PRAGMA foreign_key_check', undefined, true), []);
});
