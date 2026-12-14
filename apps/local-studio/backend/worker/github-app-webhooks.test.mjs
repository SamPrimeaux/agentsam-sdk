import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  applyGitHubInstallationWebhook,
  handleGitHubAppWebhook,
  resolveGitHubPluginInstallation,
  verifyGitHubWebhookSignature,
} from "./github-app-webhooks.js";

const ACCOUNT_ID = "au_test";
const APP_INSTALLATION_ID = 179512083;
const APP_ID = "5151862";
const CLIENT_ID = "Iv23likfrsHDFXHiiXAK";
const HOOK_ID = "690520449";
const WEBHOOK_ID = "awh_github_test";
const ENDPOINT = "https://agentsam.inneranimalmedia.com/api/webhooks/github";
const SECRET = "test-github-webhook-secret";

function fixture({ withSnapshot = true, withWebhook = true } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  const scope = withSnapshot ? {
    owner: "account",
    provider: "github",
    provider_account_id: "SamPrimeaux",
    github_app_installations: [{
      id: APP_INSTALLATION_ID,
      app_id: Number(APP_ID),
      account_id: 248626207,
      account_login: "SamPrimeaux",
      account_type: "User",
      repository_selection: "selected",
      permissions: { contents: "read", metadata: "read" },
      permissions_status: "observed",
      status: "active",
      repositories: [{ id: 1, full_name: "SamPrimeaux/agentsam-sdk", private: true, default_branch: "main" }],
      repository_count: 1,
      repositories_complete: true,
      repositories_sync_status: "synced",
    }],
  } : { owner: "account", provider: "github", provider_account_id: "SamPrimeaux", github_app_installations: [] };
  sqlite.exec(`
    CREATE TABLE agentsam_plugins (
      id TEXT PRIMARY KEY,
      plugin_key TEXT NOT NULL,
      provider_key TEXT NOT NULL,
      plugin_kind TEXT NOT NULL
    );
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      plugin_id TEXT NOT NULL,
      instance_key TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      setup_status TEXT NOT NULL DEFAULT 'connected',
      resource_scope_json TEXT NOT NULL DEFAULT '{}',
      health_status TEXT NOT NULL DEFAULT 'unknown',
      last_health_at INTEGER,
      last_healthy_at INTEGER,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      last_error_code TEXT,
      last_error_message TEXT,
      updated_at INTEGER
    );
    CREATE TABLE agentsam_plugin_oauth_grants (
      id TEXT PRIMARY KEY,
      installation_id TEXT NOT NULL,
      account_id TEXT NOT NULL,
      provider_key TEXT NOT NULL,
      provider_account_id TEXT,
      client_id TEXT,
      grant_kind TEXT NOT NULL DEFAULT 'provider',
      revoked_at INTEGER,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at INTEGER
    );
    CREATE TABLE agentsam_webhooks (
      id TEXT PRIMARY KEY,
      account_id TEXT NOT NULL,
      provider TEXT NOT NULL,
      provider_webhook_id TEXT,
      provider_resource_id TEXT,
      endpoint_url TEXT,
      events_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      last_verified_at_unix INTEGER,
      last_event_at_unix INTEGER,
      last_error_code TEXT,
      last_error_message TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      updated_at_unix INTEGER
    );
    CREATE TABLE agentsam_webhook_events (
      id TEXT PRIMARY KEY DEFAULT ('whe_' || lower(hex(randomblob(8)))),
      tenant_id TEXT NOT NULL,
      workspace_id TEXT,
      endpoint_id TEXT,
      provider TEXT NOT NULL,
      event_type TEXT NOT NULL,
      event_id TEXT,
      status TEXT NOT NULL CHECK(status IN ('received','processed','failed','ignored')) DEFAULT 'received',
      signature_valid INTEGER NOT NULL DEFAULT 1,
      workflow_run_id TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      processing_error TEXT,
      received_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
      processed_at_unix INTEGER,
      account_id TEXT,
      user_id TEXT,
      webhook_id TEXT,
      provider_event_id TEXT,
      provider_object_id TEXT,
      dedupe_key TEXT,
      attempt_count INTEGER NOT NULL DEFAULT 1,
      payload_json TEXT,
      headers_json TEXT,
      error_code TEXT,
      error_message TEXT,
      provider_created_at_unix INTEGER,
      payload_expires_at_unix INTEGER,
      expires_at_unix INTEGER
    );
    CREATE UNIQUE INDEX idx_agentsam_webhook_events_dedupe
      ON agentsam_webhook_events(account_id,provider,dedupe_key);
    INSERT INTO agentsam_plugins(id,plugin_key,provider_key,plugin_kind)
      VALUES ('plg_github_test','github','github','oauth');
    INSERT INTO agentsam_plugin_installations(
      id,account_id,plugin_id,instance_key,enabled,setup_status,resource_scope_json
    ) VALUES (
      'pinst_github_test','au_test','plg_github_test','samprimeaux',1,'connected',
      '${JSON.stringify(scope).replaceAll("'", "''")}'
    );
    INSERT INTO agentsam_plugin_oauth_grants(
      id,installation_id,account_id,provider_key,provider_account_id,client_id,grant_kind,metadata_json
    ) VALUES (
      'pgrant_github_test','pinst_github_test','au_test','github','SamPrimeaux','${CLIENT_ID}','provider',
      '{"github_account_id":248626207,"oauth_client_id":"${CLIENT_ID}"}'
    );
  `);
  if (withWebhook) insertWebhook(sqlite);
  const migration = readFileSync(
    new URL("../migrations/1450_github_app_webhook_delivery_runtime.sql", import.meta.url),
    "utf8",
  );
  sqlite.exec(migration);
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async run() {
              const result = sqlite.prepare(sql).run(...args);
              return { meta: { changes: Number(result.changes || 0) } };
            },
            async first() {
              return sqlite.prepare(sql).get(...args) || null;
            },
            async all() {
              return { results: sqlite.prepare(sql).all(...args) };
            },
          };
        },
      };
    },
  };
  return { sqlite, DB };
}

