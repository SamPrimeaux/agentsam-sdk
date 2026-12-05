import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migrationUrl = new URL('../migrations/1438_agentsam_plugin_oauth_unification.sql', import.meta.url);

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE agentsam_plugins(
      id TEXT PRIMARY KEY, plugin_key TEXT UNIQUE NOT NULL, provider_key TEXT NOT NULL,
      plugin_kind TEXT NOT NULL, composer_visible INTEGER NOT NULL DEFAULT 1,
      settings_visible INTEGER NOT NULL DEFAULT 1, config_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind) VALUES
      ('plg_rc','agentsam-rc','agentsam','mcp'),
      ('plg_gmail','google-gmail','google_gmail','oauth'),
      ('plg_drive','google-drive','google_drive','oauth'),
      ('plg_calendar','google-calendar','google_calendar','oauth'),
      ('plg_github','github','github','oauth'),
      ('plg_cf','cloudflare','cloudflare','oauth'),
      ('plg_cf_dev','cloudflare-developer-platform','cloudflare','oauth'),
      ('plg_cf_images','cloudflare-images','cloudflare','oauth');

    CREATE TABLE agentsam_plugin_installations(
      id TEXT PRIMARY KEY DEFAULT ('pinst_' || lower(hex(randomblob(8)))),
      account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, instance_key TEXT NOT NULL DEFAULT 'default',
      enabled INTEGER NOT NULL DEFAULT 1, setup_status TEXT NOT NULL DEFAULT 'unconfigured',
      secret_ref TEXT, resource_scope_json TEXT NOT NULL DEFAULT '{}', config_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      health_status TEXT NOT NULL DEFAULT 'unknown', last_health_at INTEGER, last_healthy_at INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0, avg_latency_ms REAL,
      last_error_code TEXT, last_error_message TEXT,
      composer_visible INTEGER NOT NULL DEFAULT 1, settings_visible INTEGER NOT NULL DEFAULT 1,
      UNIQUE(account_id,plugin_id,instance_key)
    );

    CREATE TABLE agentsam_plugin_oauth_states(
      state_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL,
      client_id TEXT NOT NULL, verifier_ciphertext TEXT NOT NULL, scopes_json TEXT NOT NULL,
      resource_url TEXT NOT NULL, redirect_uri TEXT NOT NULL, source_client TEXT NOT NULL DEFAULT 'web',
      expires_at INTEGER NOT NULL, consumed_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    INSERT INTO agentsam_plugin_oauth_states(
      state_hash,account_id,plugin_id,client_id,verifier_ciphertext,scopes_json,
      resource_url,redirect_uri,expires_at
    ) VALUES(
      'state_hash','au_owner','agentsam-rc','mcp-client','old-state-ciphertext',
      '["mcp.read"]','https://mcp.example.test','https://studio.example.test/api/plugins/oauth/callback',9999999999
    );

    CREATE TABLE agentsam_plugin_oauth_grants(
      account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, client_id TEXT NOT NULL,
      resource_url TEXT NOT NULL, issuer_url TEXT NOT NULL, credentials_ciphertext TEXT NOT NULL,
      scopes_json TEXT NOT NULL, expires_at INTEGER NOT NULL,
      connected_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      PRIMARY KEY(account_id,plugin_id)
    );
    INSERT INTO agentsam_plugin_oauth_grants(
      account_id,plugin_id,client_id,resource_url,issuer_url,credentials_ciphertext,scopes_json,expires_at
    ) VALUES(
      'au_owner','agentsam-rc','mcp-client','https://mcp.example.test','https://mcp.example.test',
      'legacy-mcp-ciphertext','["mcp.read"]',9999999999
    );

    CREATE TABLE user_oauth_tokens(
      account_id TEXT NOT NULL, oauth_owner TEXT NOT NULL DEFAULT 'inneranimalmedia',
      oauth_client_id TEXT NOT NULL DEFAULT 'legacy-inneranimalmedia',
      provider TEXT NOT NULL, account_identifier TEXT NOT NULL DEFAULT '',
      expires_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      access_token_encrypted TEXT, refresh_token_encrypted TEXT, scopes TEXT, metadata_json TEXT,
      is_active INTEGER NOT NULL DEFAULT 1, revoked_at INTEGER,
      last_refresh_at INTEGER, last_refresh_error_code TEXT,
      refresh_failure_count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY(account_id,oauth_owner,provider,account_identifier)
    );

    INSERT INTO agentsam_plugin_installations(
      id,account_id,plugin_id,instance_key,enabled,setup_status,secret_ref
    ) VALUES(
      'pinst_gmail','au_owner','plg_gmail','sam@example.com',0,'connected',
      'oauth:google_gmail:sam@example.com'
    );
    INSERT INTO agentsam_plugin_installations(
      id,account_id,plugin_id,instance_key,enabled,setup_status,secret_ref
    ) VALUES(
      'pinst_old_gmail','au_owner','plg_gmail','old@example.com',0,'connected',
      'oauth:google_gmail:old@example.com'
    );
    INSERT INTO agentsam_plugin_installations(
      id,account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,resource_scope_json
    ) VALUES(
      'pinst_cf_images','au_owner','plg_cf_images','cloudflare:0123456789abcdef0123456789abcdef',
      1,'configured','oauth:cloudflare:0123456789abcdef0123456789abcdef',
      '{"owner":"account","provider":"cloudflare","account_identifier":"0123456789abcdef0123456789abcdef","oauth_connection_table":"user_oauth_tokens"}'
    );

    INSERT INTO user_oauth_tokens(
      account_id,oauth_owner,oauth_client_id,provider,account_identifier,expires_at,
      access_token_encrypted,refresh_token_encrypted,scopes,metadata_json,is_active
    ) VALUES(
      'au_owner','local-studio','google-client','google_gmail','sam@example.com',2000000000,
      'encrypted-access','encrypted-refresh','openid email https://www.googleapis.com/auth/gmail.send',
      '{"email":"sam@example.com","display":"Sam"}',1
    );
    INSERT INTO user_oauth_tokens(
      account_id,oauth_owner,oauth_client_id,provider,account_identifier,expires_at,
      access_token_encrypted,refresh_token_encrypted,scopes,metadata_json,is_active
    ) VALUES(
      'au_owner','local-studio','google-client','google_gmail','old@example.com',2000000000,
      'inactive-access','inactive-refresh','openid email','{"email":"old@example.com"}',0
    );
    INSERT INTO user_oauth_tokens(
      account_id,oauth_owner,oauth_client_id,provider,account_identifier,expires_at,
      access_token_encrypted,refresh_token_encrypted,scopes,metadata_json,is_active
    ) VALUES(
      'au_owner','local-studio','cf-client','cloudflare','0123456789abcdef0123456789abcdef',2000000000,
      'encrypted-cf-access','encrypted-cf-refresh','offline_access account-settings.read',
      '{"display":"Cloudflare Account"}',1
    );
    INSERT INTO user_oauth_tokens(
      account_id,oauth_owner,oauth_client_id,provider,account_identifier,
      access_token_encrypted,refresh_token_encrypted,scopes,metadata_json,is_active
    ) VALUES(
      'au_owner','inneranimalmedia','legacy-inneranimalmedia','supabase','supabase',
      'unused-access','unused-refresh','openid profile','{}',0
    );
  `);
  return db;
}

test('1438 makes plugin grants the connection authority and migrates existing OAuth credentials safely', () => {
  const db = fixture();
  db.exec(readFileSync(migrationUrl, 'utf8'));

  const grantColumns = new Set(db.prepare('PRAGMA table_info(agentsam_plugin_oauth_grants)').all().map((row) => row.name));
  for (const column of [
    'id','installation_id','grant_kind','provider_key','provider_account_id',
    'credential_format','revoked_at','last_refresh_error_code','metadata_json',
  ]) assert.equal(grantColumns.has(column), true, column);

  const grants = db.prepare(
    'SELECT grant_kind,provider_key,provider_account_id,credential_format,credentials_ciphertext,installation_id FROM agentsam_plugin_oauth_grants ORDER BY grant_kind,provider_key',
  ).all();
  assert.equal(grants.length, 3);
  assert.deepEqual(grants.map((row) => [row.grant_kind,row.provider_key,row.credential_format]).sort(), [
    ['provider','cloudflare','legacy_user_oauth_v1'],
    ['provider','google_gmail','legacy_user_oauth_v1'],
    ['remote_plugin','agentsam','legacy_remote_mcp_v1'],
  ]);
  const gmail = grants.find((row) => row.provider_key === 'google_gmail');
  assert.equal(gmail.provider_account_id, 'sam@example.com');
  assert.match(gmail.credentials_ciphertext, /encrypted-access/);
  assert.match(gmail.credentials_ciphertext, /encrypted-refresh/);
  assert.doesNotMatch(gmail.credentials_ciphertext, /plain-access-token/);

  const gmailInstall = db.prepare(
    'SELECT id,enabled,setup_status,secret_ref FROM agentsam_plugin_installations WHERE id=?',
  ).get(gmail.installation_id);
  assert.deepEqual(
    [gmailInstall.id,gmailInstall.enabled,gmailInstall.setup_status,gmailInstall.secret_ref],
    ['pinst_gmail',0,'connected',`plugin-oauth-grant:${db.prepare('SELECT id FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(gmail.installation_id).id}`],
  );

  const staleInstall = db.prepare(
    'SELECT setup_status,secret_ref FROM agentsam_plugin_installations WHERE id=?',
  ).get('pinst_old_gmail');
  assert.deepEqual([staleInstall.setup_status,staleInstall.secret_ref],['unconfigured',null]);

  const cloudflareGrant = grants.find((row) => row.provider_key === 'cloudflare');
  const sharedCloudflare = db.prepare(
    'SELECT secret_ref,resource_scope_json FROM agentsam_plugin_installations WHERE id=?',
  ).get('pinst_cf_images');
  assert.equal(sharedCloudflare.secret_ref, `plugin-oauth-grant:${db.prepare('SELECT id FROM agentsam_plugin_oauth_grants WHERE installation_id=?').get(cloudflareGrant.installation_id).id}`);
  const scope = JSON.parse(sharedCloudflare.resource_scope_json);
  assert.equal(scope.credential_authority,'agentsam_plugin_oauth_grants');
  assert.equal(Object.hasOwn(scope,'oauth_connection_table'),false);

  const state = db.prepare(
    'SELECT plugin_id,installation_id,flow_kind,provider_key,state_format FROM agentsam_plugin_oauth_states WHERE state_hash=?',
  ).get('state_hash');
  assert.deepEqual(
    [state.plugin_id,state.flow_kind,state.provider_key,state.state_format],
    ['plg_rc','remote_plugin','agentsam','legacy_plugin_v1'],
  );
  assert.ok(state.installation_id);

  const gmailConfig = JSON.parse(db.prepare(
    "SELECT config_json FROM agentsam_plugins WHERE plugin_key='google-gmail'",
  ).get().config_json);
  assert.ok(gmailConfig.oauth_permissions.default_scopes.includes('https://www.googleapis.com/auth/gmail.send'));

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_oauth_tokens').get().n,4);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  db.close();
});
