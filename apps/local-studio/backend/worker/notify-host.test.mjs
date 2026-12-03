import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webcrypto as crypto } from "node:crypto";
import { createNotifyHost, handleNotifyRoutes } from "./notify-host.js";
import { generateVapidKeys } from "@inneranimalmedia/agentsam-communications";

function makeEnv({ channels = {}, phone = "+1 (337) 555-0100", vapid } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../../../migrations/runtime/0010_agentsam_notifications.sql", import.meta.url), "utf8"));
  sqlite.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, meta_json TEXT);
    CREATE TABLE agentsam_hook (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT, external_id TEXT, trigger TEXT NOT NULL,
      command TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', metadata TEXT, is_active INTEGER DEFAULT 1, hook_key TEXT,
      handler_type TEXT, handler_config TEXT, event_type TEXT, updated_at TEXT);
    CREATE TABLE agentsam_approval_queue (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, tool_key TEXT, handler_key TEXT,
      action_summary TEXT NOT NULL, response_json TEXT NOT NULL DEFAULT '{}', approval_type TEXT NOT NULL DEFAULT 'tool',
      risk_level TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'pending', approved_by TEXT, decided_at INTEGER,
      expires_at INTEGER, notified_at INTEGER);
  `);
  sqlite.prepare("INSERT INTO accounts VALUES ('acct-1', ?)").run(JSON.stringify({ notifications: { phone, channels } }));
  const DB = { prepare: (sql) => ({ bind: (...a) => { const st = sqlite.prepare(sql); return { run: () => ({ meta: { changes: st.run(...a).changes } }), first: () => st.get(...a) || null, all: () => ({ results: st.all(...a) }) }; } }) };
  return { env: { DB, VAPID_PRIVATE_JWK: vapid ? JSON.stringify(vapid) : undefined }, sqlite };
}
const ctx = { accountId: "acct-1", actorId: "acct-1" };
const json = (path, method, body) => new Request(`https://studio.test${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

test("iMessage tools are off until the user enables the channel in Settings", async () => {
  const { env } = makeEnv({ channels: { imessage: false } });
  const { handlers } = createNotifyHost(env);
  await assert.rejects(handlers.imessage_send({ args: { text: "hi" }, context: ctx }), /imessage_not_authorized/);
});

test("approval ask -> Mac claims it -> phone reply decides the approval queue row", async () => {
  const { env, sqlite } = makeEnv({ channels: { imessage: true } });
  const { handlers } = createNotifyHost(env);
  const ask = await handlers.imessage_request_approval({ args: { prompt: "Deploy to prod?" }, context: ctx });
  assert.match(ask.token, /^[0-9a-f]{8}$/);
  assert.equal(sqlite.prepare("SELECT status FROM agentsam_approval_queue WHERE id=?").get(ask.approval_id).status, "pending");

  const claim = await (await handleNotifyRoutes(json("/api/notify/imessage/claim", "POST", {}), env, "acct-1")).json();
  assert.equal(claim.messages.length, 1);
  assert.equal(claim.messages[0].to, "+13375550100");
  assert.match(claim.messages[0].text, new RegExp(`approve ${ask.token}`));
  const second = await (await handleNotifyRoutes(json("/api/notify/imessage/claim", "POST", {}), env, "acct-1")).json();
  assert.equal(second.messages.length, 0, "a claimed message is never handed out twice");
  await handleNotifyRoutes(json("/api/notify/imessage/result", "POST", { id: claim.messages[0].id, ok: true }), env, "acct-1");

  assert.equal((await handlers.imessage_approval_status({ args: { token: ask.token }, context: ctx })).status, "pending");
  const stranger = await (await handleNotifyRoutes(json("/api/notify/imessage/inbound", "POST", { messages: [{ row_id: 1, handle: "+19995550000", text: `approve ${ask.token}` }] }), env, "acct-1")).json();
  assert.equal(stranger.results[0].outcome, "handle_mismatch");
  assert.equal(sqlite.prepare("SELECT status FROM agentsam_approval_queue WHERE id=?").get(ask.approval_id).status, "pending");

  const real = await (await handleNotifyRoutes(json("/api/notify/imessage/inbound", "POST", { messages: [{ row_id: 2, handle: "+13375550100", text: `approve ${ask.token}` }] }), env, "acct-1")).json();
  assert.equal(real.results[0].outcome, "approved");
  const row = sqlite.prepare("SELECT status, approved_by FROM agentsam_approval_queue WHERE id=?").get(ask.approval_id);
  assert.deepEqual({ ...row }, { status: "approved", approved_by: "imessage" });
  assert.equal((await handlers.imessage_approval_status({ args: { token: ask.token }, context: ctx })).status, "approved");
});

test("a dashboard decision wins over a still-pending text", async () => {
  const { env, sqlite } = makeEnv({ channels: { imessage: true } });
  const { handlers } = createNotifyHost(env);
  const ask = await handlers.imessage_request_approval({ args: { prompt: "Run?" }, context: ctx });
  sqlite.prepare("UPDATE agentsam_approval_queue SET status='denied' WHERE id=?").run(ask.approval_id);
  assert.equal((await handlers.imessage_approval_status({ args: { token: ask.token }, context: ctx })).status, "denied");
});