function insertWebhook(sqlite) {
  sqlite.prepare(`
    INSERT OR REPLACE INTO agentsam_webhooks(
      id,account_id,provider,provider_webhook_id,provider_resource_id,endpoint_url,
      events_json,status,metadata_json,updated_at_unix
    ) VALUES(?,?,?,?,?,?,?,'pending',?,unixepoch())
  `).run(
    WEBHOOK_ID, ACCOUNT_ID, "github", HOOK_ID, APP_ID, ENDPOINT, "[]",
    JSON.stringify({ direction: "inbound", source: "test" }),
  );
}

async function signBody(body, secret = SECRET) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(body),
  ));
  const hex = [...signature].map(value => value.toString(16).padStart(2, "0")).join("");
  return "sha256=" + hex;
}

function webhookRequest(eventType, deliveryId, body, signature, hookId = HOOK_ID) {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": eventType,
      "x-github-delivery": deliveryId,
      "x-github-hook-id": hookId,
      "x-hub-signature-256": signature,
      "user-agent": "GitHub-Hookshot/test",
    },
    body,
  });
}
function webhookEnv(DB) {
  return { DB, GITHUB_WEBHOOK_SECRET: SECRET, GITHUB_APP_ID: APP_ID, GITHUB_CLIENT_ID: CLIENT_ID };
}
function installationPayload(action = "new_permissions_accepted") {
  return {
    action,
    installation: {
      id: APP_INSTALLATION_ID,
      app_id: Number(APP_ID),
      client_id: CLIENT_ID,
      account: { id: 248626207, login: "SamPrimeaux", type: "User" },
      repository_selection: "all",
      permissions: { contents: "write", metadata: "read", checks: "write", pull_requests: "write" },
      events: ["check_run", "check_suite", "push", "pull_request", "workflow_run"],
      suspended_at: null,
      created_at: "2026-11-07T08:25:10Z",
      updated_at: "2026-12-06T02:00:12Z",
    },
    sender: { login: "SamPrimeaux", id: 248626207 },
  };
}

test("GitHub installation identity never falls back to another account-owned plugin connection", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare(`UPDATE agentsam_plugin_oauth_grants SET provider_account_id = ?, metadata_json = ? WHERE id = 'pgrant_github_test'`)
    .run('DifferentGitHubUser', JSON.stringify({ github_account_id: 999, oauth_client_id: CLIENT_ID }));
  const result = await resolveGitHubPluginInstallation(DB, ACCOUNT_ID, CLIENT_ID, {
    id: 248626207,
    login: 'SamPrimeaux',
  });
  assert.deepEqual(result, { ok: false, code: 'github_plugin_installation_account_mismatch' });
});

