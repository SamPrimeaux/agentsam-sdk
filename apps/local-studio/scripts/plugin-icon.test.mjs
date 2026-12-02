import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { sniffImage, savePluginIcon, readPluginIcon, clearPluginIcon, PLUGIN_ICON_MAX_BYTES } from '../backend/worker/plugin-icon.js';

const png = () => { const b = new Uint8Array(64); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b; };
function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY, account_id TEXT, plugin_id TEXT, config_json TEXT, updated_at INTEGER)');
  sqlite.prepare("INSERT INTO agentsam_plugin_installations VALUES('i1','au_a','plg_1','{}',0)").run();
  const DB = { prepare(sql) { const s = sqlite.prepare(sql); let p = [];
    const b = { bind(...v) { p = v; return b; }, first() { return s.get(...p) ?? null; }, all() { return { results: s.all(...p) }; }, run() { return { meta: { changes: s.run(...p).changes } }; } }; return b; },
    async batch(list) { return list.map((x) => x.run()); } };
  const store = new Map();
  const ARTIFACTS = { async put(k, v, o) { store.set(k, { body: v, httpMetadata: o.httpMetadata }); }, async get(k) { return store.get(k) || null; }, async delete(k) { store.delete(k); } };
  return { sqlite, store, env: { DB, ARTIFACTS } };
}
const config = (sqlite) => JSON.parse(sqlite.prepare("SELECT config_json FROM agentsam_plugin_installations WHERE id='i1'").get().config_json);

test('only real raster images are accepted; svg and unknown bytes are refused', () => {
  assert.equal(sniffImage(png()), 'image/png');
  assert.equal(sniffImage(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(sniffImage(new Uint8Array(20)), null);
});

test('saving stores the image under the account and points the profile at the served url', async () => {
  const { env, store, sqlite } = fixture();
  const out = await savePluginIcon(env, 'au_a', 'plg_1', 'light', png());
  assert.ok(store.has('plugin-icons/v1/au_a/plg_1/light'));
  assert.match(out.url, /^\/api\/plugins\/plg_1\/icon\?variant=light&v=[0-9a-f]{10}$/);
  assert.equal(config(sqlite).profile.icon_url, out.url);
  await savePluginIcon(env, 'au_a', 'plg_1', 'dark', png());
  assert.match(config(sqlite).profile.icon_dark_url, /variant=dark/);
});

test('rejects oversize, wrong type, bad variant, other accounts', async () => {
  const { env } = fixture();
  await assert.rejects(() => savePluginIcon(env, 'au_a', 'plg_1', 'light', new Uint8Array(PLUGIN_ICON_MAX_BYTES + 1)), { code: 'plugin_icon_too_large' });
  await assert.rejects(() => savePluginIcon(env, 'au_a', 'plg_1', 'light', new Uint8Array(40)), { code: 'plugin_icon_type_unsupported' });
  await assert.rejects(() => savePluginIcon(env, 'au_a', 'plg_1', 'huge', png()), { code: 'plugin_icon_variant_invalid' });
  await assert.rejects(() => savePluginIcon(env, 'au_b', 'plg_1', 'light', png()), { code: 'plugin_installation_not_found' });
  await assert.rejects(() => readPluginIcon(env, 'au_b', 'plg_1', 'light'), { code: 'plugin_installation_not_found' });
});

test('reads back for the owner and clearing removes objects and profile urls', async () => {
  const { env, store, sqlite } = fixture();
  await savePluginIcon(env, 'au_a', 'plg_1', 'light', png());
  assert.equal((await readPluginIcon(env, 'au_a', 'plg_1', 'light')).contentType, 'image/png');
  await clearPluginIcon(env, 'au_a', 'plg_1');
  assert.equal(store.size, 0);
  assert.equal(config(sqlite).profile, undefined);
  await assert.rejects(() => readPluginIcon(env, 'au_a', 'plg_1', 'light'), { code: 'plugin_icon_not_found' });
});
