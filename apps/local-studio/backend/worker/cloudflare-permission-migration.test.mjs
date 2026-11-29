import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const migration = readFileSync(new URL('../migrations/1404_cloudflare_permission_plugin_families.sql', import.meta.url), 'utf8');

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec([
    "CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY DEFAULT ('plg_' || lower(hex(randomblob(8)))), plugin_key TEXT UNIQUE, family_key TEXT, version TEXT, provider_key TEXT, plugin_kind TEXT, category TEXT, display_name TEXT, short_name TEXT, description TEXT, mention_aliases_json TEXT, endpoint_url TEXT, transport TEXT, auth_type TEXT, oauth_connect_url TEXT, capabilities_json TEXT, tool_lanes_json TEXT, config_json TEXT, metadata_json TEXT, icon_fit TEXT, composer_visible INTEGER, settings_visible INTEGER, sort_priority INTEGER, health_strategy TEXT, updated_at INTEGER);",
    'CREATE TABLE agentsam_capabilities (capability_key TEXT PRIMARY KEY, domain TEXT, verb TEXT, description TEXT, is_mutating INTEGER, is_active INTEGER, created_at INTEGER, updated_at INTEGER);',
    'CREATE TABLE agentsam_tools (id TEXT PRIMARY KEY, plugin_id TEXT, plugin_key TEXT, tool_key TEXT, tool_name TEXT, handler_key TEXT);',
    'CREATE TABLE agentsam_plugin_health_checks (id TEXT PRIMARY KEY, plugin_id TEXT, plugin_key TEXT);',
    'CREATE TABLE user_oauth_tokens (account_id TEXT, provider TEXT, account_identifier TEXT, scopes TEXT, is_active INTEGER, revoked_at INTEGER, oauth_owner TEXT, oauth_client_id TEXT, refresh_token_encrypted TEXT, last_refresh_error_code TEXT, updated_at INTEGER);',
    'CREATE TABLE agentsam_plugin_installations (account_id TEXT, plugin_id TEXT, instance_key TEXT, enabled INTEGER, setup_status TEXT, secret_ref TEXT, resource_scope_json TEXT, config_json TEXT, health_status TEXT, last_error_code TEXT, composer_visible INTEGER, settings_visible INTEGER, updated_at INTEGER, UNIQUE(account_id, plugin_id, instance_key));',
  ].join('\n'));
  db.prepare('INSERT INTO agentsam_plugins (id,plugin_key,provider_key,plugin_kind,config_json,metadata_json,composer_visible,settings_visible) VALUES (?,?,?,?,?,?,?,?)')
    .run('plg_runtime', 'agentsam-mcp', 'cloudflare', 'mcp', '{}', '{}', 1, 1);
  db.prepare('INSERT INTO agentsam_plugins (id,plugin_key,provider_key,plugin_kind,config_json,metadata_json,composer_visible,settings_visible) VALUES (?,?,?,?,?,?,?,?)')
    .run('plg_parent', 'cloudflare', 'cloudflare', 'oauth', JSON.stringify({ oauth_permissions: { packs: [{ id: 'cloudflare-parent' }] } }), '{}', 1, 1);
  db.prepare('INSERT INTO agentsam_plugins (id,plugin_key,provider_key,plugin_kind,config_json,metadata_json,composer_visible,settings_visible) VALUES (?,?,?,?,?,?,?,?)')
    .run('plg_workers', 'cloudflare-developer-platform', 'cloudflare', 'oauth', '{}', '{}', 1, 1);
  db.prepare('INSERT INTO agentsam_tools (id,plugin_id,plugin_key,tool_key,tool_name,handler_key) VALUES (?,?,?,?,?,?)')
    .run('tool_cloudflare', 'plg_runtime', 'agentsam-mcp', 'agentsam-mcp.docs', 'agentsam_mcp_docs', 'agentsam-mcp.docs');
  db.prepare('INSERT INTO agentsam_tools (id,plugin_id,plugin_key,tool_key,tool_name,handler_key) VALUES (?,?,?,?,?,?)')
    .run('tool_custom', 'plg_custom', 'agentsam-mcp', 'agentsam-mcp.custom', 'agentsam_mcp_custom', 'agentsam-mcp.custom');
  db.prepare('INSERT INTO agentsam_plugin_health_checks (id,plugin_id,plugin_key) VALUES (?,?,?)')
    .run('health_cloudflare', 'plg_runtime', 'agentsam-mcp');
  db.prepare('INSERT INTO agentsam_plugin_health_checks (id,plugin_id,plugin_key) VALUES (?,?,?)')
    .run('health_custom', 'plg_custom', 'agentsam-mcp');

  const tokens = [
    ['acct-1', '0123456789abcdef0123456789abcdef', 'local-studio', 'c0704bd7a7aab7216b362603e1985499', 1],
    ['acct-1', 'abcdef0123456789abcdef0123456789', 'local-studio', 'legacy-local-studio', 1],
    ['acct-1', '0123456789abcdef0123456789abcdef', 'inneranimalmedia', 'c0704bd7a7aab7216b362603e1985499', 1],
    ['acct-1', 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee', 'local-studio', 'other-oauth-client', 1],
  ];
  for (const [accountId, identifier, owner, clientId, active] of tokens) {
    db.prepare('INSERT INTO user_oauth_tokens (account_id,provider,account_identifier,scopes,is_active,revoked_at,oauth_owner,oauth_client_id,refresh_token_encrypted,last_refresh_error_code,updated_at) VALUES (?,?,?,?,?,NULL,?,?,?,NULL,1)')
      .run(accountId, 'cloudflare', identifier, 'offline_access account-settings.read', active, owner, clientId, 'sealed-refresh');
  }
  db.prepare('INSERT INTO agentsam_plugin_installations (account_id,plugin_id,instance_key,enabled,setup_status,health_status) VALUES (?,?,?,?,?,?)')
    .run('acct-1', 'plg_workers', 'cloudflare:0123456789abcdef0123456789abcdef', 0, 'disabled', 'unknown');
  return db;
}

