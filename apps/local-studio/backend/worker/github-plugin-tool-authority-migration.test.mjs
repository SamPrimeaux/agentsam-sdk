import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = readFileSync(new URL('../migrations/1451_github_plugin_authority_and_webhook_recovery.sql', import.meta.url), 'utf8');
const APP_ID = '5151862';
const HOOK_ID = '690520449';
const ACCOUNT_ID = 'au_871d920d1233cbd1';
const CLIENT_ID = 'Iv23likfrsHDFXHiiXAK';
const INSTALLATION_ID = 'pinst_320042539e52b02b';
const WEBHOOK_ID = 'awh_ab05fcc23f1fd9b3';
const ENDPOINT = 'https://agentsam.inneranimalmedia.com/api/webhooks/github';

const writeTools = [
  'agentsam_github_comment_create', 'agentsam_github_commit_status_set',
  'agentsam_github_commit_tree', 'agentsam_github_create_branch',
  'agentsam_github_create_repo', 'agentsam_github_delete',
  'agentsam_github_delete_branch', 'agentsam_github_issue',
  'agentsam_github_patch', 'agentsam_github_pr', 'agentsam_github_pr_create',
  'agentsam_github_pr_merge', 'agentsam_github_pr_update', 'agentsam_github_write',
];

test('GitHub tool ownership is populated and only deliveries with verified App identity are recovered', t => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE agentsam_plugins (
      id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL, capabilities_json TEXT, updated_at INTEGER
    );
    CREATE TABLE agentsam_tools (
      id TEXT PRIMARY KEY, tool_name TEXT NOT NULL, plugin_key TEXT, plugin_id TEXT,
      capability_key TEXT, connector_access_class TEXT, risk_level TEXT,
      requires_approval INTEGER, is_active INTEGER NOT NULL DEFAULT 1,
      updated_at INTEGER, updated_at_unix INTEGER
    );
    CREATE TABLE agentsam_plugin_oauth_grants (
      id TEXT PRIMARY KEY, account_id TEXT, installation_id TEXT, client_id TEXT,
      revoked_at INTEGER, provider_key TEXT, metadata_json TEXT, updated_at INTEGER
    );
    CREATE TABLE agentsam_webhooks (
      id TEXT PRIMARY KEY, account_id TEXT, provider TEXT, provider_webhook_id TEXT,
      provider_resource_id TEXT, endpoint_url TEXT, events_json TEXT, status TEXT,
      last_verified_at_unix INTEGER, last_event_at_unix INTEGER, last_error_code TEXT,
      last_error_message TEXT, metadata_json TEXT, updated_at_unix INTEGER
    );
    CREATE TABLE agentsam_webhook_events (
      id TEXT PRIMARY KEY, tenant_id TEXT, account_id TEXT, webhook_id TEXT,
      provider TEXT, event_type TEXT, event_id TEXT, provider_event_id TEXT,
      status TEXT, signature_valid INTEGER, metadata_json TEXT, payload_json TEXT,
      headers_json TEXT, error_code TEXT, error_message TEXT, received_at_unix INTEGER
    );
    INSERT INTO agentsam_plugins(id,plugin_key,capabilities_json,updated_at)
      VALUES('plg_github','github','["git.read","github.read","github.write"]',1);
    INSERT INTO agentsam_plugin_oauth_grants(id,account_id,installation_id,client_id,revoked_at,provider_key,metadata_json,updated_at)
      VALUES
        ('pgrant_github', '${ACCOUNT_ID}', '${INSTALLATION_ID}', '${CLIENT_ID}', NULL, 'github', '{"scope_provenance":"github_installation_permissions"}', 1),
        ('pgrant_other_app', '${ACCOUNT_ID}', 'pinst_other_app', 'Iv23liAwjvGtjmerwnmr', NULL, 'github', '{"scope_provenance":"github_installation_permissions"}', 1),
        ('pgrant_other_account', 'au_32844a43aecdea33', 'pinst_other_account', '${CLIENT_ID}', NULL, 'github', '{"scope_provenance":"github_installation_permissions"}', 1),
        ('pgrant_disabled', '${ACCOUNT_ID}', 'pinst_d666e5c191903f40', '${CLIENT_ID}', NULL, 'github', '{"scope_provenance":"github_installation_permissions"}', 1);
  `);
  const insertTool = db.prepare(`INSERT INTO agentsam_tools(
    id,tool_name,plugin_key,plugin_id,capability_key,connector_access_class,risk_level,
    requires_approval,is_active,updated_at,updated_at_unix
  ) VALUES(?,? ,NULL,NULL,NULL,'read','low',0,1,1,1)`);
  for (let i = 1; i <= 36; i += 1) insertTool.run(`tool_${i}`, `agentsam_github_tool_${String(i).padStart(2,'0')}`);
  for (let i = 0; i < writeTools.length; i += 1) {
    db.prepare('UPDATE agentsam_tools SET tool_name=? WHERE id=?').run(writeTools[i], `tool_${i+1}`);
  }
  db.prepare(`INSERT INTO agentsam_webhooks(
    id,account_id,provider,provider_webhook_id,provider_resource_id,endpoint_url,events_json,status,
    last_verified_at_unix,last_event_at_unix,last_error_code,last_error_message,metadata_json,updated_at_unix
  ) VALUES(?,?,?,?,?,?,?,'pending',NULL,NULL,'stale','old error',?,1)`).run(
    WEBHOOK_ID, ACCOUNT_ID, 'github', HOOK_ID, APP_ID, ENDPOINT, '[]',
    JSON.stringify({ source: 'github_app_settings', secret_source: 'worker_env' }),
  );
  const installationPayload = {
    installation: {
      id: 179512083,
      app_id: Number(APP_ID),
      events: ['push', 'pull_request', 'check_suite', 'check_run'],
    },
  };
  const events = [
    { id: 'whe_installation', eventType: 'installation', payload: installationPayload, error: 'github_installation_unmapped' },
    { id: 'whe_check_run', eventType: 'check_run', payload: { installation: { id: 179512083, app_id: Number(APP_ID) } }, error: 'github_installation_unmapped' },
    { id: 'whe_check_suite', eventType: 'check_suite', payload: { installation: { id: 179512083, app_id: Number(APP_ID) } }, error: 'github_installation_unmapped' },
    { id: 'whe_push', eventType: 'push', payload: { installation: { id: 179512083, app_id: Number(APP_ID) } }, error: 'github_installation_unmapped' },
    { id: 'whe_security', eventType: 'security_advisory', payload: { action: 'updated' }, error: 'github_installation_unmapped' },
  ];
  const insertEvent = db.prepare(`INSERT INTO agentsam_webhook_events(
    id,tenant_id,account_id,webhook_id,provider,event_type,event_id,provider_event_id,status,
    signature_valid,metadata_json,payload_json,headers_json,error_code,error_message,received_at_unix
  ) VALUES(?,?,NULL,NULL,'github',?,?,?,'ignored',1,?,?,?,?,?,?)`);
  events.forEach((event, index) => insertEvent.run(
    event.id, 'unassigned', event.eventType, `delivery-${index+1}`, `delivery-${index+1}`,
    JSON.stringify({ receiver: 'github-app', reason_code: event.error }), JSON.stringify(event.payload),
    JSON.stringify({ 'x-github-delivery': `delivery-${index+1}` }), event.error,
    'Previously unassigned by the receiver.', 1796500000 + index,
  ));
  db.prepare(`INSERT INTO agentsam_webhook_events(
    id,tenant_id,account_id,webhook_id,provider,event_type,event_id,status,signature_valid,metadata_json,payload_json,headers_json,received_at_unix
  ) VALUES('whe_other','unassigned',NULL,NULL,'github','push','other-delivery','ignored',1,'{"receiver":"other"}','{}','{}',1796501000)`).run();

  db.exec(migration);

  const tools = db.prepare(`SELECT tool_name,plugin_key,plugin_id,capability_key,connector_access_class,risk_level,requires_approval
    FROM agentsam_tools WHERE tool_name LIKE 'agentsam_github_%'`).all();
  assert.equal(tools.length, 36);
  assert.ok(tools.every(row => row.plugin_key === 'github' && row.plugin_id === 'plg_github'));
  for (const tool of tools) {
    const write = writeTools.includes(tool.tool_name);
    assert.equal(tool.connector_access_class, write ? 'write' : 'read', tool.tool_name);
    assert.equal(tool.capability_key, write ? 'github.write' : 'github.read', tool.tool_name);
    assert.equal(tool.risk_level, write ? 'high' : 'low', tool.tool_name);
    assert.equal(tool.requires_approval, write ? 1 : 0, tool.tool_name);
  }
  assert.equal(db.prepare(`SELECT COUNT(*) AS n FROM agentsam_tools WHERE connector_access_class='write' AND requires_approval=1 AND tool_name LIKE 'agentsam_github_%'`).get().n, 14);
  assert.deepEqual(JSON.parse(db.prepare("SELECT capabilities_json FROM agentsam_plugins WHERE id='plg_github'").get().capabilities_json), ['github.read', 'github.write']);
  const grantMetadata = JSON.parse(db.prepare("SELECT metadata_json FROM agentsam_plugin_oauth_grants WHERE id='pgrant_github'").get().metadata_json);
  assert.equal(grantMetadata.scope_provenance, 'legacy_unverified');
  assert.equal(grantMetadata.identity_source, 'github_user_oauth');
  assert.equal(grantMetadata.app_permissions_source, 'github_app_installation_api');
  const disabledGrant = JSON.parse(db.prepare("SELECT metadata_json FROM agentsam_plugin_oauth_grants WHERE id='pgrant_disabled'").get().metadata_json);
  assert.equal(disabledGrant.scope_provenance, 'github_installation_permissions', 'the disabled legacy install must not be rewritten');
  for (const id of ['pgrant_other_app', 'pgrant_other_account']) {
    const untouched = JSON.parse(db.prepare('SELECT metadata_json FROM agentsam_plugin_oauth_grants WHERE id=?').get(id).metadata_json);
    assert.equal(untouched.scope_provenance, 'github_installation_permissions', `${id} must not be rewritten by the Local Studio App migration`);
    assert.equal(untouched.identity_source, undefined);
  }

  const webhook = db.prepare('SELECT * FROM agentsam_webhooks WHERE id=?').get(WEBHOOK_ID);
  assert.equal(webhook.status, 'active');
  assert.deepEqual(JSON.parse(webhook.events_json), ['push', 'pull_request', 'check_suite', 'check_run']);
  assert.ok(webhook.last_verified_at_unix > 0);
  assert.ok(webhook.last_event_at_unix > 0);
  assert.equal(webhook.last_error_code, null);

  const recovered = db.prepare('SELECT * FROM agentsam_webhook_events WHERE account_id=? ORDER BY id').all(ACCOUNT_ID);
  assert.equal(recovered.length, 4);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agentsam_webhook_events').get().n, 6, 'the migration must not delete delivery rows');
  for (const row of recovered) {
    assert.equal(row.account_id, ACCOUNT_ID);
    assert.equal(row.tenant_id, ACCOUNT_ID);
    assert.equal(row.webhook_id, WEBHOOK_ID);
    assert.equal(row.status, 'ignored');
    assert.equal(row.signature_valid, 1);
    assert.equal(row.error_code, 'github_installation_unmapped');
    assert.equal(JSON.parse(row.headers_json)['x-github-hook-id'], HOOK_ID);
    assert.equal(JSON.parse(row.metadata_json).recovered_from_unassigned, 1);
  }
  const ambiguous = db.prepare("SELECT account_id,tenant_id,webhook_id FROM agentsam_webhook_events WHERE id='whe_security'").get();
  assert.equal(ambiguous.account_id, null, 'security advisory without App identity must stay unassigned');
  assert.equal(ambiguous.tenant_id, 'unassigned');
  assert.equal(ambiguous.webhook_id, null);
  const other = db.prepare("SELECT account_id,tenant_id,webhook_id FROM agentsam_webhook_events WHERE id='whe_other'").get();
  assert.equal(other.account_id, null);
  assert.equal(other.tenant_id, 'unassigned');
  assert.equal(other.webhook_id, null);
});
