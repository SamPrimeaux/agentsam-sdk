import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';

test('1422 adds project binding to workflow definitions and immutable run snapshots', async t => {
  const DB = createSqliteD1();
  t.after(() => DB.close());
  DB.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE projects(id TEXT PRIMARY KEY, account_id TEXT NOT NULL);
    CREATE TABLE agentsam_workflows(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, updated_at INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE agentsam_workflow_runs(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT 0);
    INSERT INTO projects VALUES ('project_a','account_a');
    INSERT INTO agentsam_workflows VALUES ('wf_project_a','account_a',1);
    INSERT INTO agentsam_workflow_runs VALUES ('wrun_project_a','account_a',1);`);

  const migration = readFileSync(new URL('../migrations/1422_project_workflow_binding.sql', import.meta.url), 'utf8');
  DB.exec(migration);

  const workflowColumns = (await DB.prepare('PRAGMA table_info(agentsam_workflows)').all()).results.map(row => row.name);
  const runColumns = (await DB.prepare('PRAGMA table_info(agentsam_workflow_runs)').all()).results.map(row => row.name);
  assert.ok(workflowColumns.includes('project_id'));
  assert.ok(runColumns.includes('project_id'));

  await DB.prepare('UPDATE agentsam_workflows SET project_id=? WHERE id=?').bind('project_a','wf_project_a').run();
  await DB.prepare('UPDATE agentsam_workflow_runs SET project_id=? WHERE id=?').bind('project_a','wrun_project_a').run();
  assert.equal((await DB.prepare('SELECT project_id FROM agentsam_workflows WHERE id=?').bind('wf_project_a').first()).project_id, 'project_a');
  assert.equal((await DB.prepare('SELECT project_id FROM agentsam_workflow_runs WHERE id=?').bind('wrun_project_a').first()).project_id, 'project_a');

  await DB.prepare('DELETE FROM projects WHERE id=?').bind('project_a').run();
  assert.equal((await DB.prepare('SELECT project_id FROM agentsam_workflows WHERE id=?').bind('wf_project_a').first()).project_id, null);
  assert.equal((await DB.prepare('SELECT project_id FROM agentsam_workflow_runs WHERE id=?').bind('wrun_project_a').first()).project_id, null);

  const workflowIndexes = (await DB.prepare('PRAGMA index_list(agentsam_workflows)').all()).results.map(row => row.name);
  const runIndexes = (await DB.prepare('PRAGMA index_list(agentsam_workflow_runs)').all()).results.map(row => row.name);
  assert.ok(workflowIndexes.includes('idx_agentsam_workflows_account_project_updated'));
  assert.ok(runIndexes.includes('idx_agentsam_workflow_runs_account_project_created'));
});
