import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { resolveResendNotificationConnection, resolveResendWebhookSecret, sendResendNotification, testResendProviderConnection } from "./resend-provider.js";

function makeEnv({ setupStatus = "configured", sender = "notifications@example.test", notificationEmail = "alerts@example.test" } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT, notification_email TEXT, status TEXT DEFAULT 'active');
    CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL);
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, instance_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0, setup_status TEXT NOT NULL DEFAULT 'unconfigured', secret_ref TEXT,
      config_json TEXT NOT NULL DEFAULT '{}', health_status TEXT DEFAULT 'unknown', last_error_code TEXT,
      last_error_message TEXT, updated_at INTEGER DEFAULT (unixepoch())
    );
    CREATE TABLE user_secrets (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, service_name TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1, metadata_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER);
  `);
  sqlite.prepare("INSERT INTO accounts (id,email,notification_email,status) VALUES ('acct-1','owner@example.test',?,'active')")
    .run(notificationEmail);
  sqlite.prepare("INSERT INTO agentsam_plugins (id,plugin_key) VALUES ('plugin-resend','resend')").run();
  sqlite.prepare(`INSERT INTO agentsam_plugin_installations
    (id,account_id,plugin_id,instance_key,enabled,setup_status,secret_ref,config_json)
    VALUES ('install-resend','acct-1','plugin-resend','default',1,?,'usec-resend',?)`)
    .run(setupStatus, JSON.stringify({ email_sender: { from_email: sender } }));
  sqlite.prepare("INSERT INTO user_secrets (id,account_id,service_name,is_active,metadata_json) VALUES ('usec-resend','acct-1','resend',1,'{}')").run();
  const DB = { prepare: (sql) => ({ bind: (...args) => {
    const statement = sqlite.prepare(sql);
    return {
      first: () => statement.get(...args) || null,
      all: () => ({ results: statement.all(...args) }),
      run: () => ({ meta: { changes: statement.run(...args).changes } }),
    };
  } }) };
  return { env: { DB }, sqlite };
}

const resolveCredential = async (_env, accountId, query) => {
  assert.equal(accountId, "acct-1");
  assert.equal(query.provider, "resend");
  return { value: "re_test_account_key", credentialId: query.credentialId };
};

test("Resend connection only resolves the selected account key and notification recipient", async () => {
  const { env } = makeEnv({ setupStatus: "connected" });
  const connection = await resolveResendNotificationConnection(env, "acct-1", { resolveCredential });
  assert.equal(connection.apiKey, "re_test_account_key");
  assert.equal(connection.from, "notifications@example.test");
  assert.equal(connection.to, "alerts@example.test");
  await assert.rejects(
    resolveResendNotificationConnection(env, "acct-other", { resolveCredential }),
    /resend_not_connected/,
  );
});

test("Resend send uses the SDK provider adapter and never accepts an arbitrary recipient", async () => {
  const { env } = makeEnv({ setupStatus: "connected" });
  const calls = [];
  const result = await sendResendNotification(env, {
    accountId: "acct-1", subject: "AgentSam update", text: "A run finished.", context: { accountId: "acct-1" },
  }, {
    resolveCredential,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json({ id: "re_send_123" });
    },
  });
  assert.equal(result.id, "re_send_123");
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    from: "notifications@example.test", to: ["alerts@example.test"],
    subject: "AgentSam update", text: "A run finished.",
  });
});

test("Resend setup marks a connection healthy only when its From domain is verified", async () => {
  const { env, sqlite } = makeEnv();
  const result = await testResendProviderConnection(env, "acct-1", "usec-resend", {
    resolveCredential,
    fetchImpl: async () => Response.json({ data: [{ name: "example.test", status: "verified" }] }),
  });
  assert.equal(result.statusCode, 200);
  assert.equal(result.body.status, "connected");
  assert.equal(sqlite.prepare("SELECT setup_status FROM agentsam_plugin_installations WHERE id='install-resend'").get().setup_status, "connected");
  assert.equal(JSON.parse(sqlite.prepare("SELECT metadata_json FROM user_secrets WHERE id='usec-resend'").get().metadata_json).validation_status, "connected");
});

test("Resend setup rejects unverified sender domains and keeps the connection unready", async () => {
  const { env, sqlite } = makeEnv();
  const result = await testResendProviderConnection(env, "acct-1", "usec-resend", {
    resolveCredential,
    fetchImpl: async () => Response.json({ data: [{ name: "example.test", status: "pending" }] }),
  });
  assert.equal(result.statusCode, 409);
  assert.equal(result.body.error, "resend_sender_domain_not_verified");
  assert.equal(sqlite.prepare("SELECT setup_status FROM agentsam_plugin_installations WHERE id='install-resend'").get().setup_status, "configured");
});


test("Resend webhook verification resolves the channel-specific signing secret from the selected Vault reference", async () => {
  const { env, sqlite } = makeEnv({ setupStatus: "connected" });
  sqlite.prepare("UPDATE agentsam_plugin_installations SET config_json=? WHERE id='install-resend'")
    .run(JSON.stringify({ email_sender: { from_email: "notifications@example.test" }, resend_webhook_secret_refs: { inbound: "vault-inbound-ref", outbound: "vault-outbound-ref" } }));
  const resolved = [];
  const result = await resolveResendWebhookSecret(env, "acct-1", "inbound", {
    resolveCredential: async (_env, accountId, query) => {
      resolved.push({ accountId, query });
      return { value: ['whsec', 'account_scoped_secret'].join('_') };
    },
  });
  assert.equal(result.accountId, "acct-1");
  assert.equal(result.credentialId, "vault-inbound-ref");
  assert.equal(result.secret, ['whsec', 'account_scoped_secret'].join('_'));
  assert.equal(resolved[0].query.kind, "app_secret");
  assert.equal(resolved[0].query.purpose, "webhook_signing_secret");
});

test("Resend webhook verification fails closed when no Vault signing-secret reference is configured", async () => {
  const { env } = makeEnv({ setupStatus: "connected" });
  await assert.rejects(
    resolveResendWebhookSecret(env, "acct-1", "inbound", { resolveCredential }),
    error => error?.code === "resend_webhook_secret_unconfigured",
  );
});
