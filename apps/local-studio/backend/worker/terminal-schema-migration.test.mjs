import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

const migration = readFileSync(
  new URL('../migrations/1405_local_studio_terminal_schema_alignment.sql', import.meta.url),
  'utf8',
);

function parents() {
  const db = new DatabaseSync(':memory:');
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE tenants(id TEXT PRIMARY KEY); CREATE TABLE workspaces(id TEXT PRIMARY KEY,tenant_id TEXT,owner_tenant_id TEXT,default_tenant_id TEXT); CREATE TABLE cloud_provider_connections (id TEXT PRIMARY KEY, owner_account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE, ownership_mode TEXT NOT NULL CHECK(ownership_mode IN ('customer_managed','platform_managed')));");
  return db;
}

function productionSchema(db) {
  db.exec("CREATE TABLE agentsam_service_registry (service_name TEXT PRIMARY KEY,label TEXT NOT NULL,kind TEXT NOT NULL DEFAULT 'other',created_at INTEGER NOT NULL DEFAULT (unixepoch()),metadata_json TEXT NOT NULL DEFAULT '{}',updated_at INTEGER NOT NULL DEFAULT 0);");
  db.exec("CREATE TABLE terminal_instances (id TEXT PRIMARY KEY DEFAULT ('tinst_' || lower(hex(randomblob(8)))),account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,name TEXT NOT NULL,provider TEXT NOT NULL,substrate TEXT NOT NULL,provider_product TEXT,lifecycle TEXT NOT NULL DEFAULT 'persistent' CHECK(lifecycle IN ('persistent','ephemeral')),provider_connection_id TEXT REFERENCES cloud_provider_connections(id) ON DELETE SET NULL,provider_resource_id TEXT,provider_location TEXT,hostname TEXT,platform TEXT,arch TEXT,hw_model TEXT,default_shell TEXT,default_cwd TEXT,capabilities_json TEXT NOT NULL DEFAULT '{}',status TEXT NOT NULL DEFAULT 'provisioning' CHECK(status IN ('provisioning','ready','offline','stopped','failed','deleting')),expires_at INTEGER,metadata_json TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL DEFAULT (unixepoch()),updated_at INTEGER NOT NULL DEFAULT (unixepoch()),last_seen_at INTEGER,UNIQUE(account_id,id));");
  db.exec("CREATE TABLE terminal_connections (id TEXT PRIMARY KEY DEFAULT ('conn_' || lower(hex(randomblob(8)))),account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,instance_id TEXT NOT NULL,name TEXT NOT NULL,protocol TEXT NOT NULL DEFAULT 'agentsam.runtime.v1',runtime_adapter TEXT NOT NULL,transport TEXT NOT NULL,endpoint_url TEXT,endpoint_ref TEXT,auth_mode TEXT NOT NULL CHECK(auth_mode IN ('connection_token','platform_bridge','bridge_key','service_binding')),credential_ref TEXT,is_default INTEGER NOT NULL DEFAULT 0 CHECK(is_default IN (0,1)),is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),priority INTEGER NOT NULL DEFAULT 50,health_status TEXT NOT NULL DEFAULT 'unknown' CHECK(health_status IN ('unknown','healthy','degraded','unreachable')),health_checked_at INTEGER,health_error TEXT,cloudflare_account_id TEXT,cloudflare_tunnel_id TEXT,dns_zone_id TEXT,dns_record_id TEXT,access_application_id TEXT,access_service_token_id TEXT,access_credential_ref TEXT,route_hostname TEXT,origin_service TEXT,provider_metadata_json TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL DEFAULT (unixepoch()),updated_at INTEGER NOT NULL DEFAULT (unixepoch()),UNIQUE(account_id,instance_id,id),FOREIGN KEY(account_id,instance_id) REFERENCES terminal_instances(account_id,id) ON DELETE CASCADE,CHECK (transport <> 'direct_https' OR endpoint_url IS NOT NULL),CHECK (transport <> 'direct_wss' OR endpoint_url IS NOT NULL));");
  db.exec("CREATE TABLE terminal_connection_credentials (id TEXT PRIMARY KEY DEFAULT ('tcc_' || lower(hex(randomblob(8)))),account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,connection_id TEXT NOT NULL REFERENCES terminal_connections(id) ON DELETE CASCADE,credential_hash TEXT NOT NULL UNIQUE,prefix TEXT NOT NULL,created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),expires_at_unix INTEGER,last_used_at_unix INTEGER,rotated_from_id TEXT REFERENCES terminal_connection_credentials(id) ON DELETE SET NULL,revoked_at_unix INTEGER,metadata_json TEXT NOT NULL DEFAULT '{}');");
  db.exec("CREATE TABLE terminal_enrollment_tokens (id TEXT PRIMARY KEY DEFAULT ('tenr_' || lower(hex(randomblob(8)))),token_hash TEXT NOT NULL UNIQUE,account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,instance_id TEXT NOT NULL,connection_id TEXT NOT NULL,created_by_account_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,expires_at INTEGER NOT NULL,consumed_at INTEGER,metadata_json TEXT NOT NULL DEFAULT '{}',created_at INTEGER NOT NULL DEFAULT (unixepoch()),FOREIGN KEY(account_id,instance_id,connection_id) REFERENCES terminal_connections(account_id,instance_id,id) ON DELETE CASCADE);");
  db.exec("CREATE TABLE agentsam_privileged_targets (id TEXT PRIMARY KEY,target_id TEXT NOT NULL UNIQUE,display_name TEXT NOT NULL,target_type TEXT NOT NULL,privilege_mode TEXT NOT NULL DEFAULT 'scoped_sudo',allowed_commands TEXT,sudoers_user TEXT,workspace_id TEXT NOT NULL,tenant_id TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT (datetime('now')),notes TEXT);");
}

