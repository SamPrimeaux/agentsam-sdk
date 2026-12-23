import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  beginGmailOAuth,
  completeGmailOAuth,
  isGmailOAuthCallbackRequest,
} from "../../apps/local-studio/backend/worker/gmail-service.js";

function fakeDb(calls) {
  return {
    prepare(sql) {
      return {
        args: [],
        bind(...args) {
          this.args = args;
          return this;
        },
        async run() {
          calls.push({ kind: "run", sql, args: this.args });
          return { meta: { changes: 1 } };
        },
        async first() {
          calls.push({ kind: "first", sql, args: this.args });
          if (/FROM agentsam_plugins/.test(sql)) return { id: "plugin-google-gmail" };
          return null;
        },
      };
    },
  };
}

test("Gmail OAuth reuses the canonical Google callback and encrypted OAuth-state authority", async () => {
  const calls = [];
  const env = {
    DB: fakeDb(calls),
    GOOGLE_CLIENT_ID: "google-web-client",
    GOOGLE_CLIENT_SECRET: "google-web-secret",
    VAULT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  };
  const request = new Request("https://agentsam.inneranimalmedia.com/api/work/gmail/oauth/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ return_to: "/mail" }),
  });

  const response = await beginGmailOAuth(request, env, "acct_test");
  assert.equal(response.status, 200);
  const payload = await response.json();
  const authorize = new URL(payload.authorize_url);
  assert.equal(authorize.origin + authorize.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(
    authorize.searchParams.get("redirect_uri"),
    "https://agentsam.inneranimalmedia.com/api/oauth/google/callback",
  );
  assert.equal(authorize.searchParams.get("access_type"), "offline");
  assert.equal(authorize.searchParams.get("code_challenge_method"), "S256");
  assert.match(authorize.searchParams.get("state") || "", /^gmail_/);
  const scopes = new Set((authorize.searchParams.get("scope") || "").split(" "));
  assert.ok(scopes.has("https://www.googleapis.com/auth/gmail.modify"));
  assert.ok(scopes.has("https://www.googleapis.com/auth/gmail.send"));

  const inserted = calls.find((entry) => /INSERT INTO agentsam_plugin_oauth_states/.test(entry.sql));
  assert.ok(inserted, "PKCE state must use the canonical plugin OAuth state store");
  assert.ok(calls.every((entry) => !/agentsam_gmail_oauth_pending|oauth_state_nonces/.test(entry.sql)));
  assert.ok(inserted.args.some((value) => value === "google_gmail"));
  assert.ok(!inserted.args.includes("google-web-secret"));
});

test("Gmail callback dispatch is scoped by gmail_ state", () => {
  assert.equal(
    isGmailOAuthCallbackRequest(
      new Request("https://agentsam.inneranimalmedia.com/api/oauth/google/callback?state=gmail_abc&code=ok"),
    ),
    true,
  );
  assert.equal(
    isGmailOAuthCallbackRequest(
      new Request("https://agentsam.inneranimalmedia.com/api/oauth/google/callback?state=cli_abc&code=ok"),
    ),
    false,
  );
});


test("Gmail provider connection metadata is owned by the AgentSam plugin Google web client", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../../apps/local-studio/backend/worker/gmail-service.js", import.meta.url), "utf8");
  assert.match(source, /oauth_owner:"agentsam-plugin"/);
  assert.match(source, /const clientId = clean\(env\.GOOGLE_CLIENT_ID\)/);
  assert.match(source, /oauth_client_id:clientId/);
  assert.match(source, /isLocalStudioGmailGrant\(row, env\)/);
});