test("GitHub App installation webhook updates permissions, suspension and repository selection", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const permissions = await applyGitHubInstallationWebhook({
    DB, accountId: ACCOUNT_ID, pluginInstallationId: "pinst_github_test",
    eventType: "installation", action: "new_permissions_accepted",
    payload: installationPayload(), now: 1796500001,
  });
  assert.equal(permissions.ok, true);
  assert.equal(permissions.permissionsStatus, "accepted");
  assert.equal(permissions.repositorySelection, "all");

  const repositories = await applyGitHubInstallationWebhook({
    DB, accountId: ACCOUNT_ID, pluginInstallationId: "pinst_github_test",
    eventType: "installation_repositories", action: "added",
    payload: {
      installation: { id: APP_INSTALLATION_ID, repository_selection: "all" },
      repositories_added: [{ id: 2, full_name: "SamPrimeaux/new-repo", private: true }],
      repositories_removed: [],
    },
    now: 1796500002,
  });
  assert.equal(repositories.ok, true);
  assert.equal(repositories.repositoryCount, 2);

  const suspended = await applyGitHubInstallationWebhook({
    DB, accountId: ACCOUNT_ID, pluginInstallationId: "pinst_github_test",
    eventType: "installation", action: "suspend",
    payload: { installation: { id: APP_INSTALLATION_ID, suspended_at: "2026-12-06T00:00:00Z" } },
    now: 1796500003,
  });
  assert.equal(suspended.status, "suspended");
  assert.equal(suspended.healthStatus, "degraded");

  const unsuspended = await applyGitHubInstallationWebhook({
    DB, accountId: ACCOUNT_ID, pluginInstallationId: "pinst_github_test",
    eventType: "installation", action: "unsuspend",
    payload: { installation: { id: APP_INSTALLATION_ID, suspended_at: null } },
    now: 1796500004,
  });
  assert.equal(unsuspended.status, "active");
  assert.equal(unsuspended.healthStatus, "healthy");
  const snapshot = JSON.parse(sqlite.prepare(
    "SELECT resource_scope_json FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get().resource_scope_json).github_app_installations[0];
  assert.equal(snapshot.permissions.contents, "write");
  assert.equal(snapshot.repositories.length, 2);
  assert.equal(snapshot.status, "active");
  assert.equal(snapshot.suspended_at, null);
});

test("first signed new_permissions_accepted event bootstraps the installation snapshot", async t => {
  const { sqlite, DB } = fixture({ withSnapshot: false });
  t.after(() => sqlite.close());
  const payload = installationPayload();
  const body = JSON.stringify(payload);
  const response = await handleGitHubAppWebhook(
    webhookRequest("installation", "delivery-first-install-001", body, await signBody(body)),
    webhookEnv(DB),
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.status, "processed");
  const row = sqlite.prepare(`
    SELECT account_id,webhook_id,status,error_code,metadata_json
      FROM agentsam_webhook_events WHERE event_id='delivery-first-install-001'
  `).get();
  assert.equal(row.account_id, ACCOUNT_ID);
  assert.equal(row.webhook_id, WEBHOOK_ID);
  assert.equal(row.status, "processed");
  assert.equal(row.error_code, null);
  const snapshot = JSON.parse(sqlite.prepare(
    "SELECT resource_scope_json FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get().resource_scope_json).github_app_installations[0];
  assert.equal(snapshot.id, APP_INSTALLATION_ID);
  assert.equal(snapshot.permissions_status, "accepted");
  assert.equal(snapshot.permissions.contents, "write");
  assert.equal(snapshot.repository_selection, "all");
  const webhook = sqlite.prepare("SELECT status,events_json,last_verified_at_unix FROM agentsam_webhooks WHERE id=?").get(WEBHOOK_ID);
  assert.equal(webhook.status, "active");
  assert.deepEqual(JSON.parse(webhook.events_json), [...payload.installation.events].sort());
  assert.ok(webhook.last_verified_at_unix > 0);
});

test("GitHub webhook verifies signatures and deduplicates account-mapped deliveries", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const payload = {
    installation: { id: APP_INSTALLATION_ID, app_id: Number(APP_ID), client_id: CLIENT_ID,
      account: { id: 248626207, login: "SamPrimeaux" } },
    repository: { id: 1, full_name: "SamPrimeaux/agentsam-sdk" },
    ref: "refs/heads/main", after: "abc123", before: "def456",
    created_at: "2026-12-06T00:00:00Z",
  };
  const body = JSON.stringify(payload);
  const signature = await signBody(body);
  const request = () => webhookRequest("push", "delivery-test-001", body, signature);
  const first = await handleGitHubAppWebhook(request(), webhookEnv(DB));
  assert.equal(first.status, 202);
  const firstBody = await first.json();
  assert.equal(firstBody.status, "ignored");
  assert.equal(firstBody.processed, false);
  assert.equal(firstBody.ignored, true);
  const redelivery = await handleGitHubAppWebhook(request(), webhookEnv(DB));
  assert.equal(redelivery.status, 200);
  const redeliveryBody = await redelivery.json();
  assert.equal(redeliveryBody.duplicate, true);
  assert.equal(redeliveryBody.status, "ignored");
  const rows = sqlite.prepare(`
    SELECT account_id,webhook_id,status,attempt_count,signature_valid,error_code,metadata_json
      FROM agentsam_webhook_events WHERE account_id=? AND provider='github'
  `).all(ACCOUNT_ID);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].account_id, ACCOUNT_ID);
  assert.equal(rows[0].webhook_id, WEBHOOK_ID);
  assert.equal(rows[0].status, "ignored");
  assert.equal(rows[0].attempt_count, 1);
  assert.equal(rows[0].signature_valid, 1);
  assert.equal(rows[0].error_code, "github_event_consumer_not_configured");
  assert.equal(JSON.parse(rows[0].metadata_json).dispatch_status, "not_configured");
});

