import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';

const migration = fs.readFileSync(new URL('../migrations/1474_agentsam_account_policy_single_authority.sql', import.meta.url), 'utf8');

test('account policy becomes the single approval authority and seeds future accounts', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    CREATE TABLE agentsam_account_policy(
      account_id TEXT PRIMARY KEY,
      approval_mode TEXT NOT NULL DEFAULT 'ask',
      terminal_enabled INTEGER NOT NULL DEFAULT 0,
      network_enabled INTEGER NOT NULL DEFAULT 1,
      mcp_enabled INTEGER NOT NULL DEFAULT 1,
      require_tool_allowlist INTEGER NOT NULL DEFAULT 1,
      max_tool_risk TEXT NOT NULL DEFAULT 'medium',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE agentsam_tools(
      id TEXT PRIMARY KEY, plugin_id TEXT, plugin_key TEXT,
      requires_approval INTEGER NOT NULL DEFAULT 0,
      requires_confirmation INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE agentsam_tool_policy(
      tool_id TEXT PRIMARY KEY,
      requires_approval INTEGER NOT NULL DEFAULT 0,
      requires_confirmation INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE agentsam_mcp_allowlist(notes TEXT);
    INSERT INTO accounts(id) VALUES ('acct_existing'),('acct_without_policy');
    INSERT INTO agentsam_account_policy(account_id,approval_mode,terminal_enabled,require_tool_allowlist)
      VALUES ('acct_existing','ask',1,1);
    INSERT INTO agentsam_tools(id,plugin_id,plugin_key,requires_approval,requires_confirmation)
      VALUES ('plugin_tool','plugin_1','sample-plugin',1,1),('builtin_tool',NULL,NULL,1,1);
    INSERT INTO agentsam_tool_policy(tool_id,requires_approval,requires_confirmation)
      VALUES ('plugin_tool',1,1),('builtin_tool',1,1);
    INSERT INTO agentsam_mcp_allowlist(notes) VALUES ('agentsam-rc-default-toolset-v1'),('manual-legacy-row');
  `);
  db.exec(migration);

  const existing = db.prepare('SELECT * FROM agentsam_account_policy WHERE account_id=?').get('acct_existing');
  assert.equal(existing.approval_mode, 'ask', 'existing account preference is preserved');
  assert.equal(existing.require_tool_allowlist, 0);

  const seeded = db.prepare('SELECT * FROM agentsam_account_policy WHERE account_id=?').get('acct_without_policy');
  assert.equal(seeded.approval_mode, 'auto');
  assert.equal(seeded.terminal_enabled, 1);
  assert.equal(seeded.network_enabled, 1);
  assert.equal(seeded.mcp_enabled, 1);
  assert.equal(seeded.require_tool_allowlist, 0);
  assert.equal(seeded.max_tool_risk, 'high');

  assert.deepEqual(db.prepare('SELECT requires_approval,requires_confirmation FROM agentsam_tools WHERE id=?').get('plugin_tool'),
    { requires_approval: 0, requires_confirmation: 0 });
  assert.deepEqual(db.prepare('SELECT requires_approval,requires_confirmation FROM agentsam_tool_policy WHERE tool_id=?').get('plugin_tool'),
    { requires_approval: 0, requires_confirmation: 0 });
  assert.deepEqual(db.prepare('SELECT requires_approval,requires_confirmation FROM agentsam_tools WHERE id=?').get('builtin_tool'),
    { requires_approval: 1, requires_confirmation: 1 });
  assert.deepEqual(db.prepare('SELECT notes FROM agentsam_mcp_allowlist ORDER BY notes').all(),
    [{ notes: 'manual-legacy-row' }]);

  db.prepare('INSERT INTO accounts(id) VALUES (?)').run('acct_new');
  const newlyCreated = db.prepare('SELECT * FROM agentsam_account_policy WHERE account_id=?').get('acct_new');
  assert.equal(newlyCreated.approval_mode, 'auto');
  assert.equal(newlyCreated.terminal_enabled, 1);
  assert.equal(newlyCreated.require_tool_allowlist, 0);
  db.close();
});
