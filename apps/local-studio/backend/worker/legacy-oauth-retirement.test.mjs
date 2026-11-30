import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const migration = path.join(root, 'apps/local-studio/backend/migrations/1407_retire_iam_owned_cloudflare_oauth_plugin.sql');

test('retires only the legacy IAM-owned Cloudflare OAuth plugin', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE agentsam_plugins (
      id TEXT PRIMARY KEY, plugin_key TEXT, auth_type TEXT, transport TEXT,
      endpoint_url TEXT, oauth_connect_url TEXT, settings_visible INTEGER,
      composer_visible INTEGER, updated_at INTEGER
    );
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY, plugin_id TEXT, enabled INTEGER, setup_status TEXT,
      health_status TEXT, last_error_code TEXT, last_error_message TEXT, updated_at INTEGER
    );
    INSERT INTO agentsam_plugins VALUES
      ('legacy', 'inneranimalmedia-cf-oauth', 'oauth_via_iam', 'http_rest',
       'https://dash.cloudflare.com/oauth2/auth', 'https://inneranimalmedia.com/api/oauth/cloudflare/start', 1, 1, 1),
      ('studio', 'cloudflare', 'oauth', 'http_rest',
       'https://api.cloudflare.com/client/v4', NULL, 1, 1, 1);
    INSERT INTO agentsam_plugin_installations VALUES
      ('legacy-install', 'legacy', 0, 'connected', 'unknown', NULL, NULL, 1),
      ('studio-install', 'studio', 1, 'connected', 'healthy', NULL, NULL, 1);
  `);

  const sql = fs.readFileSync(migration, 'utf8');
  db.exec(sql);
  db.exec(sql);

  const legacy = db.prepare("SELECT * FROM agentsam_plugins WHERE id='legacy'").get();
  assert.equal(legacy.settings_visible, 0);
  assert.equal(legacy.composer_visible, 0);
  assert.equal(legacy.auth_type, 'none');
  assert.equal(legacy.transport, 'none');
  assert.equal(legacy.endpoint_url, null);
  assert.equal(legacy.oauth_connect_url, null);

  const retired = db.prepare("SELECT * FROM agentsam_plugin_installations WHERE id='legacy-install'").get();
  assert.equal(retired.enabled, 0);
  assert.equal(retired.setup_status, 'disabled');
  assert.equal(retired.health_status, 'disabled');
  assert.equal(retired.last_error_code, 'legacy_oauth_provider_retired');

  const current = db.prepare("SELECT * FROM agentsam_plugins WHERE id='studio'").get();
  assert.equal(current.auth_type, 'oauth');
  assert.equal(current.settings_visible, 1);
  const currentInstall = db.prepare("SELECT * FROM agentsam_plugin_installations WHERE id='studio-install'").get();
  assert.equal(currentInstall.enabled, 1);
  assert.equal(currentInstall.health_status, 'healthy');
  db.close();
});
