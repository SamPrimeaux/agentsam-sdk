import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { selectProviderConnection } from "./provider-connection-runtime.js";

function makeEnv({ installation = null } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE user_secrets (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, service_name TEXT NOT NULL,
      secret_name TEXT, kind TEXT DEFAULT 'provider_key', secret_type TEXT DEFAULT 'api_key', metadata_json TEXT DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1, expires_at INTEGER, updated_at INTEGER DEFAULT (unixepoch()));
    CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL);
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, instance_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0, setup_status TEXT NOT NULL DEFAULT 'unconfigured', secret_ref TEXT,
      resource_scope_json TEXT NOT NULL DEFAULT '{}', composer_visible INTEGER NOT NULL DEFAULT 1,
      settings_visible INTEGER NOT NULL DEFAULT 1, config_json TEXT NOT NULL DEFAULT '{}',
      health_status TEXT DEFAULT 'unknown', last_error_code TEXT, last_error_message TEXT,
      updated_at INTEGER DEFAULT (unixepoch()), UNIQUE(account_id,plugin_id,instance_key)
    );
  `);
  sqlite.prepare("INSERT INTO agentsam_plugins (id,plugin_key) VALUES ('plugin-resend','resend'),('plugin-completeful','completeful')").run();
  sqlite.prepare("INSERT INTO user_secrets (id,account_id,service_name,is_active) VALUES ('resend-key','acct-1','resend',1),('other-key','acct-2','resend',1),('completeful-key','acct-1','completeful',1)").run();
  if (installation) sqlite.prepare(`INSERT INTO agentsam_plugin_installations
    (id,account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,config_json)
    VALUES ('install-resend','acct-1','plugin-resend','default',0,'unconfigured',NULL,?)`).run(JSON.stringify(installation));
  const DB = { prepare: (sql) => ({ bind: (...args) => {
    const statement = sqlite.prepare(sql);
    return { first: () => statement.get(...args) || null, run: () => ({ meta: { changes: statement.run(...args).changes } }) };
  } }) };
  return { env: { DB }, sqlite };
}

test("Resend selection requires a verified-sender address before installing the connection", async () => {
  const { env, sqlite } = makeEnv();
  const result = await selectProviderConnection(env, "acct-1", "resend", { credential_id: "resend-key" });
  assert.equal(result.statusCode, 400);
  assert.equal(result.body.error, "resend_sender_email_required");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugin_installations").get().n, 0);
});

test("Resend selection enables only the explicit account installation and saves its sender", async () => {
  const { env, sqlite } = makeEnv();
  const result = await selectProviderConnection(env, "acct-1", "resend", {
    credential_id: "resend-key", from_email: "notifications@example.test",
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.selected, true);
  assert.equal(result.body.sender_email, "notifications@example.test");
  const row = sqlite.prepare("SELECT enabled,setup_status,secret_ref,config_json FROM agentsam_plugin_installations WHERE account_id='acct-1'").get();
  assert.equal(row.enabled, 1);
  assert.equal(row.setup_status, "configured");
  assert.equal(row.secret_ref, "resend-key");
  assert.equal(JSON.parse(row.config_json).email_sender.from_email, "notifications@example.test");
});

test("Resend selection preserves existing plugin config when rotating its credential", async () => {
  const { env, sqlite } = makeEnv({ installation: { keep: "this", email_sender: { from_email: "mail@example.test" } } });
  const result = await selectProviderConnection(env, "acct-1", "resend", { credential_id: "resend-key" });
  assert.equal(result.statusCode, 200);
  const row = sqlite.prepare("SELECT enabled,config_json FROM agentsam_plugin_installations WHERE id='install-resend'").get();
  assert.equal(row.enabled, 1);
  assert.deepEqual(JSON.parse(row.config_json), { keep: "this", email_sender: { from_email: "mail@example.test" } });
});

test("provider selection cannot attach another account's secret", async () => {
  const { env, sqlite } = makeEnv();
  const result = await selectProviderConnection(env, "acct-1", "resend", {
    credential_id: "other-key", from_email: "notifications@example.test",
  });
  assert.equal(result.statusCode, 404);
  assert.equal(result.body.error, "provider_credential_not_found");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugin_installations").get().n, 0);
});


test("Resend connection stores inbound and outbound webhook secrets in Vault and retains only references", async () => {
  const { env, sqlite } = makeEnv({ installation: {
    email_sender: { from_email: "notifications@example.test" },
    resend_webhook_secret_refs: { inbound: "old-inbound" },
  } });
  sqlite.prepare("INSERT INTO user_secrets (id,account_id,service_name,is_active) VALUES ('old-inbound','acct-1','resend',1)").run();
  sqlite.prepare("UPDATE user_secrets SET kind='credential_bundle',secret_type='token',metadata_json=? WHERE id='old-inbound'").run(JSON.stringify({purpose:"webhook_signing_secret"}));
  const stored = [];
  const storeSecret = async (_env, accountId, input) => {
    assert.equal(accountId, "acct-1");
    stored.push(input);
    return { credentialId: `new-${stored.length}` };
  };
  const result = await selectProviderConnection(env, "acct-1", "resend", {
    credential_id: "resend-key",
    from_email: "notifications@example.test",
    inbound_webhook_secret: ['whsec', 'inbound_signing_secret_123456'].join('_'),
    outbound_webhook_secret: ['whsec', 'outbound_signing_secret_123456'].join('_'),
  }, { storeSecret });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.webhook_secrets, { inbound_configured: true, outbound_configured: true });
  const config = JSON.parse(sqlite.prepare("SELECT config_json FROM agentsam_plugin_installations WHERE account_id='acct-1'").get().config_json);
  assert.deepEqual(config.resend_webhook_secret_refs, { inbound: "new-1", outbound: "new-2" });
  assert.equal(JSON.stringify(config).includes("whsec_"), false);
  assert.equal(stored[0].kind, "app_secret");
  assert.equal(stored[0].purpose, "webhook_signing_secret");
  assert.equal(stored[1].purpose, "webhook_signing_secret");
  assert.equal(sqlite.prepare("SELECT is_active FROM user_secrets WHERE id='old-inbound'").get().is_active, 0);
});

test("Basin credential cannot become the general Cloudflare connection", async () => {
  const {env, sqlite} = makeEnv();
  sqlite.prepare("INSERT INTO user_secrets (id,account_id,service_name,secret_name) VALUES ('basin','acct-1','cloudflare','CLOUDFLARE_BASIN_SQL_TOKEN')").run();
  const response = await selectProviderConnection(env,"acct-1","cloudflare",{credential_id:"basin"});
  assert.equal(response.statusCode,400);
  assert.equal(response.body.error,"basin_credential_is_purpose_scoped");
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_plugin_installations").get().n,0);
});

test("a cross-provider stale webhook reference cannot revoke another provider", async () => {
  const {env,sqlite}=makeEnv({installation:{email_sender:{from_email:"mail@example.test"},resend_webhook_secret_refs:{inbound:"completeful-key"}}});
  const result=await selectProviderConnection(env,"acct-1","resend",{credential_id:"resend-key",inbound_webhook_secret:"test-signing-credential"},{storeSecret:async()=>({credentialId:"new-webhook"})});
  assert.equal(result.statusCode,200);
  assert.equal(sqlite.prepare("SELECT is_active FROM user_secrets WHERE id='completeful-key'").get().is_active,1);
});
test("webhook secret cannot be installed as an API key", async () => {
  const {env,sqlite}=makeEnv();
  sqlite.prepare("UPDATE user_secrets SET kind='credential_bundle',secret_type='token' WHERE id='resend-key'").run();
  assert.equal((await selectProviderConnection(env,"acct-1","resend",{credential_id:"resend-key"})).statusCode,404);
});