test("a previously unassigned signed delivery is promoted in place when its webhook registration is restored", async t => {
  const { sqlite, DB } = fixture({ withWebhook: false, withSnapshot: false });
  t.after(() => sqlite.close());
  const payload = installationPayload();
  const body = JSON.stringify(payload);
  const signature = await signBody(body);
  const first = await handleGitHubAppWebhook(
    webhookRequest("installation", "delivery-recovered-001", body, signature),
    webhookEnv(DB),
  );
  assert.equal(first.status, 202);
  const original = sqlite.prepare("SELECT id,account_id,status FROM agentsam_webhook_events").get();
  assert.equal(original.account_id, null);
  assert.equal(original.status, "ignored");

  insertWebhook(sqlite);
  const redelivery = await handleGitHubAppWebhook(
    webhookRequest("installation", "delivery-recovered-001", body, signature),
    webhookEnv(DB),
  );
  assert.equal(redelivery.status, 200);
  const result = await redelivery.json();
  assert.equal(result.status, "processed");
  const rows = sqlite.prepare(`
    SELECT id,account_id,tenant_id,webhook_id,status,attempt_count,metadata_json
      FROM agentsam_webhook_events
  `).all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].id, original.id);
  assert.equal(rows[0].account_id, ACCOUNT_ID);
  assert.equal(rows[0].tenant_id, ACCOUNT_ID);
  assert.equal(rows[0].webhook_id, WEBHOOK_ID);
  assert.equal(rows[0].status, "processed");
  assert.equal(rows[0].attempt_count, 2);
  assert.equal(JSON.parse(rows[0].metadata_json).recovered_from_unassigned, true);
});

