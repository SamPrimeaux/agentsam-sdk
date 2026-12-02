import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { normalizePluginProfile, updatePluginProfile } from '../backend/worker/plugin-profile.js';

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
    config_json TEXT, updated_at INTEGER)`);
  const DB = {
    prepare(sql) { const stmt = sqlite.prepare(sql); let params = [];
      const b = { bind(...v) { params = v; return b; }, all() { return { results: stmt.all(...params) }; },
        run() { const r = stmt.run(...params); return { success: true, meta: { changes: r.changes } }; } };
      return b; },
    async batch(list) { sqlite.exec('BEGIN'); try { const out = list.map((s) => s.run()); sqlite.exec('COMMIT'); return out; } catch (e) { sqlite.exec('ROLLBACK'); throw e; } },
  };
  return { sqlite, DB };
}
const code = (fn) => { try { fn(); } catch (e) { return e.code; } return null; };

test('profile fields are trimmed, bounded and clearable; unknown fields and unsafe URLs are rejected', () => {
  assert.deepEqual(normalizePluginProfile({ display_name: '  Inner Animal  ', description: '', icon_url: 'https://cdn.example/logo.png' }),
    { display_name: 'Inner Animal', description: null, icon_url: 'https://cdn.example/logo.png' });
  assert.equal(normalizePluginProfile({ icon_url: '/api/media/logo.png' }).icon_url, '/api/media/logo.png');
  assert.equal(code(() => normalizePluginProfile({ enabled: true })), 'plugin_profile_field_invalid');
  assert.equal(code(() => normalizePluginProfile({ display_name: 'x'.repeat(81) })), 'plugin_profile_display_name_too_long');
  assert.equal(code(() => normalizePluginProfile({ icon_url: 'http://insecure.example/a.png' })), 'plugin_profile_icon_url_invalid');
  assert.equal(code(() => normalizePluginProfile({ icon_url: '//evil.example/a.png' })), 'plugin_profile_icon_url_invalid');
  assert.equal(code(() => normalizePluginProfile({ icon_url: 'https://u:p@evil.example/a.png' })), 'plugin_profile_icon_url_invalid');
  assert.equal(code(() => normalizePluginProfile([])), 'plugin_profile_invalid');
});

test('updates only the calling account, merges with existing config, and clears with null', async () => {
  const { sqlite, DB } = fixture();
  sqlite.prepare('INSERT INTO agentsam_plugin_installations VALUES (?,?,?,?,0)').run('i1', 'au_a', 'plg_1', JSON.stringify({ keep: 1, profile: { description: 'old' } }));
  sqlite.prepare('INSERT INTO agentsam_plugin_installations VALUES (?,?,?,?,0)').run('i2', 'au_b', 'plg_1', '{}');
  await updatePluginProfile(DB, 'au_a', 'plg_1', { display_name: 'Studio', icon_url: 'https://cdn.example/l.png' });
  const a = JSON.parse(sqlite.prepare("SELECT config_json FROM agentsam_plugin_installations WHERE id='i1'").get().config_json);
  assert.deepEqual(a, { keep: 1, profile: { description: 'old', display_name: 'Studio', icon_url: 'https://cdn.example/l.png' } });
  assert.equal(sqlite.prepare("SELECT config_json FROM agentsam_plugin_installations WHERE id='i2'").get().config_json, '{}');
  await updatePluginProfile(DB, 'au_a', 'plg_1', { display_name: null, description: '', icon_url: null });
  const cleared = JSON.parse(sqlite.prepare("SELECT config_json FROM agentsam_plugin_installations WHERE id='i1'").get().config_json);
  assert.deepEqual(cleared, { keep: 1 });
});

test('a plugin the account has not installed cannot be curated', async () => {
  const { DB } = fixture();
  await assert.rejects(() => updatePluginProfile(DB, 'au_a', 'plg_missing', { display_name: 'X' }), { code: 'plugin_installation_not_found' });
});
