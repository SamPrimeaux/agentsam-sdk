import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';

const migration = readFileSync(new URL('../migrations/1460_agentsam_rc_oauth_tenant_retirement.sql', import.meta.url), 'utf8');

function columns(db, table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

test('RC OAuth tenant retirement preserves account ownership and authorization history', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE auth_users (id TEXT PRIMARY KEY);
    CREATE TABLE accounts (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL DEFAULT 'human',
      display_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      plan TEXT NOT NULL DEFAULT 'free',
      timezone TEXT NOT NULL DEFAULT 'America/Chicago',
      meta_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TRIGGER trg_accounts_requires_auth_user
    BEFORE INSERT ON accounts
    FOR EACH ROW
    WHEN NEW.id IS NOT NULL
    BEGIN
      SELECT RAISE(ABORT, 'accounts.id must match an existing auth_users.id')
      WHERE NOT EXISTS (SELECT 1 FROM auth_users WHERE id = NEW.id);
    END;
    CREATE TABLE agentsam_plugins (
      id TEXT PRIMARY KEY,
      plugin_key TEXT NOT NULL UNIQUE,
      oauth_connect_url TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER
    );
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      setup_status TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER
    );
    CREATE TABLE agentsam_plugin_oauth_grants (
      id TEXT PRIMARY KEY,
      installation_id TEXT NOT NULL,
      revoked_at INTEGER
    );
    CREATE TABLE agentsam_plugin_oauth_states (
      plugin_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      client_id TEXT NOT NULL,
      consumed_at INTEGER,
      PRIMARY KEY(plugin_id,client_id)
    );
    CREATE TABLE oauth_clients (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL UNIQUE,
      owner_account_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      name TEXT NOT NULL
    );
    CREATE INDEX idx_oauth_clients_tenant ON oauth_clients(tenant_id);
    CREATE TABLE oauth_authorizations (
      id TEXT PRIMARY KEY,
      client_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      tenant_id TEXT NOT NULL,
      account_id TEXT,
      client_pk TEXT,
      resource_id TEXT,
      status TEXT NOT NULL,
      authorization_code_hash TEXT
    );
    INSERT INTO agentsam_plugins(id,plugin_key,oauth_connect_url,metadata_json,updated_at)
      VALUES ('plg_rc','agentsam-rc','https://agentsam.inneranimalmedia.com/oauth/mcp/connect',
        '{"connect_label":"Connect AgentSam","connect_url":"https://agentsam.inneranimalmedia.com/oauth/mcp/connect","docs_url":"https://agentsam.inneranimalmedia.com/oauth/mcp/connect"}',0);
    INSERT INTO agentsam_plugin_installations(id,account_id,plugin_id,enabled,setup_status,config_json)
      VALUES ('pinst_rc','account_1','plg_rc',0,'unconfigured','{"user_disabled":1}');
    INSERT INTO agentsam_plugin_oauth_states(plugin_id,account_id,client_id,consumed_at)
      VALUES ('plg_rc','account_1','mcpc_0123456789abcdef0123456789abcdef',NULL);
    INSERT INTO oauth_clients(id,client_id,owner_account_id,tenant_id,name)
      VALUES ('client_internal','agentsam_dcr_fixture','system_dcr','tenant_inneranimalmedia','AgentSam RC');
    INSERT INTO oauth_authorizations(id,client_id,user_id,tenant_id,account_id,client_pk,resource_id,status,authorization_code_hash)
      VALUES ('auth_1','agentsam_dcr_fixture','actor_1','tenant_inneranimalmedia','account_1','client_internal','resource_1','approved','hash_1');
  `);

  db.exec(migration);

  assert.deepEqual(
    { ...db.prepare("SELECT id,type,display_name,status,plan,timezone FROM accounts WHERE id='system_dcr'").get() },
    { id: 'system_dcr', type: 'system', display_name: 'AgentSam OAuth Client Registry', status: 'active', plan: 'free', timezone: 'UTC' },
  );
  const accountTrigger = db.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_accounts_requires_auth_user'").get().sql;
  assert.match(accountTrigger, /NEW\.type <> 'system'/);
  assert.throws(
    () => db.prepare("INSERT INTO accounts(id,type,display_name) VALUES('orphan_human','human','Orphan')").run(),
    /accounts.id must match an existing auth_users.id/,
  );
  db.prepare("INSERT INTO accounts(id,type,display_name) VALUES('system_test','system','System Test')").run();

  const plugin = db.prepare("SELECT oauth_connect_url,metadata_json FROM agentsam_plugins WHERE plugin_key='agentsam-rc'").get();
  assert.equal(plugin.oauth_connect_url, null);
  const pluginMetadata = JSON.parse(plugin.metadata_json);
  assert.equal(pluginMetadata.connect_label, 'Connect AgentSam');
  assert.equal('connect_url' in pluginMetadata, false);
  assert.equal('docs_url' in pluginMetadata, false);
  assert.ok(db.prepare("SELECT consumed_at FROM agentsam_plugin_oauth_states WHERE plugin_id='plg_rc'").get().consumed_at);
  const installation = db.prepare("SELECT enabled,setup_status,config_json FROM agentsam_plugin_installations WHERE id='pinst_rc'").get();
  assert.equal(installation.enabled, 0);
  assert.equal(installation.setup_status, 'unconfigured');
  assert.equal(JSON.parse(installation.config_json).user_disabled, undefined);

  assert.equal(columns(db, 'oauth_clients').includes('tenant_id'), false);
  assert.equal(columns(db, 'oauth_authorizations').includes('tenant_id'), false);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_oauth_clients_tenant'").get(), undefined);

  assert.deepEqual(
    { ...db.prepare('SELECT id,client_id,owner_account_id,name FROM oauth_clients').get() },
    { id: 'client_internal', client_id: 'agentsam_dcr_fixture', owner_account_id: 'system_dcr', name: 'AgentSam RC' },
  );
  assert.deepEqual(
    { ...db.prepare('SELECT id,client_id,user_id,account_id,client_pk,resource_id,status,authorization_code_hash FROM oauth_authorizations').get() },
    { id: 'auth_1', client_id: 'agentsam_dcr_fixture', user_id: 'actor_1', account_id: 'account_1', client_pk: 'client_internal', resource_id: 'resource_1', status: 'approved', authorization_code_hash: 'hash_1' },
  );
});