test("a migrated unassigned delivery is replayed in place on a real GitHub redelivery", async t => {
  const { sqlite, DB } = fixture({ withSnapshot: false });
  t.after(() => sqlite.close());
  const payload = installationPayload();
  const body = JSON.stringify(payload);
  const signature = await signBody(body);
  sqlite.prepare(`
    INSERT INTO agentsam_webhook_events(
      id,tenant_id,account_id,webhook_id,provider,event_type,event_id,status,signature_valid,
      metadata_json,received_at_unix,processed_at_unix,provider_event_id,dedupe_key,attempt_count,
      payload_json,headers_json,error_code,error_message,payload_expires_at_unix,expires_at_unix
    ) VALUES(?, ?, ?, ?, 'github','installation',?,'ignored',1,?,1796500000,1796500000,?,?,1,?,?,?, ?,1796759200,1797709600)
  `).run(
    "whe_migrated", ACCOUNT_ID, ACCOUNT_ID, WEBHOOK_ID, "delivery-migrated-001",
    JSON.stringify({ receiver: "github-app", reason_code: "github_installation_unmapped", recovered_from_unassigned: 1 }),
    "delivery-migrated-001", "delivery:delivery-migrated-001", body,
    JSON.stringify({ "x-github-delivery": "delivery-migrated-001", "x-github-hook-id": HOOK_ID }),
    "github_installation_unmapped", "The previous receiver could not map this installation.",
  );
  const response = await handleGitHubAppWebhook(
    webhookRequest("installation", "delivery-migrated-001", body, signature),
    webhookEnv(DB),
  );
  assert.equal(response.status, 200);
  const row = sqlite.prepare("SELECT id,status,attempt_count,error_code,metadata_json FROM agentsam_webhook_events").get();
  assert.equal(row.id, "whe_migrated");
  assert.equal(row.status, "processed");
  assert.equal(row.attempt_count, 2);
  assert.equal(row.error_code, null);
  assert.equal(JSON.parse(row.metadata_json).recovered_from_unassigned, true);
});

test("an App-level event without an installation is still attributed by its signed webhook registration", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({ action: "updated", security_advisory: { ghsa_id: "GHSA-test" } });
  const response = await handleGitHubAppWebhook(
    webhookRequest("security_advisory", "delivery-no-installation-001", body, await signBody(body)),
    webhookEnv(DB),
  );
  assert.equal(response.status, 202);
  const row = sqlite.prepare("SELECT account_id,status,error_code FROM agentsam_webhook_events").get();
  assert.equal(row.account_id, ACCOUNT_ID);
  assert.equal(row.status, "ignored");
  assert.equal(row.error_code, "github_event_unsupported");
});

test("a delivery from an unknown webhook registration remains unassigned", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({ installation: { id: APP_INSTALLATION_ID, app_id: Number(APP_ID) } });
  const response = await handleGitHubAppWebhook(
    webhookRequest("push", "delivery-unmapped-001", body, await signBody(body), "999999"),
    webhookEnv(DB),
  );
  assert.equal(response.status, 202);
  assert.equal((await response.json()).reason, "github_webhook_registration_unmapped");
  const row = sqlite.prepare("SELECT account_id,tenant_id,status,error_code FROM agentsam_webhook_events").get();
  assert.equal(row.account_id, null);
  assert.equal(row.tenant_id, "unassigned");
  assert.equal(row.status, "ignored");
  assert.equal(row.error_code, "github_webhook_registration_unmapped");
});

test("GitHub webhook rejects an invalid signature before writing any delivery row", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({ installation: { id: APP_INSTALLATION_ID, app_id: Number(APP_ID) } });
  const response = await handleGitHubAppWebhook(
    webhookRequest("push", "delivery-invalid-001", body, "sha256=" + "0".repeat(64)),
    webhookEnv(DB),
  );
  assert.equal(response.status, 401);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM agentsam_webhook_events").get().count, 0);
});

test("GitHub webhook rejects a different App ID", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({ installation: { id: APP_INSTALLATION_ID, app_id: 999999 } });
  const response = await handleGitHubAppWebhook(
    webhookRequest("installation", "delivery-wrong-app-001", body, await signBody(body)),
    webhookEnv(DB),
  );
  assert.equal(response.status, 403);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM agentsam_webhook_events").get().count, 0);
});

test("signature verifier rejects missing secrets and malformed signatures", async () => {
  const body = new TextEncoder().encode("{}");
  assert.equal(await verifyGitHubWebhookSignature(body, "", SECRET), false);
  assert.equal(await verifyGitHubWebhookSignature(body, "sha256=bad", SECRET), false);
  assert.equal(await verifyGitHubWebhookSignature(body, "sha256=" + "a".repeat(64), ""), false);
});


