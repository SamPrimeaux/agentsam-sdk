import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import test from 'node:test';
import {DatabaseSync} from 'node:sqlite';

const migration = readFileSync(new URL('../migrations/1435_provider_backed_workbench_widgets.sql', import.meta.url), 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agentsam_widget_catalog (
      id TEXT PRIMARY KEY DEFAULT ('wcat_' || lower(hex(randomblob(8)))),
      widget_key TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT,
      category TEXT NOT NULL,
      version TEXT NOT NULL DEFAULT '1.0.0',
      icon_key TEXT,
      package_name TEXT,
      component_key TEXT NOT NULL,
      default_size TEXT NOT NULL DEFAULT 'small',
      supported_sizes_json TEXT NOT NULL DEFAULT '["small"]' CHECK(json_valid(supported_sizes_json)),
      required_capabilities_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(required_capabilities_json)),
      data_adapter_key TEXT,
      action_adapter_key TEXT,
      config_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(config_schema_json)),
      tags_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(tags_json)),
      is_builtin INTEGER NOT NULL DEFAULT 0,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_widget_installations (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, widget_key TEXT NOT NULL
    );
    CREATE TABLE agentsam_widget_preferences (
      installation_id TEXT PRIMARY KEY, preferences_json TEXT NOT NULL
    );
    INSERT INTO agentsam_widget_catalog (
      widget_key,name,description,category,version,icon_key,package_name,component_key,
      default_size,supported_sizes_json,required_capabilities_json,data_adapter_key,
      action_adapter_key,config_schema_json,tags_json,is_builtin,is_enabled
    ) VALUES (
      'github-activity','Old GitHub demo','Old description','glance','1.0.0','git',
      '@old/demo','DemoWidget','small','["small"]','[]',NULL,NULL,'{}','[]',1,1
    );
    INSERT INTO agentsam_widget_installations VALUES ('inst-alice','alice','github-activity');
    INSERT INTO agentsam_widget_preferences VALUES ('inst-alice','{"keep":"user-layout"}');
  `);
  return db;
}

test('1435 promotes the three provider widgets through the existing catalog and is idempotent', () => {
  const db = fixture();
  db.exec(migration);
  db.exec(migration);

  const rows = db.prepare(
    'SELECT widget_key,name,category,component_key,default_size,supported_sizes_json,required_capabilities_json,data_adapter_key,tags_json,is_builtin,is_enabled FROM agentsam_widget_catalog ORDER BY widget_key',
  ).all();
  assert.equal(rows.length, 3);

  const byKey = Object.fromEntries(rows.map(row => [row.widget_key, { ...row }]));
  assert.deepEqual(byKey['cloudflare-resources'], {
    widget_key: 'cloudflare-resources',
    name: 'Cloudflare Resources',
    category: 'glance',
    component_key: 'ProviderWidget',
    default_size: 'medium',
    supported_sizes_json: '["medium","large"]',
    required_capabilities_json: '["cloudflare.r2","cloudflare.images","cloudflare.stream"]',
    data_adapter_key: 'provider.cloudflare.resources',
    tags_json: '["cloudflare","r2","images","stream","oauth"]',
    is_builtin: 1,
    is_enabled: 1,
  });
  assert.equal(byKey['github-activity'].data_adapter_key, 'provider.github.repositories');
  assert.equal(byKey['github-activity'].name, 'GitHub Activity');
  assert.equal(byKey['google-drive-recent'].data_adapter_key, 'provider.google_drive.recent');
  assert.equal(byKey['google-drive-recent'].default_size, 'medium');

  // Catalog registration must not rewrite existing account installation or user preferences.
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_widget_installations').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM agentsam_widget_preferences').get().n, 1);
  assert.equal(db.prepare('SELECT preferences_json FROM agentsam_widget_preferences WHERE installation_id=?').get('inst-alice').preferences_json, '{"keep":"user-layout"}');
  db.close();
});
