import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  beginGmailOAuth,
  completeGmailOAuth,
  isGmailOAuthCallbackRequest,
  saveOauthState,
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

  const inserted = calls.find((entry) => /INSERT INTO oauth_state_nonces/.test(entry.sql));
  assert.ok(inserted, "PKCE state must use oauth_state_nonces");
  assert.ok(calls.every((entry) => !/agentsam_gmail_oauth_pending/.test(entry.sql)));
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


test("Gmail provider connection metadata is owned by the Local Studio Google web client", async () => {
  const { readFile } = await import("node:fs/promises");
  const source = await readFile(new URL("../../apps/local-studio/backend/worker/gmail-service.js", import.meta.url), "utf8");
  assert.match(source, /oauth_owner: "local-studio"/);
  assert.match(source, /const clientId = clean\(env\.GOOGLE_CLIENT_ID\)/);
  assert.match(source, /oauth_client_id: clientId/);
  assert.match(source, /isLocalStudioGmailGrant\(row, env\)/);
});

test("Gmail OAuth refuses to overwrite a Local Studio grant owned by another Google OAuth client", async (t) => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE oauth_state_nonces (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_id TEXT NOT NULL, provider TEXT NOT NULL,
      state_hash TEXT NOT NULL, code_verifier_encrypted TEXT NOT NULL, redirect_after TEXT,
      metadata_json TEXT NOT NULL DEFAULT '{}', expires_at INTEGER NOT NULL,
      consumed_at INTEGER, created_at INTEGER NOT NULL
    );
    CREATE TABLE user_oauth_tokens (
      account_id TEXT NOT NULL, provider TEXT NOT NULL, account_identifier TEXT NOT NULL,
      access_token_encrypted TEXT, refresh_token_encrypted TEXT, scopes TEXT,
      expires_at INTEGER, is_active INTEGER DEFAULT 1, revoked_at INTEGER,
      metadata_json TEXT NOT NULL DEFAULT '{}', created_at INTEGER, updated_at INTEGER,
      PRIMARY KEY (account_id, provider, account_identifier)
    );
    INSERT INTO user_oauth_tokens
      (account_id, provider, account_identifier, access_token_encrypted, refresh_token_encrypted, scopes, expires_at, is_active, metadata_json)
    VALUES
      ('acct_test', 'google_gmail', 'sam@example.test', 'existing-access', 'existing-refresh', 'gmail.modify', 9999999999, 1,
       '{"oauth_owner":"local-studio","oauth_client_id":"different-google-client","product":"local-studio"}');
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
  const state = "gmail_owner_conflict_state";
  await saveOauthState(env, {
    state,
    userId: "acct_test",
    verifier: "valid-pkce-verifier-for-google",
    returnTo: "/mail",
    provider: "google_gmail",
  });

  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; sqlite.close(); });
  globalThis.fetch = async (url) => {
    if (String(url).includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "new-google-token" });
    return Response.json({ email: "sam@example.test" });
  };

  const response = await completeGmailOAuth(
    new Request(`https://agentsam.inneranimalmedia.com/api/oauth/google/callback?code=oauth-code&state=${state}`),
    env,
  );
  assert.equal(response.status, 409);
  const row = sqlite.prepare(
    "SELECT access_token_encrypted, refresh_token_encrypted, metadata_json FROM user_oauth_tokens WHERE account_id='acct_test' AND provider='google_gmail'",
  ).get();
  assert.equal(row.access_token_encrypted, "existing-access");
  assert.equal(row.refresh_token_encrypted, "existing-refresh");
  assert.match(row.metadata_json, /different-google-client/);
});
