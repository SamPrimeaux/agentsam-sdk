import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  FIRST_PARTY_NATIVE_CONTAINER_PLUGINS,
  installFirstPartyNativeContainer,
  projectPlatformPluginDefinitions,
} from './plugin-discovery.js';

const migration = readFileSync(
  new URL('../migrations/1494_apple_container_native_plugin.sql', import.meta.url), 'utf8');
const canonical = readFileSync(
  new URL('../migrations/1496_apple_container_plugin_canonical.sql', import.meta.url), 'utf8');

test('1494+1496 one canonical Apple container plugin, guided setup, daemon actions Apple container with its daemon actions, not zero actions', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE agentsam_plugins (
    id TEXT PRIMARY KEY DEFAULT ('plg_' || lower(hex(randomblob(8)))),
    plugin_key TEXT UNIQUE, family_key TEXT, provider_key TEXT, plugin_kind TEXT,
    category TEXT, display_name TEXT, short_name TEXT, description TEXT,
    transport TEXT, auth_type TEXT, capabilities_json TEXT, tool_lanes_json TEXT,
    metadata_json TEXT, config_json TEXT, updated_at INTEGER, sort_priority INTEGER, composer_visible INTEGER,
    settings_visible INTEGER, health_strategy TEXT
  )`);
  db.exec(migration);
  db.exec(migration); // idempotent
  db.exec(`INSERT INTO agentsam_plugins(plugin_key,provider_key,plugin_kind,display_name,capabilities_json,metadata_json,config_json,composer_visible,settings_visible)
    VALUES('apple-container','apple','native','Apple Container','["container.read"]','{}','{}',1,1);
    CREATE TABLE agentsam_plugin_installations(account_id TEXT,plugin_id TEXT,instance_key TEXT);
    CREATE TABLE agentsam_plugin_oauth_grants(plugin_id TEXT);
    CREATE TABLE agentsam_plugin_oauth_states(plugin_id TEXT);
    CREATE TABLE agentsam_tools(plugin_key TEXT);`);
  db.exec(canonical); db.exec(canonical); // idempotent merge
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agentsam_plugins WHERE plugin_key LIKE '%apple-container'").get().n,1);
  const row = db.prepare(
    "SELECT * FROM agentsam_plugins WHERE plugin_key='apple-container'").get();
  assert.ok(row, 'apple container plugin row');
  assert.equal(row.provider_key, 'apple_container');
  assert.equal(row.plugin_kind, 'native');
  assert.equal(row.settings_visible, 1);
  const capabilities = JSON.parse(row.capabilities_json);
  assert.ok(capabilities.includes('container.read'));
  assert.deepEqual(capabilities.slice(3), [
    'apple_container.health',
    'apple_container.setup',
    'apple_container.sandbox.create',
    'apple_container.terminal.connect',
    'apple_container.logs.read',
    'apple_container.lifecycle.manage',
  ]);
  const [projected] = projectPlatformPluginDefinitions([{ ...row, installations: 0 }], []);
  assert.equal(projected.name, 'Apple container');
  assert.equal(projected.capabilities.length, 9);
  assert.equal(JSON.parse(row.metadata_json).setup.guided, true);
  // Installing never claims a healthy engine or a cloud connect path.
  assert.equal(projected.connectable, false);
  assert.equal(projected.readiness, 'definition_only');
});

test('apple container installs like Docker: account-scoped, host authorization still required', async () => {
  assert.deepEqual(Object.keys(FIRST_PARTY_NATIVE_CONTAINER_PLUGINS).sort(),
    ['agentsam-docker-engine', 'apple-container']);
  const writes = [];
  const env = { DB: { prepare(sql) {
    return {
      bind(...args) {
        return {
          async first() { return { id: 'plg_apple' }; },
          async run() { writes.push({ sql, args }); return { meta: { changes: 1 } }; },
        };
      },
    };
  } } };
  const result = await installFirstPartyNativeContainer(env, 'acct_1', 'apple-container');
  assert.equal(result.installed, true);
  assert.equal(result.authorization, 'host_required');
  assert.equal(result.setup_status, 'configured');
  assert.deepEqual(writes[0].args, ['acct_1', 'plg_apple', 'apple-container-v1']);
  await assert.rejects(
    installFirstPartyNativeContainer(env, 'acct_1', 'agentsam-nope'),
    /plugin_catalog_key_invalid/);
});