function seedExistingRows(db) {
  db.exec("INSERT INTO accounts(id) VALUES ('acct-a'),('acct-b'); INSERT INTO tenants(id) VALUES ('tenant-a'),('tenant-b'); INSERT INTO workspaces(id,tenant_id) VALUES ('workspace-a','tenant-a'),('workspace-b','tenant-b'); INSERT INTO cloud_provider_connections(id,owner_account_id,ownership_mode) VALUES ('cpc-a','acct-a','customer_managed'),('cpc-platform',NULL,'platform_managed');");
  db.exec("INSERT INTO agentsam_service_registry(service_name,label,kind,metadata_json,updated_at) VALUES ('openai','OpenAI','ai_provider','{}',0);");
  db.exec("INSERT INTO terminal_instances(id,account_id,name,provider,substrate,provider_connection_id,status,updated_at) VALUES ('instance-a','acct-a','Local host','local','host','cpc-a','ready',1),('instance-b','acct-b','Platform VM','google_cloud','vm','cpc-platform','ready',1);");
  db.exec("INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,is_default,is_active,updated_at) VALUES ('connection-a','acct-a','instance-a','Local host','execos_legacy','direct_https','https://local.invalid','connection_token',1,1,1),('connection-b','acct-b','instance-b','Platform VM','execos_legacy','direct_https','https://vm.invalid','platform_bridge',1,1,1);");
  db.exec("INSERT INTO terminal_connection_credentials(id,account_id,connection_id,credential_hash,prefix,rotated_from_id,metadata_json) VALUES ('credential-a','acct-a','connection-a','hash-a','tcc_a',NULL,'{}'),('credential-a2','acct-a','connection-a','hash-a2','tcc_a2','credential-a','{}'),('credential-a3','acct-a','connection-a','hash-a3','tcc_a3','credential-a2','{}'),('credential-a4','acct-a','connection-a','hash-a4','tcc_a4','credential-a3','{}');");
  db.exec("INSERT INTO terminal_enrollment_tokens(id,token_hash,account_id,instance_id,connection_id,expires_at,metadata_json) VALUES ('enrollment-a1','token-hash-a1','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a2','token-hash-a2','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a3','token-hash-a3','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a4','token-hash-a4','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a5','token-hash-a5','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a6','token-hash-a6','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a7','token-hash-a7','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a8','token-hash-a8','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a9','token-hash-a9','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-a10','token-hash-a10','acct-a','instance-a','connection-a',9999999999,'{}'),('enrollment-b1','token-hash-b1','acct-b','instance-b','connection-b',9999999999,'{}'),('enrollment-b2','token-hash-b2','acct-b','instance-b','connection-b',9999999999,'{}');");
  db.exec("INSERT INTO agentsam_privileged_targets(id,target_id,display_name,target_type,workspace_id,tenant_id,enabled,created_at) VALUES ('target-a','connection-a','Local host','runtime','workspace-a','tenant-a',1,'2026-06-26 03:12:43');");
}