test('Cloudflare permission migration renames only its runtime and materializes only Local Studio-owned grants', () => {
  const db = fixture();
  try {
    db.exec(migration);

    const runtime = db.prepare("SELECT id,plugin_key,plugin_kind FROM agentsam_plugins WHERE id='plg_runtime'").get();
    assert.equal(runtime.id, 'plg_runtime');
    assert.equal(runtime.plugin_key, 'cloudflare-api-runtime');
    assert.equal(runtime.plugin_kind, 'api');
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agentsam_plugins WHERE plugin_key='agentsam-mcp'").get().n, 0);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM agentsam_plugins WHERE plugin_key='cloudflare'").get().n, 1);

    const domains = db.prepare("SELECT plugin_key,config_json FROM agentsam_plugins WHERE provider_key='cloudflare' AND plugin_kind='oauth' AND plugin_key<>'cloudflare' ORDER BY plugin_key").all();
    assert.equal(domains.length, 8);
    for (const row of domains) {
      const permissions = JSON.parse(row.config_json).oauth_permissions;
      assert.ok(permissions && Array.isArray(permissions.packs) && permissions.packs.length > 0, row.plugin_key);
      assert.equal(permissions.packs[0].id, row.plugin_key);
    }

    assert.equal(db.prepare("SELECT tool_key FROM agentsam_tools WHERE id='tool_cloudflare'").get().tool_key, 'cloudflare-api-runtime.docs');
    assert.equal(db.prepare("SELECT tool_key FROM agentsam_tools WHERE id='tool_custom'").get().tool_key, 'agentsam-mcp.custom');
    assert.equal(db.prepare("SELECT plugin_key FROM agentsam_plugin_health_checks WHERE id='health_cloudflare'").get().plugin_key, 'cloudflare-api-runtime');
    assert.equal(db.prepare("SELECT plugin_key FROM agentsam_plugin_health_checks WHERE id='health_custom'").get().plugin_key, 'agentsam-mcp');

    const installations = db.prepare('SELECT i.account_id,i.instance_key,i.enabled,i.setup_status,p.plugin_key FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id=i.plugin_id ORDER BY p.plugin_key,i.instance_key').all();
    assert.equal(installations.length, 16);
    assert.ok(installations.every(row => row.account_id === 'acct-1' && row.plugin_key !== 'cloudflare'));
    assert.ok(installations.every(row => row.instance_key.startsWith('cloudflare:')));
    assert.ok(installations.every(row => row.setup_status === 'pending' || row.setup_status === 'disabled'));
    const disabled = installations.find(row => row.plugin_key === 'cloudflare-developer-platform' && row.instance_key === 'cloudflare:0123456789abcdef0123456789abcdef');
    assert.equal(disabled.enabled, 0);
    assert.equal(disabled.setup_status, 'disabled');

    const accounts = new Set(installations.map(row => row.instance_key));
    assert.equal(accounts.has('cloudflare:eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee'), false);
    assert.equal(accounts.has('cloudflare:0123456789abcdef0123456789abcdef'), true);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_oauth_tokens').get().n, 4);
  } finally {
    db.close();
  }
});