test("failed Mac report returns the row to pending without spending an attempt when blocked", async () => {
  const { env, sqlite } = makeEnv({ channels: { imessage: true } });
  const { handlers } = createNotifyHost(env);
  const sent = await handlers.imessage_send({ args: { text: "hello" }, context: ctx });
  const [m] = (await (await handleNotifyRoutes(json("/api/notify/imessage/claim", "POST", {}), env, "acct-1")).json()).messages;
  await handleNotifyRoutes(json("/api/notify/imessage/result", "POST", { id: m.id, blocked: true, error_code: "needs_automation_permission" }), env, "acct-1");
  const row = sqlite.prepare("SELECT status, attempts, last_error FROM notification_outbox WHERE id=?").get(sent.outboxId);
  assert.deepEqual({ ...row }, { status: "pending", attempts: 0, last_error: "needs_automation_permission" });
});

test("push devices are stored on agentsam_hook, deduped, listed without keys, and removable", async () => {
  const { env, sqlite } = makeEnv({ vapid: (await generateVapidKeys()).privateJwk });
  const subscription = { endpoint: "https://push.example.test/abc", keys: { p256dh: "BP".padEnd(87, "A"), auth: "A".repeat(22) } };
  const save = async () => (await handleNotifyRoutes(json("/api/push/subscribe", "POST", { subscription }), env, "acct-1")).json();
  assert.equal((await save()).created, true);
  assert.equal((await save()).created, false);
  assert.equal(sqlite.prepare("SELECT count(*) c FROM agentsam_hook WHERE handler_type='web_push'").get().c, 1);
  const devices = await (await handleNotifyRoutes(json("/api/push/devices", "GET"), env, "acct-1")).json();
  assert.deepEqual(devices, { ok: true, count: 1, devices: [{ host: "push.example.test" }] });
  const bad = await handleNotifyRoutes(json("/api/push/subscribe", "POST", { subscription: { endpoint: "http://x", keys: {} } }), env, "acct-1");
  assert.equal(bad.status, 400);
  await handleNotifyRoutes(json("/api/push/subscribe", "DELETE", { endpoint: subscription.endpoint }), env, "acct-1");
  assert.equal((await (await handleNotifyRoutes(json("/api/push/devices", "GET"), env, "acct-1")).json()).count, 0);
});

test("vapid-key route reports not configured instead of leaking or crashing", async () => {
  const none = await handleNotifyRoutes(json("/api/push/vapid-key", "GET"), makeEnv().env, "acct-1");
  assert.equal(none.status, 503);
  const keys = await generateVapidKeys();
  const ok = await (await handleNotifyRoutes(json("/api/push/vapid-key", "GET"), makeEnv({ vapid: keys.privateJwk }).env, "acct-1")).json();
  assert.equal(ok.public_key, keys.publicKey);
  assert.equal(JSON.stringify(ok).includes(keys.privateJwk.d), false);
});

test("routes ignore paths they do not own", async () => {
  assert.equal(await handleNotifyRoutes(json("/api/push/nope", "GET"), makeEnv().env, "acct-1"), null);
});


test("Resend notification tool delegates to InnerAnimalMedia with the authenticated session", async () => {
  const { env } = makeEnv();
  const requests = [];
  env.INNERANIMALMEDIA = {
    fetch: async (request) => {
      requests.push(request);
      return Response.json({ ok: true, external_message_id: "re_platform_123" });
    },
  };
  const { handlers } = createNotifyHost(env, { cookie: "session=opaque-session" });
  const result = await handlers.notify({
    args: { subject: "Workflow completed", message: "Your run finished." },
    context: ctx,
  });

  assert.deepEqual(result, {
    ok: true,
    provider: "resend",
    recipient_scope: "auth_user",
    id: "re_platform_123",
  });
  assert.equal(requests.length, 1);
  assert.equal(new URL(requests[0].url).pathname, "/api/agent/notifications/email");
  assert.equal(requests[0].headers.get("cookie"), "session=opaque-session");
  const payload = await requests[0].json();
  assert.deepEqual(payload, {
    approved: true,
    subject: "Workflow completed",
    message: "Your run finished.",
    html: undefined,
  });
  assert.equal("to" in payload, false);
});

test("Resend notification tool rejects arbitrary recipients and missing session cookies", async () => {
  const { env } = makeEnv();
  env.INNERANIMALMEDIA = { fetch: async () => Response.json({ ok: true, external_message_id: "re_ignored" }) };
  const { handlers } = createNotifyHost(env);
  await assert.rejects(
    handlers.notify({ args: { to: "external@example.test", subject: "Hi", message: "Hello" }, context: ctx }),
    /recipient_is_session_scoped/,
  );
  await assert.rejects(
    handlers.notify({ args: { subject: "Hi", message: "Hello" }, context: ctx }),
    /session_cookie_required/,
  );
});
