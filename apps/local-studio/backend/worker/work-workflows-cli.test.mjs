import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { handleWorkflowCanvasRequest, isWorkflowCanvasRequest } from './work-workflows.js';

function shim(db) {
  return {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...a) { args = a; return stmt; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
        async first() { return db.prepare(sql).get(...args) ?? null; },
        async run() { db.prepare(sql).run(...args); return {}; },
      };
      return stmt;
    },
    batch: async () => [],
  };
}
function seed() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, display_name TEXT, type TEXT, status TEXT);
    CREATE TABLE auth_users (id TEXT PRIMARY KEY, status TEXT, default_account_id TEXT);
    CREATE TABLE account_memberships (account_id TEXT, user_id TEXT, role TEXT, status TEXT);
    INSERT INTO accounts VALUES ('au_1','Account 1','human','active'),('au_2','Account 2','human','active');
    INSERT INTO auth_users VALUES ('au_1','active','au_1'),('au_2','active','au_2');
    INSERT INTO account_memberships VALUES ('au_1','au_1','owner','active'),('au_2','au_2','owner','active');
    CREATE TABLE projects (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, description TEXT, status TEXT, updated_at TEXT);
    INSERT INTO projects VALUES ('project_1','au_1','Project 1','','active','2026-12-03'),('project_2','au_2','Project 2','','active','2026-12-03');
    CREATE TABLE agentsam_workflows (id TEXT PRIMARY KEY, workflow_key TEXT, revision INT, scope_type TEXT, account_id TEXT, project_id TEXT, display_name TEXT, description TEXT, entry_node_key TEXT, lifecycle TEXT, input_schema_json TEXT DEFAULT '{}', output_schema_json TEXT DEFAULT '{}', metadata_json TEXT DEFAULT '{}', ui_json TEXT DEFAULT '{}', created_at INT DEFAULT 0, updated_at INT DEFAULT 0);
    CREATE TABLE agentsam_workflow_nodes (id TEXT, workflow_id TEXT, node_key TEXT, node_kind TEXT, title TEXT, description TEXT, resolution_mode TEXT, capability_key TEXT, pinned_tool_id TEXT, agent_profile_id TEXT, config_json TEXT DEFAULT '{}', input_schema_json TEXT DEFAULT '{}', output_schema_json TEXT DEFAULT '{}', retry_policy_json TEXT DEFAULT '{}', timeout_ms INT, ui_json TEXT DEFAULT '{}');
    CREATE TABLE agentsam_workflow_edges (id TEXT, workflow_id TEXT, from_node_key TEXT, to_node_key TEXT, condition_type TEXT, condition_json TEXT DEFAULT '{}', priority INT DEFAULT 0, is_fallback INT DEFAULT 0, ui_json TEXT DEFAULT '{}');
    CREATE TABLE agentsam_workflow_runs (id TEXT PRIMARY KEY, workflow_id TEXT, account_id TEXT, project_id TEXT, trigger_kind TEXT, status TEXT, waiting_reason TEXT, error_json TEXT DEFAULT '{}', created_at INT, started_at INT, completed_at INT);
    INSERT INTO agentsam_workflows (id,workflow_key,revision,scope_type,account_id,project_id,display_name,lifecycle) VALUES
      ('wf_draftdraft1','a',1,'account','au_1',NULL,'Draft one','draft'),
      ('wf_activeactive1','b',2,'account','au_1','project_1','Active one','active'),
      ('wf_otheraccount1','c',1,'account','au_2','project_2','Not mine','active');
    INSERT INTO agentsam_workflow_runs (id,workflow_id,account_id,project_id,trigger_kind,status,waiting_reason,error_json,created_at,started_at,completed_at) VALUES ('wrun_1','wf_activeactive1','au_1','project_1','manual','completed',NULL,'{}',100,101,102),('wrun_2','wf_otheraccount1','au_2','project_2','manual','failed',NULL,'{}',103,NULL,NULL);
  `);
  return { DB: shim(db) };
}
const get = (path, env, account = 'au_1') => handleWorkflowCanvasRequest(new Request(`https://studio.test${path}`), env, account).then(async (r) => ({ status: r.status, body: await r.json() }));

test('runs path is routed; lists only this account; limit and workflow filter apply', async () => {
  assert.equal(isWorkflowCanvasRequest('/api/work/workflows/runs'), true);
  const env = seed();
  const all = await get('/api/work/workflows/runs', env);
  assert.deepEqual(all.body.map((r) => r.id), ['wrun_1']);
  assert.equal(all.body[0].workflowName, 'Active one');
  assert.equal((await get('/api/work/workflows/runs?workflow_id=wf_draftdraft1', env)).body.length, 0);
  assert.equal((await get('/api/work/workflows/runs?workflow_id=bad', env)).status, 400);
});

test('default list stays drafts only for the canvas; lifecycle=all includes active ones of this account', async () => {
  const env = seed();
  assert.deepEqual((await get('/api/work/workflows', env)).body.map((w) => w.id), ['wf_draftdraft1']);
  const all = (await get('/api/work/workflows?lifecycle=all', env)).body.map((w) => w.id).sort();
  assert.deepEqual(all, ['wf_activeactive1', 'wf_draftdraft1']);
});


test('project-filtered run history is restricted to the verified account project', async () => {
  const env = seed();
  const projectRuns = await get('/api/work/workflows/runs?project_id=project_1', env);
  assert.equal(projectRuns.status, 200);
  assert.deepEqual(projectRuns.body.map((run) => run.id), ['wrun_1']);
  assert.equal(projectRuns.body[0].projectId, 'project_1');
  const foreignProject = await get('/api/work/workflows/runs?project_id=project_2', env);
  assert.equal(foreignProject.status, 404);
});
