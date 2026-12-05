import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migration = readFileSync(
  new URL('../migrations/1436_project_lifecycle_activity_alignment.sql', import.meta.url),
  'utf8',
);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY);
    CREATE TABLE tenants (id TEXT PRIMARY KEY);
    CREATE TABLE d1_migrations (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT UNIQUE, applied_at TEXT DEFAULT CURRENT_TIMESTAMP);
    INSERT INTO accounts VALUES ('acct-owner'), ('acct-other');
    INSERT INTO tenants VALUES ('tenant-owner');

    CREATE TABLE projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, account_id TEXT REFERENCES accounts(id) ON DELETE RESTRICT,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP, client_name TEXT, project_type TEXT, status TEXT,
      tech_stack TEXT, design_system_version TEXT, launch_date TEXT, performance_budget TEXT,
      accessibility_target TEXT, client_id TEXT, client_app_id TEXT, mcp_service_id TEXT,
      d1_databases TEXT, r2_buckets TEXT, worker_id TEXT, tenant_id TEXT, domain TEXT,
      hyperdrive_id TEXT, r2_urls TEXT, priority INTEGER, description TEXT, owner_user_id TEXT,
      estimated_completion_date INTEGER, completion_date INTEGER, budget_tokens INTEGER,
      tokens_used INTEGER, budget_api_calls INTEGER, api_calls_used INTEGER, metadata_json TEXT,
      tags_json TEXT, project_id TEXT, workspace_id TEXT, theme_set TEXT,
      supabase_sync_status TEXT, supabase_sync_error TEXT, supabase_synced_at TEXT,
      supabase_sync_attempts INTEGER, parent_id TEXT
    );
    CREATE TRIGGER update_project_timestamp AFTER UPDATE ON projects
    BEGIN UPDATE projects SET updated_at = CURRENT_TIMESTAMP WHERE id = NEW.id; END;
    INSERT INTO projects(id,name,account_id) VALUES
      ('42','Demo Project','acct-owner'), ('43','Demo Project','acct-other');

    CREATE TABLE agentsam_tickets (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, project TEXT,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, account_id TEXT
    );
    CREATE TABLE agentsam_ticket_events (
      id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL, event_type TEXT NOT NULL,
      from_status TEXT, to_status TEXT, detail TEXT, commit_sha TEXT, created_at INTEGER NOT NULL,
      actor_type TEXT, actor_id TEXT, media_asset_id TEXT
    );
    INSERT INTO agentsam_tickets VALUES
      ('ticket-owner','Owner ticket','active','Demo Project',1,1,'acct-owner'),
      ('ticket-other','Other account ticket','active','Demo Project',1,1,'acct-other'),
      ('ticket-unowned','Unowned ticket','active','Demo Project',1,1,NULL);
    INSERT INTO agentsam_ticket_events(id,ticket_id,event_type,created_at)
      VALUES ('ticket-event-owner','ticket-owner','created',1);

    CREATE TABLE agentsam_chat_sessions (
      conversation_id TEXT PRIMARY KEY, account_id TEXT NOT NULL, title TEXT NOT NULL,
      created_at INTEGER DEFAULT 1, updated_at INTEGER DEFAULT 1, project_id TEXT
    );
    INSERT INTO agentsam_chat_sessions(conversation_id,account_id,title,project_id)
      VALUES ('chat-owner','acct-owner','Owner chat','42'), ('chat-other','acct-other','Other chat','43');

    CREATE TABLE agentsam_workflows (
      id TEXT PRIMARY KEY, workflow_key TEXT NOT NULL, revision INTEGER DEFAULT 1,
      scope_type TEXT NOT NULL DEFAULT 'account', account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
      display_name TEXT NOT NULL, lifecycle TEXT NOT NULL DEFAULT 'draft', metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER DEFAULT 1, updated_at INTEGER DEFAULT 1,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL
    );
    CREATE TABLE agentsam_workflow_runs (
      id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES agentsam_workflows(id) ON DELETE RESTRICT,
      account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'queued', waiting_reason TEXT, completed_at INTEGER,
      created_at INTEGER DEFAULT 1, updated_at INTEGER DEFAULT 1,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL
    );
    INSERT INTO agentsam_workflows(id,workflow_key,account_id,display_name,lifecycle,metadata_json,project_id)
      VALUES ('wf-owner','owner-workflow','acct-owner','Owner workflow','active','{"schedule":{"cron":"0 9 * * *"}}','42');
    INSERT INTO agentsam_workflow_runs(id,workflow_id,account_id,status,project_id)
      VALUES ('run-owner','wf-owner','acct-owner','running','42');

    CREATE TABLE agentsam_memory (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, project_id TEXT, memory_key TEXT NOT NULL,
      content TEXT NOT NULL, content_hash TEXT NOT NULL, semantic_hash TEXT, revision INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER DEFAULT 1
    );
    CREATE TABLE agentsam_memory_outbox (
      id TEXT PRIMARY KEY, memory_id TEXT NOT NULL, account_id TEXT NOT NULL, revision INTEGER NOT NULL,
      content_hash TEXT NOT NULL, semantic_hash TEXT NOT NULL,
      operation TEXT NOT NULL DEFAULT 'upsert' CHECK(operation IN ('upsert','deactivate','delete')),
      projection_target TEXT NOT NULL DEFAULT 'node_api_pgvector', payload_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      UNIQUE(memory_id,revision,operation)
    );
    INSERT INTO agentsam_memory(id,account_id,project_id,memory_key,content,content_hash,semantic_hash)
      VALUES ('mem-project','acct-owner','42','project.fact','project memory','hash-project','sem-project'),
             ('mem-account','acct-owner',NULL,'account.fact','account memory','hash-account','sem-account');

    CREATE TABLE agentsam_todo (id TEXT PRIMARY KEY, title TEXT, project_id TEXT, updated_at TEXT DEFAULT '1');
    CREATE TABLE task_activity (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, task_source TEXT NOT NULL, tenant_id TEXT NOT NULL, action TEXT NOT NULL);
    CREATE TABLE task_comments (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, task_source TEXT NOT NULL, tenant_id TEXT NOT NULL, user_id TEXT NOT NULL, content TEXT NOT NULL);
    CREATE TABLE task_attachments (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, task_source TEXT NOT NULL, tenant_id TEXT NOT NULL, file_name TEXT NOT NULL, file_key TEXT NOT NULL);
    CREATE TABLE kanban_boards (id TEXT PRIMARY KEY, project_id TEXT);
    CREATE TABLE kanban_tasks (id TEXT PRIMARY KEY, board_id TEXT, project_id TEXT);
    INSERT INTO agentsam_todo VALUES ('todo-owner','Owner task','42','1'), ('todo-other','Other task','43','1');
    INSERT INTO kanban_boards VALUES ('board-owner','42'), ('board-other','43');
    INSERT INTO kanban_tasks VALUES ('kanban-owner','board-owner','42'), ('kanban-other','board-other','43');
    INSERT INTO task_activity VALUES ('activity-owner','todo-owner','agentsam_todo','tenant-owner','updated');
    INSERT INTO task_comments VALUES ('comment-owner','todo-owner','agentsam_todo','tenant-owner','sam','note');
    INSERT INTO task_attachments VALUES ('attachment-owner','todo-owner','agentsam_todo','tenant-owner','file.txt','key');

    CREATE TABLE project_links (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, label TEXT, url TEXT, kind TEXT, created_at TEXT);
    CREATE TABLE project_issues (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT);
    CREATE TABLE project_draws (id INTEGER PRIMARY KEY, project_id TEXT NOT NULL, r2_key TEXT NOT NULL);
    CREATE TABLE project_collaborators (id TEXT PRIMARY KEY, project_id TEXT NOT NULL, tenant_id TEXT NOT NULL, email TEXT NOT NULL);
    CREATE TABLE project_costs (id INTEGER PRIMARY KEY, project_id INTEGER NOT NULL REFERENCES projects(id), cost_type TEXT, amount REAL);
    CREATE TABLE project_metrics (project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE, total_hours REAL DEFAULT 0);
    INSERT INTO project_links VALUES ('link-owner','42','Site','https://example.test','site','1');
    INSERT INTO project_issues VALUES ('issue-owner','42','Issue');
    INSERT INTO project_draws VALUES (1,'42','draw/key');
    INSERT INTO project_collaborators VALUES ('collab-owner','42','tenant-owner','sam@example.test');
    INSERT INTO project_costs VALUES (1,42,'model',1.25);
    INSERT INTO project_metrics VALUES ('42',0);

    CREATE TABLE calendar_events (
      id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, title TEXT NOT NULL,
      start_datetime TEXT NOT NULL, end_datetime TEXT NOT NULL,
      project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,
      updated_at TEXT DEFAULT '1'
    );
    INSERT INTO calendar_events(id,tenant_id,title,start_datetime,end_datetime,project_id)
      VALUES ('event-owner','tenant-owner','Deadline','2026-12-05','2026-12-05','42');

    CREATE TABLE moviemode_projects (id TEXT PRIMARY KEY, project_id TEXT REFERENCES projects(id));
    CREATE TABLE client_projects (id TEXT PRIMARY KEY, project_id TEXT);
    CREATE TABLE client_apps (id TEXT PRIMARY KEY, project_id TEXT);
    CREATE TABLE client_workflows (id INTEGER PRIMARY KEY, project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL);
    CREATE TABLE time_entries (id TEXT PRIMARY KEY, account_id TEXT, project_id TEXT);
    CREATE TABLE r2_object_inventory (id INTEGER PRIMARY KEY, project_id TEXT);
    CREATE TABLE project_storage (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT);
    INSERT INTO moviemode_projects VALUES ('movie-owner','42');
    INSERT INTO client_projects VALUES ('client-project-owner','42');
    INSERT INTO client_apps VALUES ('client-app-owner','42');
    INSERT INTO client_workflows VALUES (1,42);
    INSERT INTO time_entries VALUES ('time-owner','acct-owner','42');
    INSERT INTO r2_object_inventory VALUES (1,'42');
    INSERT INTO project_storage VALUES ('storage-owner','tenant-owner','42');

    CREATE TABLE agentsam_plans (
      id TEXT PRIMARY KEY, linked_project_keys TEXT DEFAULT '[]', linked_todo_ids TEXT DEFAULT '[]'
    );
    INSERT INTO agentsam_plans VALUES ('plan-owner','["42","43"]','["todo-owner","todo-other"]');

    CREATE TABLE agentsam_project_context (project_key TEXT PRIMARY KEY, notes TEXT);
    INSERT INTO agentsam_project_context VALUES ('42','operational CMS binding');
  `);
  return db;
}

test('1436 adds project activity and durable ticket links without the deleted legacy metrics table', () => {
  const db = fixture();
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='project_metrics_legacy_20261028'").get().n, 0);

  db.exec(migration);

  const mapped = db.prepare('SELECT id,project_id FROM agentsam_tickets ORDER BY id').all();
  assert.deepEqual(mapped.map(row => [row.id, row.project_id]), [
    ['ticket-other','43'], ['ticket-owner','42'], ['ticket-unowned',null],
  ]);

  const project = db.prepare('SELECT last_activity_at,instructions_markdown FROM projects WHERE id=?').get('42');
  assert.equal(project.instructions_markdown, '');
  assert.equal(typeof project.last_activity_at, 'number');
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE type='trigger' AND name='update_project_timestamp'").get().n, 1);
  assert.equal(db.prepare("SELECT name FROM d1_migrations WHERE name='1436_project_lifecycle_activity_alignment.sql'").get().name, '1436_project_lifecycle_activity_alignment.sql');

  // Activity is scoped to the owning account/project, and the old metrics table is not required.
  db.prepare(`INSERT INTO agentsam_chat_sessions(conversation_id,account_id,title,project_id)
    VALUES ('chat-new','acct-owner','New chat','42')`).run();
  assert.equal(typeof db.prepare('SELECT last_activity_at FROM projects WHERE id=?').get('42').last_activity_at, 'number');
  db.close();
});

test('1436 deletes project-owned work while preserving account history and external/customer resources', () => {
  const db = fixture();
  db.exec(migration);
  db.prepare('DELETE FROM projects WHERE id=?').run('42');

  assert.equal(db.prepare('SELECT count(*) AS n FROM projects WHERE id=?').get('42').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_tickets WHERE id=?').get('ticket-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_ticket_events WHERE id=?').get('ticket-event-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_todo WHERE id=?').get('todo-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM kanban_tasks WHERE id=?').get('kanban-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM kanban_boards WHERE id=?').get('board-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM task_activity WHERE id=?').get('activity-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM task_comments WHERE id=?').get('comment-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM task_attachments WHERE id=?').get('attachment-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_links WHERE id=?').get('link-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_issues WHERE id=?').get('issue-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_draws WHERE id=?').get(1).n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_collaborators WHERE id=?').get('collab-owner').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_costs WHERE id=?').get(1).n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM project_metrics WHERE project_id=?').get('42').n, 0);

  const run = db.prepare('SELECT status,project_id FROM agentsam_workflow_runs WHERE id=?').get('run-owner');
  assert.deepEqual({ ...run }, { status: 'cancelled', project_id: null });
  const workflow = db.prepare('SELECT lifecycle,project_id,metadata_json FROM agentsam_workflows WHERE id=?').get('wf-owner');
  assert.equal(workflow.lifecycle, 'disabled');
  assert.equal(workflow.project_id, null);
  assert.equal(JSON.parse(workflow.metadata_json).schedule, undefined);

  const chat = db.prepare('SELECT project_id FROM agentsam_chat_sessions WHERE conversation_id=?').get('chat-owner');
  assert.equal(chat.project_id, null);
  const calendar = db.prepare('SELECT project_id FROM calendar_events WHERE id=?').get('event-owner');
  assert.equal(calendar.project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM moviemode_projects WHERE id=?').get('movie-owner').project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM client_projects WHERE id=?').get('client-project-owner').project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM client_apps WHERE id=?').get('client-app-owner').project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM client_workflows WHERE id=?').get(1).project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM time_entries WHERE id=?').get('time-owner').project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM r2_object_inventory WHERE id=?').get(1).project_id, null);
  assert.equal(db.prepare('SELECT project_id FROM project_storage WHERE id=?').get('storage-owner').project_id, null);

  const plan = db.prepare('SELECT linked_project_keys,linked_todo_ids FROM agentsam_plans WHERE id=?').get('plan-owner');
  assert.deepEqual(JSON.parse(plan.linked_project_keys), ['43']);
  assert.deepEqual(JSON.parse(plan.linked_todo_ids), ['todo-other']);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_memory WHERE id=?').get('mem-project').n, 0);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_memory WHERE id=?').get('mem-account').n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agentsam_memory_outbox WHERE memory_id='mem-project' AND operation='delete' AND status='pending'").get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_project_context WHERE project_key=?').get('42').n, 1);

  // Records belonging to another account/project are untouched.
  assert.equal(db.prepare('SELECT count(*) AS n FROM projects WHERE id=?').get('43').n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_tickets WHERE id=?').get('ticket-other').n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_todo WHERE id=?').get('todo-other').n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM kanban_tasks WHERE id=?').get('kanban-other').n, 1);
  db.close();
});
