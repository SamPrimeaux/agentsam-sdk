import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  beginGmailOAuth,
  completeGmailOAuth,
  isLocalStudioGmailGrant,
} from "./gmail-service.js";

const CLIENT_ID = "local-studio-google-client";
const CLIENT_SECRET = "local-studio-google-secret";
const VAULT_KEY = "test-local-studio-vault-key";

function fixture({ legacyGrant = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE user_oauth_tokens (
    account_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    account_identifier TEXT NOT NULL,
    expires_at INTEGER,
    created_at INTEGER DEFAULT (unixepoch()),
    updated_at INTEGER DEFAULT (unixepoch()),
    access_token_encrypted TEXT,
    refresh_token_encrypted TEXT,
    scopes TEXT,
    metadata_json TEXT,
    is_active INTEGER NOT NULL DEFAULT 1,
    revoked_at INTEGER,
    last_refresh_at INTEGER,
    last_refresh_error_code TEXT,
    refresh_failure_count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (account_id, provider, account_identifier)
  )`);
  if (legacyGrant) {
    sqlite.prepare(`INSERT INTO user_oauth_tokens (
      account_id,provider,account_identifier,access_token_encrypted,
      refresh_token_encrypted,metadata_json,is_active
    ) VALUES (?,?,?,?,?,?,1)`).run(
      "au_test", "google_gmail", "owner@example.com", "legacy-access-cipher",
      "legacy-refresh-cipher", JSON.stringify({ product: "agentsam-work", email: "owner@example.com" }),
    );
  }

  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let values = [];
      const bound = {
        bind(...args) { values = args; return bound; },
        run(...args) { const result = statement.run(...(args.length ? args : values)); return { meta: { changes: Number(result.changes || 0) } }; },
        first(...args) { return statement.get(...(args.length ? args : values)) || null; },
        all(...args) { return { results: statement.all(...(args.length ? args : values)) }; },
      };
      return bound;
    },
  };

  return {
    sqlite,
    env: {
      DB,
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      GOOGLE_AGENT_DESKTOP_CLIENT_ID: "agent-desktop-identity-client",
      VAULT_MASTER_KEY: VAULT_KEY,
    },
  };
}

async function startOAuth(env) {
  const response = await beginGmailOAuth(
    new Request("https://agentsam.inneranimalmedia.com/api/oauth/google/start", { method: "GET" }),
    env,
    "au_test",
  );
  assert.equal(response.status, 200);
  return new URL((await response.json()).authorize_url);
}

async function withGoogleFetch(handler, callback) {
  const previous = globalThis.fetch;
  globalThis.fetch = handler;
  try {
    return await callback();
  } finally {
    globalThis.fetch = previous;
  }
}

function providerFetch({ refreshToken = "google-refresh-token" } = {}) {
  return async (input, init = {}) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com/token")) {
      const body = new URLSearchParams(init.body || "");
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.equal(body.get("client_id"), CLIENT_ID);
      assert.equal(body.get("client_secret"), CLIENT_SECRET);
      return Response.json({
        access_token: "google-access-token",
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
        expires_in: 3600,
        scope: "openid email https://www.googleapis.com/auth/gmail.readonly",
      });
    }
    if (url.includes("openidconnect.googleapis.com/v1/userinfo")) {
      assert.equal(init.headers.authorization, "Bearer google-access-token");
      return Response.json({ email: "owner@example.com" });
    }
    throw new Error("unexpected_google_request:" + url);
  };
}

test("Gmail OAuth requests offline consent from the Local Studio Google client", async () => {
  const { env, sqlite } = fixture();
  try {
    const url = await startOAuth(env);
    assert.equal(url.searchParams.get("client_id"), CLIENT_ID);
    assert.notEqual(url.searchParams.get("client_id"), env.GOOGLE_AGENT_DESKTOP_CLIENT_ID);
    assert.equal(url.searchParams.get("access_type"), "offline");
    assert.equal(url.searchParams.get("prompt"), "consent");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.ok(url.searchParams.get("scope").includes("gmail.modify"));
    assert.ok(url.searchParams.get("scope").includes("gmail.send"));
  } finally {
    sqlite.close();
  }
});

test("Gmail OAuth preserves a foreign provider row and stores a separate Local Studio grant", async () => {
  const { env, sqlite } = fixture({ legacyGrant: true });
  const before = sqlite.prepare(
    "SELECT access_token_encrypted,refresh_token_encrypted,metadata_json FROM user_oauth_tokens WHERE account_id=? AND provider='google_gmail'",
  ).get("au_test");
  try {
    const authorize = await startOAuth(env);
    const callback = new Request(
      "https://agentsam.inneranimalmedia.com/api/oauth/google/callback?code=sample-code&state=" +
        encodeURIComponent(authorize.searchParams.get("state")),
    );
    const response = await withGoogleFetch(providerFetch(), () => completeGmailOAuth(callback, env));
    assert.equal(response.status, 302);
    const after = sqlite.prepare(
      "SELECT access_token_encrypted,refresh_token_encrypted,metadata_json FROM user_oauth_tokens WHERE account_id=? AND provider='google_gmail'",
    ).get("au_test");
    assert.deepEqual(after, before);
    const local = sqlite.prepare(
      "SELECT provider,metadata_json,refresh_token_encrypted FROM user_oauth_tokens WHERE account_id=? AND provider='local-studio:google_gmail'",
    ).get("au_test");
    assert.ok(local);
    assert.ok(local.refresh_token_encrypted);
    assert.equal(JSON.parse(local.metadata_json).oauth_owner, "local-studio");
    assert.equal(JSON.parse(local.metadata_json).oauth_client_id, CLIENT_ID);
  } finally {
    sqlite.close();
  }
});

test("Gmail OAuth refuses to persist a connection without a refresh token", async () => {
  const { env, sqlite } = fixture();
  try {
    const authorize = await startOAuth(env);
    const callback = new Request(
      "https://agentsam.inneranimalmedia.com/api/oauth/google/callback?code=sample-code&state=" +
        encodeURIComponent(authorize.searchParams.get("state")),
    );
    const response = await withGoogleFetch(providerFetch({ refreshToken: "" }), () => completeGmailOAuth(callback, env));
    assert.equal(response.status, 409);
    assert.equal(sqlite.prepare("SELECT COUNT(*) AS count FROM user_oauth_tokens").get().count, 0);
  } finally {
    sqlite.close();
  }
});

test("Gmail grant ownership requires the exact Local Studio OAuth client", () => {
  assert.equal(isLocalStudioGmailGrant({
    metadata_json: JSON.stringify({ oauth_owner: "local-studio", oauth_client_id: CLIENT_ID }),
  }, { GOOGLE_CLIENT_ID: CLIENT_ID }), true);
  assert.equal(isLocalStudioGmailGrant({
    metadata_json: JSON.stringify({ product: "agentsam-work", oauth_client_id: CLIENT_ID }),
  }, { GOOGLE_CLIENT_ID: CLIENT_ID }), false);
  assert.equal(isLocalStudioGmailGrant({
    oauth_owner: "local-studio",
    oauth_client_id: "another-google-client",
    metadata_json: "{}",
  }, { GOOGLE_CLIENT_ID: CLIENT_ID }), false);
  assert.equal(isLocalStudioGmailGrant({
    metadata_json: JSON.stringify({ oauth_owner: "local-studio", oauth_client_id: "legacy-local-studio" }),
  }, { GOOGLE_CLIENT_ID: CLIENT_ID }), false);
});