test('terminal and privileged-target migrations create every table on a clean Local Studio database', () => {
  const db = parents();
  try {
    db.exec(migration);
    const names = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    for (const name of ['agentsam_service_registry','agentsam_privileged_targets','terminal_instances','terminal_connections','terminal_connection_credentials','terminal_enrollment_tokens']) {
      assert.ok(names.has(name), name);
    }
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});

test('terminal schema alignment preserves production rows and enforces account/workspace ownership', () => {
  const db = parents();
  try {
    productionSchema(db);
    seedExistingRows(db);
    db.exec(migration);

    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM terminal_connection_credentials').get().n, 4);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM terminal_enrollment_tokens').get().n, 12);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM agentsam_privileged_targets').get().n, 1);
    assert.equal(db.prepare("SELECT metadata_json FROM agentsam_service_registry WHERE service_name='openai'").get().metadata_json, '{}');
    assert.ok(db.prepare("SELECT updated_at FROM agentsam_service_registry WHERE service_name='openai'").get().updated_at > 0);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

    assert.throws(() => db.prepare("INSERT INTO terminal_connection_credentials(id,account_id,connection_id,credential_hash,prefix) VALUES ('credential-cross-account','acct-b','connection-a','hash-cross','tcc_x')").run(), /FOREIGN KEY constraint failed/);
    db.prepare("INSERT INTO terminal_connection_credentials(id,account_id,connection_id,credential_hash,prefix) VALUES ('credential-b','acct-b','connection-b','hash-b','tcc_b')").run();
    assert.throws(() => db.prepare("INSERT INTO terminal_connection_credentials(id,account_id,connection_id,credential_hash,prefix,rotated_from_id) VALUES ('credential-cross-rotation','acct-a','connection-a','hash-rotation','tcc_r','credential-b')").run(), /terminal_credential_rotation_scope_mismatch/);
    assert.throws(() => db.prepare("INSERT INTO terminal_instances(id,account_id,name,provider,substrate,provider_connection_id) VALUES ('instance-owner-mismatch','acct-b','Wrong owner','local','host','cpc-a')").run(), /terminal_instance_provider_connection_account_mismatch/);
    assert.throws(() => db.prepare("INSERT INTO terminal_enrollment_tokens(id,token_hash,account_id,instance_id,connection_id,expires_at) VALUES ('enrollment-cross-account','token-hash-cross','acct-b','instance-a','connection-a',9999999999)").run(), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.prepare("INSERT INTO agentsam_privileged_targets(id,target_id,display_name,target_type,workspace_id,tenant_id) VALUES ('target-bad','unbound-target','Bad target','runtime','missing-workspace','tenant-a')").run(), /privileged_target_workspace_tenant_mismatch/);
    assert.throws(() => db.prepare("INSERT INTO agentsam_privileged_targets(id,target_id,display_name,target_type,workspace_id,tenant_id) VALUES ('target-cross-tenant','connection-a','Wrong tenant','runtime','workspace-a','tenant-b')").run(), /privileged_target_workspace_tenant_mismatch/);
    assert.throws(() => db.prepare("INSERT INTO agentsam_privileged_targets(id,target_id,display_name,target_type,workspace_id,tenant_id) VALUES ('target-no-connection','missing-connection','Missing connection','runtime','workspace-a','tenant-a')").run(), /FOREIGN KEY constraint failed/);
    assert.throws(() => db.prepare("INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,is_default,is_active) VALUES ('connection-duplicate-default','acct-a','instance-a','Duplicate','local','direct_https','https://local.invalid','connection_token',1,1)").run(), /UNIQUE constraint failed/);
    assert.throws(() => db.prepare("INSERT INTO agentsam_service_registry(service_name,label,metadata_json) VALUES ('invalid-service','Invalid','{')").run(), /agentsam_service_registry_metadata_json_invalid|CHECK constraint failed/);
    assert.throws(() => db.prepare("INSERT INTO terminal_instances(id,account_id,name,provider,substrate,capabilities_json) VALUES ('instance-invalid-json','acct-a','Invalid','local','host','{')").run(), /terminal_instances_json_invalid/);
    assert.throws(() => db.prepare("INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,endpoint_url,auth_mode,provider_metadata_json) VALUES ('connection-invalid-json','acct-a','instance-a','Invalid','local','direct_https','https://local.invalid','connection_token','{')").run(), /terminal_connections_provider_metadata_json_invalid/);
    assert.throws(() => db.prepare("INSERT INTO terminal_enrollment_tokens(id,token_hash,account_id,instance_id,connection_id,expires_at,metadata_json) VALUES ('enrollment-invalid-json','token-hash-invalid','acct-a','instance-a','connection-a',9999999999,'{')").run(), /terminal_enrollment_tokens_metadata_json_invalid/);

    db.prepare("UPDATE terminal_connections SET name='Local host renamed' WHERE id='connection-a'").run();
    assert.ok(db.prepare("SELECT updated_at FROM terminal_connections WHERE id='connection-a'").get().updated_at > 1);
    db.prepare("UPDATE terminal_instances SET name='Local host renamed' WHERE id='instance-a'").run();
    assert.ok(db.prepare("SELECT updated_at FROM terminal_instances WHERE id='instance-a'").get().updated_at > 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally {
    db.close();
  }
});
