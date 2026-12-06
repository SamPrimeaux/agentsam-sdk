import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import {
  applyGitHubInstallationWebhook,
  fetchGitHubAppInstallationSnapshots,
  handleGitHubAppWebhook,
  resolveGitHubInstallationOwner,
  syncGitHubAppInstallations,
  verifyGitHubWebhookSignature,
} from "./github-app-webhooks.js";

const ACCOUNT_ID = "au_test";
const APP_INSTALLATION_ID = 179512083;
const APP_ID = "5151862";
const SECRET = "test-github-webhook-secret";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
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
      id,account_id,plugin_id,enabled,setup_status,resource_scope_json
    ) VALUES (
      'pinst_github_test','au_test','plg_github_test',1,'connected',
      '{"owner":"account","provider":"github","provider_account_id":"SamPrimeaux","github_app_installations":[{"id":179512083,"app_id":5151862,"account_id":248626207,"account_login":"SamPrimeaux","account_type":"User","repository_selection":"selected","permissions":{"contents":"read","metadata":"read"},"permissions_status":"observed","status":"active","repositories":[{"id":1,"full_name":"SamPrimeaux/agentsam-sdk","private":true,"default_branch":"main"}],"repository_count":1,"repositories_complete":true,"repositories_sync_status":"synced"}]}'
    );
  `);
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

async function signBody(body, secret = SECRET) {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign(
    "HMAC", key, new TextEncoder().encode(body),
  ));
  const hex = [...signature].map(value => value.toString(16).padStart(2, "0")).join("");
  return "sha256=" + hex;
}

function webhookRequest(eventType, deliveryId, body, signature) {
  return new Request("https://agentsam.inneranimalmedia.com/api/webhooks/github", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": eventType,
      "x-github-delivery": deliveryId,
      "x-hub-signature-256": signature,
      "user-agent": "GitHub-Hookshot/test",
    },
    body,
  });
}

const apiFetcher = async (url, options = {}) => {
  const target = new URL(String(url));
  assert.equal(options.headers.authorization, "Bearer github-user-token");
  if (target.pathname === "/user/installations") {
    return Response.json({
      total_count: 1,
      installations: [{
        id: APP_INSTALLATION_ID,
        app_id: Number(APP_ID),
        target_id: 248626207,
        target_type: "User",
        account: { id: 248626207, login: "SamPrimeaux", type: "User" },
        repository_selection: "selected",
        permissions: { contents: "write", metadata: "read", checks: "write" },
        suspended_at: null,
      }],
    });
  }
  if (target.pathname === "/user/installations/" + APP_INSTALLATION_ID + "/repositories") {
    return Response.json({
      total_count: 1,
      repositories: [{
        id: 1,
        full_name: "SamPrimeaux/agentsam-sdk",
        private: true,
        default_branch: "main",
      }],
    });
  }
  throw new Error("Unexpected GitHub API request: " + target.pathname);
};

test("GitHub App user installation sync persists actual permissions and repository selection", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const result = await syncGitHubAppInstallations({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    accessToken: "github-user-token",
    appId: APP_ID,
    fetchImpl: apiFetcher,
    now: 1796500000,
  });
  assert.equal(result.ok, true);
  assert.equal(result.healthStatus, "healthy");
  assert.equal(result.activeInstallationCount, 1);
  assert.equal(result.installations[0].permissions.contents, "write");
  assert.equal(result.installations[0].repositorySelection, "selected");

  const row = sqlite.prepare(
    "SELECT resource_scope_json,health_status FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get();
  const scope = JSON.parse(row.resource_scope_json);
  assert.equal(scope.github_app_installations[0].id, APP_INSTALLATION_ID);
  assert.equal(scope.github_app_installations[0].repositories[0].full_name, "SamPrimeaux/agentsam-sdk");
  assert.equal(row.health_status, "healthy");

  const owner = await resolveGitHubInstallationOwner(DB, APP_INSTALLATION_ID);
  assert.equal(owner.ok, true);
  assert.equal(owner.owner.account_id, ACCOUNT_ID);
});

test("GitHub sync retains a no-longer-visible installation until its deletion webhook arrives", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const fetchImpl = async (url, options = {}) => {
    assert.equal(options.headers.authorization, "Bearer github-user-token");
    assert.equal(new URL(String(url)).pathname, "/user/installations");
    return Response.json({ total_count: 0, installations: [] });
  };
  const sync = await syncGitHubAppInstallations({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    accessToken: "github-user-token",
    appId: APP_ID,
    fetchImpl,
    now: 1796500005,
  });
  assert.equal(sync.ok, true);
  assert.equal(sync.healthStatus, "degraded");

  const owner = await resolveGitHubInstallationOwner(DB, APP_INSTALLATION_ID);
  assert.equal(owner.ok, true);
  assert.equal(owner.owner.account_id, ACCOUNT_ID);

  const deleted = await applyGitHubInstallationWebhook({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    eventType: "installation",
    action: "deleted",
    payload: { installation: { id: APP_INSTALLATION_ID } },
    now: 1796500006,
  });
  assert.equal(deleted.status, "deleted");
  const row = sqlite.prepare(
    "SELECT resource_scope_json FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get();
  assert.equal(JSON.parse(row.resource_scope_json).github_app_installations[0].status, "deleted");
});

test("GitHub App installation webhook updates permissions, suspension and repository selection", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());

  const permissions = await applyGitHubInstallationWebhook({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    eventType: "installation",
    action: "new_permissions_accepted",
    payload: {
      installation: {
        id: APP_INSTALLATION_ID,
        account: { id: 248626207, login: "SamPrimeaux", type: "User" },
        repository_selection: "selected",
        permissions: { contents: "write", metadata: "read", checks: "write" },
      },
    },
    now: 1796500001,
  });
  assert.equal(permissions.ok, true);
  assert.equal(permissions.permissionsStatus, "accepted");

  const repositories = await applyGitHubInstallationWebhook({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    eventType: "installation_repositories",
    action: "added",
    payload: {
      installation: { id: APP_INSTALLATION_ID, repository_selection: "selected" },
      repositories_added: [{ id: 2, full_name: "SamPrimeaux/new-repo", private: true }],
      repositories_removed: [],
    },
    now: 1796500002,
  });
  assert.equal(repositories.ok, true);
  assert.equal(repositories.repositoryCount, 2);

  const suspended = await applyGitHubInstallationWebhook({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    eventType: "installation",
    action: "suspend",
    payload: { installation: { id: APP_INSTALLATION_ID, suspended_at: "2026-12-06T00:00:00Z" } },
    now: 1796500003,
  });
  assert.equal(suspended.status, "suspended");
  assert.equal(suspended.healthStatus, "degraded");

  const unsuspended = await applyGitHubInstallationWebhook({
    DB,
    accountId: ACCOUNT_ID,
    pluginInstallationId: "pinst_github_test",
    eventType: "installation",
    action: "unsuspend",
    payload: { installation: { id: APP_INSTALLATION_ID, suspended_at: null } },
    now: 1796500004,
  });
  assert.equal(unsuspended.status, "active");
  assert.equal(unsuspended.healthStatus, "healthy");

  const row = sqlite.prepare(
    "SELECT resource_scope_json FROM agentsam_plugin_installations WHERE id='pinst_github_test'",
  ).get();
  const snapshot = JSON.parse(row.resource_scope_json).github_app_installations[0];
  assert.equal(snapshot.permissions.contents, "write");
  assert.equal(snapshot.repositories.length, 2);
  assert.equal(snapshot.status, "active");
  assert.equal(snapshot.suspended_at, null);
});

test("GitHub webhook verifies signatures and records a delivery once across redelivery", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const payload = {
    installation: { id: APP_INSTALLATION_ID },
    repository: { id: 1, full_name: "SamPrimeaux/agentsam-sdk" },
    ref: "refs/heads/main",
    after: "abc123",
    before: "def456",
    created_at: "2026-12-06T00:00:00Z",
  };
  const body = JSON.stringify(payload);
  const signature = await signBody(body);
  const request = () => webhookRequest("push", "delivery-test-001", body, signature);

  const first = await handleGitHubAppWebhook(request(), {
    DB, GITHUB_WEBHOOK_SECRET: SECRET,
  });
  assert.equal(first.status, 200);
  const firstBody = await first.json();
  assert.equal(firstBody.status, "ignored");
  assert.equal(firstBody.processed, false);
  assert.equal(firstBody.ignored, true);

  const redelivery = await handleGitHubAppWebhook(request(), {
    DB, GITHUB_WEBHOOK_SECRET: SECRET,
  });
  assert.equal(redelivery.status, 200);
  const redeliveryBody = await redelivery.json();
  assert.equal(redeliveryBody.duplicate, true);
  assert.equal(redeliveryBody.status, "ignored");

  const rows = sqlite.prepare(
    "SELECT status,attempt_count,signature_valid,error_code,metadata_json FROM agentsam_webhook_events WHERE account_id=? AND provider='github'",
  ).all(ACCOUNT_ID);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "ignored");
  assert.equal(rows[0].attempt_count, 1);
  assert.equal(rows[0].signature_valid, 1);
  assert.equal(rows[0].error_code, "github_event_consumer_not_configured");
  assert.equal(JSON.parse(rows[0].metadata_json).dispatch_status, "not_configured");
});

test("GitHub webhook rejects an invalid signature before writing any delivery row", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({ installation: { id: APP_INSTALLATION_ID } });
  const response = await handleGitHubAppWebhook(
    webhookRequest("push", "delivery-invalid-001", body, "sha256=" + "0".repeat(64)),
    { DB, GITHUB_WEBHOOK_SECRET: SECRET },
  );
  assert.equal(response.status, 401);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM agentsam_webhook_events").get().count, 0);
});

test("authenticated delivery for an unmapped installation is recorded without account attribution", async t => {
  const { sqlite, DB } = fixture();
  t.after(() => sqlite.close());
  const body = JSON.stringify({
    installation: { id: 999999 },
    repository: { id: 9, full_name: "unknown/repo" },
  });
  const signature = await signBody(body);
  const response = await handleGitHubAppWebhook(
    webhookRequest("push", "delivery-unmapped-001", body, signature),
    { DB, GITHUB_WEBHOOK_SECRET: SECRET },
  );
  assert.equal(response.status, 202);
  assert.equal((await response.json()).reason, "github_installation_unmapped");
  const duplicate = await handleGitHubAppWebhook(
    webhookRequest("push", "delivery-unmapped-001", body, signature),
    { DB, GITHUB_WEBHOOK_SECRET: SECRET },
  );
  assert.equal(duplicate.status, 202);
  assert.equal((await duplicate.json()).duplicate, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM agentsam_webhook_events").get().count, 1);
  const row = sqlite.prepare(
    "SELECT account_id,tenant_id,status,error_code FROM agentsam_webhook_events WHERE provider='github'",
  ).get();
  assert.equal(row.account_id, null);
  assert.equal(row.tenant_id, "unassigned");
  assert.equal(row.status, "ignored");
  assert.equal(row.error_code, "github_installation_unmapped");
});

test("signature verifier rejects missing secrets and malformed signatures", async () => {
  const body = new TextEncoder().encode("{}");
  assert.equal(await verifyGitHubWebhookSignature(body, "", SECRET), false);
  assert.equal(await verifyGitHubWebhookSignature(body, "sha256=bad", SECRET), false);
  assert.equal(await verifyGitHubWebhookSignature(body, "sha256=" + "a".repeat(64), ""), false);
});
