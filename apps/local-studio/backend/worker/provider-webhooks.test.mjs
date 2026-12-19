import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { handleOpenAIWebhook, verifyStandardWebhookSignature } from "./openai-webhooks.js";
import { normalizeProviderWebhookEvent, consumeProviderWebhookEvent } from "./provider-webhook-consumers.js";

const KEY_BYTES = Buffer.from("unit-test-signing-key-0123456789");
const SECRET = "whsec_" + KEY_BYTES.toString("base64");
const sign = (id, ts, body, key = KEY_BYTES) => "v1," + createHmac("sha256", key).update(`${id}.${ts}.${body}`).digest("base64");
const nowTs = () => Math.floor(Date.now() / 1000);

function d1(db) {
  return { prepare(sql) {
    const st = db.prepare(sql); let params = [];
    const o = {
      bind(...p) { params = p; return o; },
      async run() { const r = st.run(...params); return { success: true, meta: { changes: Number(r.changes) } }; },
      async all() { return { results: st.all(...params) }; },
      async first() { return st.get(...params) ?? null; },
    };
    return o;
  } };
}

function freshEnv({ registered = true, events = ["response.completed", "batch.failed"] } = {}) {
  const db = new DatabaseSync(":memory:");
  db.exec(`
    CREATE TABLE agentsam_webhooks (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL, direction TEXT NOT NULL DEFAULT 'inbound',
      status TEXT NOT NULL DEFAULT 'active', endpoint_url TEXT NOT NULL, events_json TEXT NOT NULL DEFAULT '[]',
      last_verified_at_unix INTEGER, last_event_at_unix INTEGER, last_error_code TEXT, last_error_message TEXT, updated_at_unix INTEGER);
    CREATE TABLE agentsam_webhook_events (id TEXT PRIMARY KEY, account_id TEXT, user_id TEXT, webhook_id TEXT, provider TEXT NOT NULL, event_type TEXT NOT NULL,
      provider_event_id TEXT, provider_object_id TEXT, dedupe_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'received', signature_valid INTEGER NOT NULL DEFAULT 0,
      workflow_run_id TEXT, attempt_count INTEGER NOT NULL DEFAULT 1, payload_json TEXT, headers_json TEXT, metadata_json TEXT NOT NULL DEFAULT '{}',
      error_code TEXT, error_message TEXT, provider_created_at_unix INTEGER, received_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), processed_at_unix INTEGER,
      payload_expires_at_unix INTEGER, expires_at_unix INTEGER);
    CREATE UNIQUE INDEX ux_events_dedupe ON agentsam_webhook_events(account_id, provider, dedupe_key);
    CREATE TABLE agentsam_hook (id TEXT, account_id TEXT, user_id TEXT, scope_type TEXT, scope_ref TEXT, provider TEXT, trigger TEXT, event_type TEXT, hook_key TEXT,
      handler_type TEXT, handler_config_json TEXT, metadata_json TEXT, match_json TEXT, failure_mode TEXT, timeout_ms INTEGER, priority INTEGER, workflow_id TEXT,
      description TEXT, is_active INTEGER);
  `);
  if (registered) db.prepare("INSERT INTO agentsam_webhooks (id, account_id, provider, endpoint_url, events_json) VALUES ('awh_t','acct_t','openai','https://example.test/api/webhooks/openai',?)").run(JSON.stringify(events));
  return { env: { DB: d1(db), OPENAI_WEBHOOK_SECRET: SECRET }, db };
}

function delivery({ id = "msg_1", type = "response.completed", dataId = "resp_1", secret = KEY_BYTES, ts = nowTs() } = {}) {
  const body = JSON.stringify({ object: "event", id: "evt_" + id, type, created_at: ts, data: { id: dataId } });
  return new Request("https://example.test/api/webhooks/openai", {
    method: "POST", body,
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sign(id, ts, body, secret), "content-type": "application/json" },
  });
}

test("standard webhooks signature: valid, tampered, stale, wrong key, multiple signatures", async () => {
  const body = '{"a":1}', ts = nowTs(), raw = new TextEncoder().encode(body);
  const base = { secret: SECRET, id: "m1", timestamp: String(ts), rawBody: raw };
  assert.equal(await verifyStandardWebhookSignature({ ...base, signatureHeader: sign("m1", ts, body) }), true);
  assert.equal(await verifyStandardWebhookSignature({ ...base, signatureHeader: sign("m1", ts, body) + " v1,AAAA" }), true);
  assert.equal(await verifyStandardWebhookSignature({ ...base, signatureHeader: "v1,AAAA " + sign("m1", ts, body) }), true);
  assert.equal(await verifyStandardWebhookSignature({ ...base, rawBody: new TextEncoder().encode('{"a":2}'), signatureHeader: sign("m1", ts, body) }), false);
  assert.equal(await verifyStandardWebhookSignature({ ...base, signatureHeader: sign("m1", ts, body, Buffer.from("other-key-other-key-other-key-00")) }), false);
  assert.equal(await verifyStandardWebhookSignature({ ...base, timestamp: String(ts - 1000), signatureHeader: sign("m1", ts - 1000, body) }), false);
  assert.equal(await verifyStandardWebhookSignature({ ...base, signatureHeader: "" }), false);
});