test("Gmail OAuth refuses to overwrite an AgentSam plugin grant owned by another Google OAuth client", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE agentsam_plugins (
      id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL, provider_key TEXT NOT NULL,
      plugin_kind TEXT NOT NULL, auth_type TEXT NOT NULL, display_name TEXT NOT NULL,
      config_json TEXT NOT NULL DEFAULT '{}',
      composer_visible INTEGER DEFAULT 1, settings_visible INTEGER DEFAULT 1
    );
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, instance_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 1, setup_status TEXT NOT NULL DEFAULT 'connected',
      secret_ref TEXT, resource_scope_json TEXT NOT NULL DEFAULT '{}', config_json TEXT NOT NULL DEFAULT '{}',
      health_status TEXT NOT NULL DEFAULT 'unknown', composer_visible INTEGER DEFAULT 1, settings_visible INTEGER DEFAULT 1,
      created_at INTEGER DEFAULT 0, updated_at INTEGER DEFAULT 0
    );
    CREATE TABLE agentsam_plugin_oauth_states (
      state_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, client_id TEXT NOT NULL,
      verifier_ciphertext TEXT NOT NULL, scopes_json TEXT NOT NULL, resource_url TEXT NOT NULL, redirect_uri TEXT NOT NULL,
      source_client TEXT NOT NULL DEFAULT 'web', expires_at INTEGER NOT NULL, consumed_at INTEGER,
      created_at INTEGER DEFAULT 0, flow_kind TEXT NOT NULL DEFAULT 'provider', provider_key TEXT,
      installation_id TEXT, state_format TEXT NOT NULL, metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE agentsam_plugin_oauth_grants (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, installation_id TEXT NOT NULL UNIQUE,
      grant_kind TEXT NOT NULL, provider_key TEXT NOT NULL, provider_account_id TEXT, client_id TEXT,
      resource_url TEXT, issuer_url TEXT, credentials_ciphertext TEXT, credential_format TEXT NOT NULL,
      scopes_json TEXT NOT NULL, expires_at INTEGER, connected_at INTEGER, updated_at INTEGER,
      revoked_at INTEGER, last_refresh_at INTEGER, last_refresh_error_code TEXT,
      refresh_failure_count INTEGER DEFAULT 0, metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    INSERT INTO agentsam_plugins
      (id,plugin_key,provider_key,plugin_kind,auth_type,display_name,composer_visible,settings_visible)
    VALUES ('plugin-google-gmail','google-gmail','google_gmail','oauth','oauth','Gmail',1,1);
    INSERT INTO agentsam_plugin_installations
      (id,account_id,plugin_id,instance_key,enabled,setup_status,resource_scope_json,config_json,health_status)
    VALUES ('pinst-existing','acct_test','plugin-google-gmail','sam@example.test',1,'connected',
      '{"provider_account_id":"sam@example.test"}','{}','healthy');
    INSERT INTO agentsam_plugin_oauth_grants
      (id,account_id,plugin_id,installation_id,grant_kind,provider_key,provider_account_id,client_id,
       resource_url,issuer_url,credentials_ciphertext,credential_format,scopes_json,expires_at,
       connected_at,updated_at,metadata_json)
    VALUES ('pgrant-existing','acct_test','plugin-google-gmail','pinst-existing','provider','google_gmail',
      'sam@example.test','different-google-client','https://www.googleapis.com/','https://accounts.google.com',
      'existing-ciphertext','oauth-envelope-v1','["https://www.googleapis.com/auth/gmail.modify"]',
      9999999999,1,1,'{"oauth_owner":"agentsam-plugin","oauth_client_id":"different-google-client"}');
  `);
  const db = {
    prepare(sql) {
      let values = [];
      const statement = sqlite.prepare(sql);
      return {
        bind(...args) { values = args; return this; },
        async first() { return statement.get(...values) ?? null; },
        async all() { return { results: statement.all(...values) }; },
        async run() {
          const result = statement.run(...values);
          return { meta: { changes: Number(result.changes || 0) } };
        },
      };
    },
  };
  const env = {
    DB: db,
    GOOGLE_CLIENT_ID: "current-google-client",
    GOOGLE_CLIENT_SECRET: "google-web-secret",
    VAULT_MASTER_KEY: Buffer.alloc(32, 7).toString("base64"),
  };
  const startResponse = await beginGmailOAuth(
    new Request("https://agentsam.inneranimalmedia.com/api/work/gmail/oauth/start", { method: "POST" }),
    env,
    "acct_test",
  );
  assert.equal(startResponse.status, 200);
  const startPayload = await startResponse.json();
  const state = new URL(startPayload.authorize_url).searchParams.get("state");
  assert.match(state || "", /^gmail_/);

  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; sqlite.close(); });
  globalThis.fetch = async (url) => {
    if (String(url).includes("oauth2.googleapis.com/token")) {
      return Response.json({ access_token: "new-google-token", refresh_token: "new-google-refresh", expires_in: 3600 });
    }
    return Response.json({ email: "sam@example.test" });
  };

  const response = await completeGmailOAuth(
    new Request(`https://agentsam.inneranimalmedia.com/api/oauth/google/callback?code=oauth-code&state=${state}`),
    env,
  );
  assert.equal(response.status, 409);
  const row = sqlite.prepare(
    "SELECT client_id,credentials_ciphertext,metadata_json FROM agentsam_plugin_oauth_grants WHERE installation_id='pinst-existing'",
  ).get();
  assert.equal(row.client_id, "different-google-client");
  assert.equal(row.credentials_ciphertext, "existing-ciphertext");
  assert.match(row.metadata_json, /different-google-client/);
});
