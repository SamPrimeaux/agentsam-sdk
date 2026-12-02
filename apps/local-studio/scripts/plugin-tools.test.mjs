import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { listPluginTools } from '../backend/worker/plugin-tools.js';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY, plugin_key TEXT);
    CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY, account_id TEXT, plugin_id TEXT);
    CREATE TABLE agentsam_tools(tool_name TEXT, display_name TEXT, description TEXT, risk_level TEXT, requires_approval INTEGER,
      is_active INTEGER, is_global INTEGER, account_id TEXT, plugin_key TEXT, sort_priority INTEGER);`);
  sqlite.prepare("INSERT INTO agentsam_plugins VALUES('plg_1','k1')").run();
  sqlite.prepare("INSERT INTO agentsam_plugin_installations VALUES('i1','au_a','plg_1')").run();
  const add = sqlite.prepare('INSERT INTO agentsam_tools VALUES (?,?,?,?,?,?,?,?,?,?)');
  add.run('read_a', 'Read A', 'reads', 'read', 0, 1, 0, 'au_a', 'k1', 50);
  add.run('write_b', null, null, 'write', 1, 1, 0, 'au_a', 'k1', 50);
  add.run('other_acct', null, null, 'read', 0, 1, 0, 'au_b', 'k1', 50);
  add.run('inactive', null, null, 'read', 0, 0, 0, 'au_a', 'k1', 50);
  add.run('shared', null, null, 'read', 0, 1, 1, null, 'k1', 50);
  const DB = { prepare(sql) { const s = sqlite.prepare(sql); let p = [];
    const b = { bind(...v) { p = v; return b; }, first() { return s.get(...p) ?? null; }, all() { return { results: s.all(...p) }; } }; return b; } };
  return DB;
}

test('lists this account\'s active tools plus shared ones, grouped by access', async () => {
  const out = await listPluginTools(fixture(), 'au_a', 'plg_1');
  assert.deepEqual(out.tools.map((t) => t.name).sort(), ['read_a', 'shared', 'write_b']);
  assert.equal(out.read, 2); assert.equal(out.write, 1);
  assert.equal(out.tools.find((t) => t.name === 'write_b').requiresApproval, true);
});

test('an account without the plugin installed gets nothing', async () => {
  await assert.rejects(() => listPluginTools(fixture(), 'au_b', 'plg_1'), { code: 'plugin_installation_not_found' });
  await assert.rejects(() => listPluginTools(fixture(), 'au_a', 'nope'), { code: 'plugin_id_invalid' });
});