test("openai receiver: 503 without secret, 401 on bad signature, 202 when unmapped", async () => {
  const { env } = freshEnv();
  assert.equal((await handleOpenAIWebhook(delivery(), { ...env, OPENAI_WEBHOOK_SECRET: "" })).status, 503);
  assert.equal((await handleOpenAIWebhook(delivery({ secret: Buffer.from("wrong-wrong-wrong-wrong-wrong-00") }), env)).status, 401);
  const { env: bare } = freshEnv({ registered: false });
  const res = await handleOpenAIWebhook(delivery(), bare);
  assert.equal(res.status, 202);
  assert.equal((await res.json()).reason, "openai_webhook_registration_unmapped");
});

test("openai receiver: signed delivery is ledgered, consumed (processed), deduped on retry", async () => {
  const { env, db } = freshEnv();
  const res = await handleOpenAIWebhook(delivery(), env);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "processed");
  const row = db.prepare("SELECT * FROM agentsam_webhook_events").get();
  assert.equal(row.status, "processed");
  assert.equal(row.account_id, "acct_t");
  assert.equal(row.provider_object_id, "resp_1");
  const meta = JSON.parse(row.metadata_json);
  assert.equal(meta.consumer, "provider-webhook-analytics");
  assert.equal(meta.event_key, "openai.response.completed");
  assert.equal(meta.analytics.outcome, "success");
  assert.equal(db.prepare("SELECT last_event_at_unix FROM agentsam_webhooks").get().last_event_at_unix > 0, true);

  const again = await handleOpenAIWebhook(delivery(), env);
  assert.equal((await again.json()).duplicate, true);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agentsam_webhook_events").get().n, 1);
});

test("openai receiver: event outside the registered list is ignored, not dropped", async () => {
  const { env, db } = freshEnv({ events: ["response.completed"] });
  const res = await handleOpenAIWebhook(delivery({ id: "msg_2", type: "batch.failed", dataId: "batch_1" }), env);
  assert.equal(res.status, 200);
  const row = db.prepare("SELECT status, error_code FROM agentsam_webhook_events").get();
  assert.equal(row.status, "ignored");
  assert.equal(row.error_code, "openai_event_not_registered");
});

test("normalization covers openai, github and generic providers", () => {
  const n = (provider, eventType, payload) => normalizeProviderWebhookEvent({ provider, eventType, payload });
  assert.equal(n("openai", "batch.failed", { data: { id: "b1" } }).summary.outcome, "failure");
  assert.equal(n("openai", "agent.session.action_required", { data: {} }).summary.outcome, "attention");
  assert.equal(n("openai", "safety.alert.created", { data: {} }).summary.outcome, "attention");
  assert.equal(n("openai", "agent.environment.expired", { data: {} }).summary.outcome, "terminated");
  const run = n("github", "workflow_run", { action: "completed", repository: { full_name: "o/r" }, workflow_run: { name: "ci", conclusion: "success", head_branch: "main", run_started_at: "2026-12-18T17:00:00Z", updated_at: "2026-12-18T17:03:30Z" } });
  assert.equal(run.eventKey, "github.workflow_run.completed");
  assert.equal(run.summary.conclusion, "success");
  assert.equal(run.summary.durationSeconds, 210);
  assert.equal(n("github", "pull_request", { action: "closed", pull_request: { merged: true, number: 7 } }).summary.outcome, "merged");
  assert.equal(n("github", "push", { ref: "refs/heads/main", commits: [{}, {}] }).summary.commits, 2);
  assert.equal(n("github", "security_advisory", { action: "published", security_advisory: { severity: "high" } }).summary.severity, "high");
  assert.equal(n("cloudflare", "zero_trust.finding", { id: "f1", alert_type: "dlp" }).eventKey, "cloudflare.zero_trust.finding");
});

test("consumer never throws and reports zero dispatch when no hook matches", async () => {
  const { env } = freshEnv();
  const out = await consumeProviderWebhookEvent(env, { accountId: "acct_t", webhookId: "awh_t", provider: "github", eventType: "check_run", deliveryId: "d1", ledgerId: "whe_1", payload: { action: "completed", check_run: { conclusion: "failure" } } });
  assert.equal(out.status, "processed");
  assert.equal(out.metadata.dispatch.dispatched, 0);
  const broken = await consumeProviderWebhookEvent({ DB: { prepare() { throw new Error("boom"); } } }, { accountId: "acct_t", provider: "github", eventType: "push", deliveryId: "d2", ledgerId: "whe_2", payload: {} });
  assert.equal(broken.status, "processed");
});
