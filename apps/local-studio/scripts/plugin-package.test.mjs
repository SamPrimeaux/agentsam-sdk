import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import { zipStore, readZip, parsePluginPackage, exportPluginPackage, applyPluginVersion, uninstallCustomMcp, compareVersions, PLUGIN_PACKAGE_SCHEMA } from '../backend/worker/plugin-package.js';

const enc = new TextEncoder();
const manifest = (over = {}) => ({ schema: PLUGIN_PACKAGE_SCHEMA, plugin_key: 'custom-abc', version: '1.1.0', display_name: 'Mine', description: 'd',
  plugin_kind: 'mcp', endpoint_url: 'https://x.example/mcp', capabilities: ['a'], oauth_scopes: ['s'], ...over });
const pkg = (m) => zipStore([{ name: 'agentsam-plugin.json', data: enc.encode(JSON.stringify(m)) }]);

function fixture() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY, plugin_key TEXT, version TEXT, display_name TEXT, description TEXT, plugin_kind TEXT,
      transport TEXT, endpoint_url TEXT, auth_type TEXT, capabilities_json TEXT, config_json TEXT, metadata_json TEXT, updated_at INTEGER);
    CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY, account_id TEXT, plugin_id TEXT, instance_key TEXT, enabled INTEGER, setup_status TEXT,
      health_status TEXT, last_error_code TEXT, last_error_message TEXT, updated_at INTEGER);
    CREATE TABLE agentsam_tools(id INTEGER PRIMARY KEY, plugin_key TEXT, account_id TEXT);
    CREATE TABLE agentsam_plugin_oauth_grants(id INTEGER PRIMARY KEY, plugin_id TEXT, account_id TEXT);`);
  sqlite.prepare(`INSERT INTO agentsam_plugins VALUES('plg_1','custom-abc','1.0.0','Mine','d','mcp','remote_jsonrpc','https://x.example/mcp','oauth','[]','{"oauth_resource":"r"}','{"custom_mcp":1}',0)`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugins VALUES('plg_2','platform','1.0.0','P','d','mcp','remote_jsonrpc','https://p.example/mcp','oauth','[]','{}','{}',0)`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations VALUES('i1','au_a','plg_1','catalog-v1',1,'connected','healthy',NULL,NULL,0)`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations VALUES('i2','au_a','plg_2','catalog-v1',1,'connected','healthy',NULL,NULL,0)`).run();
  sqlite.prepare(`INSERT INTO agentsam_tools(plugin_key,account_id) VALUES('custom-abc','au_a')`).run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_oauth_grants(plugin_id,account_id) VALUES('plg_1','au_a')`).run();
  const DB = { prepare(sql) { const s = sqlite.prepare(sql); let p = [];
      const b = { bind(...v) { p = v; return b; }, first() { return s.get(...p) ?? null; }, all() { return { results: s.all(...p) }; }, run() { return { meta: { changes: s.run(...p).changes } }; } }; return b; },
    async batch(list) { return list.map((x) => x.run()); } };
  return { sqlite, env: { DB } };
}
const rejects = (fn, code) => assert.rejects(fn, { code });

test('zip round-trips, reads deflated archives, rejects path escapes', async () => {
  const z = zipStore([{ name: 'a.txt', data: enc.encode('hello') }]);
  assert.equal(new TextDecoder().decode((await readZip(z)).get('a.txt')), 'hello');
  const data = enc.encode('x'.repeat(500)); const comp = deflateRawSync(data);
  // hand-build a deflated single-entry zip from the stored one
  const stored = zipStore([{ name: 'a.txt', data }]); const v = new DataView(stored.buffer);
  const out = new Uint8Array(stored.length - data.length + comp.length);
  const lh = 30 + 5; out.set(stored.subarray(0, lh)); out.set(comp, lh);
  const rest = stored.subarray(lh + data.length); out.set(rest, lh + comp.length);
  const o = new DataView(out.buffer);
  o.setUint16(8, 8, true); o.setUint32(18, comp.length, true);
  const cd = lh + comp.length; o.setUint16(cd + 10, 8, true); o.setUint32(cd + 20, comp.length, true);
  const eocd = out.length - 22; o.setUint32(eocd + 16, cd, true);
  assert.equal((await readZip(out)).get('a.txt').length, 500);
  await rejects(() => readZip(zipStore([{ name: '../evil', data }])), 'plugin_package_path_invalid');
});

test('manifest validation', async () => {
  assert.equal((await parsePluginPackage(pkg(manifest()))).version, '1.1.0');
  assert.equal((await parsePluginPackage(enc.encode(JSON.stringify(manifest())))).plugin_key, 'custom-abc');
  await rejects(() => parsePluginPackage(pkg(manifest({ schema: 'x' }))), 'plugin_package_schema_unsupported');
  await rejects(() => parsePluginPackage(pkg(manifest({ version: 'one' }))), 'plugin_version_invalid');
  await rejects(() => parsePluginPackage(zipStore([{ name: 'other.json', data: enc.encode('{}') }])), 'plugin_package_manifest_missing');
  await rejects(() => parsePluginPackage(new Uint8Array(0)), 'plugin_package_empty');
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
});

test('export carries the definition only and only for an installed plugin', async () => {
  const { env } = fixture();
  const out = await exportPluginPackage(env.DB, 'au_a', 'plg_1');
  assert.equal(out.filename, 'custom-abc-1.0.0.zip');
  const parsed = JSON.parse(new TextDecoder().decode((await readZip(out.bytes)).get('agentsam-plugin.json')));
  assert.equal(parsed.oauth_resource, 'r'); assert.equal(JSON.stringify(parsed).includes('token'), false);
  await rejects(() => exportPluginPackage(env.DB, 'au_b', 'plg_1'), 'plugin_installation_not_found');
});

test('upload new version: owned only, same plugin, version must advance', async () => {
  const { env, sqlite } = fixture();
  const r = await applyPluginVersion(env, 'au_a', 'plg_1', pkg(manifest()));
  assert.deepEqual(r, { pluginId: 'plg_1', version: '1.1.0', previousVersion: '1.0.0' });
  assert.equal(sqlite.prepare("SELECT version FROM agentsam_plugins WHERE id='plg_1'").get().version, '1.1.0');
  await rejects(() => applyPluginVersion(env, 'au_a', 'plg_1', pkg(manifest())), 'plugin_version_not_newer');
  await rejects(() => applyPluginVersion(env, 'au_a', 'plg_1', pkg(manifest({ version: '2.0.0', plugin_key: 'other' }))), 'plugin_package_key_mismatch');
  await rejects(() => applyPluginVersion(env, 'au_a', 'plg_1', pkg(manifest({ version: '2.0.0', endpoint_url: 'https://evil.example/mcp' }))), 'plugin_package_endpoint_mismatch');
  await rejects(() => applyPluginVersion(env, 'au_a', 'plg_2', pkg(manifest({ plugin_key: 'platform', version: '9.9.9', endpoint_url: 'https://p.example/mcp' }))), 'plugin_installation_not_found');
  await rejects(() => applyPluginVersion(env, 'au_b', 'plg_1', pkg(manifest({ version: '3.0.0' }))), 'plugin_installation_not_found');
});

test('uninstall disconnects and disables but keeps the definition', async () => {
  const { env, sqlite } = fixture();
  await uninstallCustomMcp(env, 'au_a', 'plg_1');
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_tools').get().n, 0);
  assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_plugin_oauth_grants').get().n, 0);
  const i = sqlite.prepare("SELECT enabled,setup_status FROM agentsam_plugin_installations WHERE id='i1'").get();
  assert.deepEqual({ ...i }, { enabled: 0, setup_status: 'unconfigured' });
  assert.equal(sqlite.prepare("SELECT COUNT(*) n FROM agentsam_plugins WHERE id='plg_1'").get().n, 1);
});
