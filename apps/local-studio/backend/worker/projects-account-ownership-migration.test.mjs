import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migrationUrl = new URL('../migrations/1421_projects_account_ownership.sql', import.meta.url);
const appStoreMigrationUrl = new URL('../migrations/1406_app_store_catalog_automations.sql', import.meta.url);
const skillMigrationUrl = new URL('../../../../migrations/d1/0011c_agentsam_skill_v2_backfill.sql', import.meta.url);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY);
    CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT, updated_at TEXT);
    INSERT INTO projects (id, name, updated_at) VALUES ('legacy-project', 'Legacy project', '2026-12-01');
    CREATE TABLE agentsam_capabilities (
      capability_key TEXT PRIMARY KEY, domain TEXT NOT NULL, verb TEXT NOT NULL,
      description TEXT NOT NULL, is_mutating INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1, updated_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_tools (
      id TEXT PRIMARY KEY, tool_name TEXT NOT NULL, display_name TEXT NOT NULL,
      tool_category TEXT NOT NULL, handler_type TEXT NOT NULL DEFAULT 'mcp',
      description TEXT, input_schema TEXT, output_schema TEXT,
      risk_level TEXT NOT NULL DEFAULT 'low', requires_approval INTEGER NOT NULL DEFAULT 0,
      requires_confirmation INTEGER NOT NULL DEFAULT 0, max_calls_per_session INTEGER,
      is_active INTEGER NOT NULL DEFAULT 1, is_global INTEGER DEFAULT 1,
      tool_key TEXT UNIQUE, capability_key TEXT, handler_key TEXT,
      dispatch_target TEXT NOT NULL DEFAULT 'internal',
      connector_access_class TEXT NOT NULL DEFAULT 'read', account_id TEXT,
      updated_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_tool_policy (
      tool_id TEXT PRIMARY KEY, risk_level TEXT NOT NULL DEFAULT 'low',
      requires_approval INTEGER NOT NULL DEFAULT 0, requires_confirmation INTEGER NOT NULL DEFAULT 0,
      dispatch_target TEXT NOT NULL DEFAULT 'internal',
      connector_access_class TEXT NOT NULL DEFAULT 'read',
      max_calls_per_session INTEGER, updated_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_tool_capabilities (
      tool_id TEXT NOT NULL, capability_key TEXT NOT NULL,
      requirement_type TEXT NOT NULL DEFAULT 'required',
      is_primary INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (tool_id, capability_key)
    );
    CREATE TABLE agentsam_mcp_allowlist (
      id TEXT PRIMARY KEY, user_id TEXT, workspace_id TEXT, tool_key TEXT
    );
  `);
  return db;
}

test('1421 establishes portable account ownership without guessing legacy project owners', () => {
  const db = fixture();
  try {
    const migration = readFileSync(fileURLToPath(migrationUrl), 'utf8');
    db.exec(migration);

    const columns = db.prepare("SELECT name FROM pragma_table_info('projects')").all().map(row => row.name);
    assert.ok(columns.includes('account_id'));
    assert.ok(!columns.includes('owner_account_id'));

    const index = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type='index' AND name='idx_projects_account_updated_at'",
    ).get();
    assert.ok(index?.sql);

    // Historical ownership remains unresolved until an explicit account-aware reconciliation.
    assert.equal(db.prepare("SELECT account_id FROM projects WHERE id='legacy-project'").get().account_id, null);

    const capability = db.prepare(
      "SELECT domain,verb,is_mutating,is_active FROM agentsam_capabilities WHERE capability_key='work.project.read'",
    ).get();
    assert.deepEqual({ ...capability }, { domain: 'work.project', verb: 'read', is_mutating: 0, is_active: 1 });

    const tool = db.prepare(
      "SELECT tool_key,handler_type,handler_key,capability_key,is_active,is_global,dispatch_target,connector_access_class,account_id FROM agentsam_tools WHERE id='ast_work_project_context_read'",
    ).get();
    assert.deepEqual({ ...tool }, {
      tool_key: 'work_project_context_read',
      handler_type: 'workflow',
      handler_key: 'work_project_context_read',
      capability_key: 'work.project.read',
      is_active: 1,
      is_global: 1,
      dispatch_target: 'internal',
      connector_access_class: 'read',
      account_id: null,
    });

    const policy = db.prepare(
      "SELECT risk_level,requires_approval,requires_confirmation,dispatch_target,connector_access_class,max_calls_per_session FROM agentsam_tool_policy WHERE tool_id='ast_work_project_context_read'",
    ).get();
    assert.deepEqual({ ...policy }, {
      risk_level: 'low',
      requires_approval: 0,
      requires_confirmation: 0,
      dispatch_target: 'internal',
      connector_access_class: 'read',
      max_calls_per_session: null,
    });
    assert.equal(
      db.prepare("SELECT COUNT(*) AS count FROM agentsam_tool_capabilities WHERE tool_id='ast_work_project_context_read'").get().count,
      1,
    );
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM agentsam_mcp_allowlist').get().count, 0);
  } finally {
    db.close();
  }
});

test('account-owned SDK migrations resolve account identity from canonical records', () => {
  const projectSource = readFileSync(fileURLToPath(migrationUrl), 'utf8');
  const appStoreSource = readFileSync(fileURLToPath(appStoreMigrationUrl), 'utf8');
  const skillSource = readFileSync(fileURLToPath(skillMigrationUrl), 'utf8');
  const sources = [
    ['project ownership', projectSource],
    ['App Store ownership', appStoreSource],
    ['legacy skill ownership', skillSource],
  ];

  assert.match(appStoreSource, /SELECT account_id FROM cms_sites WHERE id = 'app-store'/);
  assert.match(appStoreSource, /SELECT m\.user_id FROM cms_sites s JOIN account_memberships m/);
  assert.match(skillSource, /u\.user_key = l\.user_id/);
  assert.doesNotMatch(skillSource, /superadmin_group_id/);
  assert.match(skillSource, /COALESCE\(u\.default_account_id, u\.id\)/);

  for (const [name, source] of sources) {
    assert.doesNotMatch(source, /\bau_[a-f0-9]{12,}\b/i, name);
    assert.doesNotMatch(source, /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b/, name);
    assert.doesNotMatch(source, /\btenant_[a-z0-9]+_[a-z0-9_]+\b/i, name);
  }
});