test("a signed delivery for an unknown installation is never assigned to the App registration owner", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const payload = { installation: { id: 987654321, app_id: Number(APP_ID), account: { id: 87654, login: "DifferentOwner", type: "Organization" } }, repository: { id: 99, full_name: "DifferentOwner/private" } };
  const body = JSON.stringify(payload);
  const response = await handleGitHubAppWebhook(webhookRequest("push", "delivery-other-install", body, await signBody(body)), webhookEnv(DB));
  assert.equal(response.status, 202);
  const row = sqlite.prepare("SELECT account_id,webhook_id,status,metadata_json FROM agentsam_webhook_events WHERE event_id=?").get("delivery-other-install");
  assert.equal(row.account_id, null);
  assert.equal(row.webhook_id, null);
  assert.equal(row.status, "ignored");
  assert.equal(JSON.parse(row.metadata_json).app_id, Number(APP_ID));
});

test("an exact installation snapshot maps a delivery with no account object", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({ installation: { id: APP_INSTALLATION_ID }, repository: { id: 1, full_name: "SamPrimeaux/agentsam-sdk" } });
  const response = await handleGitHubAppWebhook(webhookRequest("push", "delivery-snapshot", body, await signBody(body)), webhookEnv(DB));
  assert.equal(response.status, 202);
  assert.equal(sqlite.prepare("SELECT account_id FROM agentsam_webhook_events WHERE event_id=?").get("delivery-snapshot").account_id, ACCOUNT_ID);
});

test("an App installation snapshot maps signed deliveries while provider tools remain disabled", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id='pinst_github_test'").run();
  const body = JSON.stringify({
    installation: { id: APP_INSTALLATION_ID, app_id: Number(APP_ID) },
    repository: { id: 1, full_name: "SamPrimeaux/agentsam-sdk" },
  });
  const response = await handleGitHubAppWebhook(
    webhookRequest("push", "delivery-disabled-provider", body, await signBody(body)),
    webhookEnv(DB),
  );
  assert.equal(response.status, 202);
  const event = sqlite.prepare(
    "SELECT account_id,webhook_id,status,error_code FROM agentsam_webhook_events WHERE event_id=?",
  ).get("delivery-disabled-provider");
  assert.equal(event.account_id, ACCOUNT_ID);
  assert.equal(event.webhook_id, WEBHOOK_ID);
  assert.equal(event.status, "ignored");
  assert.equal(event.error_code, "github_event_consumer_not_configured");
  const plugin = sqlite.prepare(
    "SELECT enabled,setup_status,health_status FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get();
  assert.equal(plugin.enabled, 0);
  assert.equal(plugin.setup_status, "disabled");
  assert.equal(plugin.health_status, "disabled");
});

test("GitHub installation lifecycle updates the App snapshot without enabling provider tools", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  sqlite.prepare("UPDATE agentsam_plugin_installations SET enabled=0,setup_status='disabled' WHERE id='pinst_github_test'").run();
  const body = JSON.stringify(installationPayload("new_permissions_accepted"));
  const response = await handleGitHubAppWebhook(
    webhookRequest("installation", "delivery-disabled-installation", body, await signBody(body)),
    webhookEnv(DB),
  );
  assert.equal(response.status, 200);
  const event = await response.json();
  assert.equal(event.status, "processed");
  const plugin = sqlite.prepare(
    "SELECT enabled,setup_status,health_status,resource_scope_json FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get();
  assert.equal(plugin.enabled, 0);
  assert.equal(plugin.setup_status, "disabled");
  assert.equal(plugin.health_status, "disabled");
  const snapshot = JSON.parse(plugin.resource_scope_json).github_app_installations[0];
  assert.equal(snapshot.id, APP_INSTALLATION_ID);
  assert.equal(snapshot.permissionsStatus, undefined);
  assert.equal(snapshot.permissions_status, "accepted");
});

test("a failed delivery can be replayed once through the existing receiver", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify(installationPayload());
  const request = () => webhookRequest("installation", "delivery-retry", body, signature);
  const signature = await signBody(body);
  assert.equal((await handleGitHubAppWebhook(request(), webhookEnv(DB))).status, 200);
  sqlite.prepare("UPDATE agentsam_webhook_events SET status='failed' WHERE event_id=?").run("delivery-retry");
  assert.equal((await handleGitHubAppWebhook(request(), webhookEnv(DB))).status, 200);
  const row = sqlite.prepare("SELECT status,attempt_count FROM agentsam_webhook_events WHERE event_id=?").get("delivery-retry");
  assert.equal(row.status, "processed");
  assert.equal(row.attempt_count, 2);
  assert.equal((await (await handleGitHubAppWebhook(request(), webhookEnv(DB))).json()).duplicate, true);
});
