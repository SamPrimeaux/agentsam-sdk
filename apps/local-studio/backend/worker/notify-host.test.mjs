import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { webcrypto as crypto } from "node:crypto";
import { createNotifyHost, handleNotifyRoutes as handleNotifyRoutesImpl } from "./notify-host.js";
const handleNotifyRoutes = (request, env, accountId = "acct-1", userId = "user-1") =>
  handleNotifyRoutesImpl(request, env, { accountId, userId });
import { generateVapidKeys } from "@inneranimalmedia/agentsam-communications";

function makeEnv({ channels = {}, phone = "+1 (337) 555-0100", vapid, resend = false } = {}) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../../../../migrations/runtime/0010_agentsam_notifications.sql", import.meta.url), "utf8"));
  sqlite.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, meta_json TEXT, email TEXT, notification_email TEXT, status TEXT DEFAULT 'active');
    CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT NOT NULL);
    CREATE TABLE agentsam_plugin_installations (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, plugin_id TEXT NOT NULL, instance_key TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0, setup_status TEXT NOT NULL DEFAULT 'unconfigured',
      secret_ref TEXT, config_json TEXT NOT NULL DEFAULT '{}', health_status TEXT DEFAULT 'unknown',
      last_error_code TEXT, last_error_message TEXT, updated_at INTEGER DEFAULT (unixepoch()),
      UNIQUE(account_id, plugin_id, instance_key)
    );
    CREATE TABLE agentsam_hook (id TEXT PRIMARY KEY, account_id TEXT, scope_type TEXT DEFAULT 'account', scope_ref TEXT,
      source_kind TEXT DEFAULT 'stored', user_id TEXT NOT NULL, provider TEXT, external_id TEXT, trigger TEXT NOT NULL,
      command TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', metadata TEXT, metadata_json TEXT DEFAULT '{}',
      is_active INTEGER DEFAULT 1, hook_key TEXT, handler_type TEXT, handler_config TEXT, handler_config_json TEXT DEFAULT '{}',
      event_type TEXT, match_json TEXT DEFAULT '{}', failure_mode TEXT DEFAULT 'open', timeout_ms INTEGER DEFAULT 15000,
      priority INTEGER DEFAULT 100, workflow_id TEXT, description TEXT, revision INTEGER DEFAULT 1,
      created_at TEXT, updated_at TEXT, created_at_unix INTEGER, updated_at_unix INTEGER);
    CREATE TABLE agentsam_approval_queue (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, tool_key TEXT, handler_key TEXT,
      action_summary TEXT NOT NULL, response_json TEXT NOT NULL DEFAULT '{}', approval_type TEXT NOT NULL DEFAULT 'tool',
      risk_level TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'pending', approved_by TEXT, decided_at INTEGER,
      expires_at INTEGER, notified_at INTEGER, halted_at INTEGER, metadata_json TEXT DEFAULT '{}', execution_step_id TEXT, agent_run_id TEXT);
    CREATE TABLE agentsam_execution_steps (id TEXT PRIMARY KEY, account_id TEXT, status TEXT, error_json TEXT, completed_at INTEGER);
  `);
  sqlite.prepare("INSERT INTO accounts (id, meta_json, email, notification_email, status) VALUES ('acct-1', ?, 'owner@example.test', 'alerts@example.test', 'active')")
    .run(JSON.stringify({ notifications: { phone, channels } }));
  sqlite.prepare("INSERT INTO agentsam_plugins (id, plugin_key) VALUES ('plugin-resend', 'resend')").run();
  if (resend) {
    sqlite.prepare(`INSERT INTO agentsam_plugin_installations
      (id, account_id, plugin_id, instance_key, enabled, setup_status, secret_ref, config_json)
      VALUES ('install-resend', 'acct-1', 'plugin-resend', 'default', 1, 'connected', 'usec-resend', ?)`)
      .run(JSON.stringify({ email_sender: { from_email: 'notifications@example.test' } }));
  }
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

  sqlite.prepare("INSERT INTO agentsam_execution_steps(id,account_id,status) VALUES ('step-1','acct-1','approval_pending')").run();
  sqlite.prepare("UPDATE agentsam_approval_queue SET execution_step_id='step-1' WHERE id=?").run(ask.approval_id);
  const real = await (await handleNotifyRoutes(json("/api/notify/imessage/inbound", "POST", { messages: [{ row_id: 2, handle: "+13375550100", text: `approve ${ask.token}` }] }), env, "acct-1")).json();
  assert.equal(real.results[0].outcome, "approved");
  const row = sqlite.prepare("SELECT status, approved_by FROM agentsam_approval_queue WHERE id=?").get(ask.approval_id);
  assert.deepEqual({ ...row }, { status: "approved", approved_by: "imessage" });
  assert.equal(sqlite.prepare("SELECT status FROM agentsam_execution_steps WHERE id='step-1'").get().status,"pending");
  assert.equal(JSON.parse(sqlite.prepare("SELECT response_json FROM agentsam_approval_queue WHERE id=?").get(ask.approval_id).response_json).via,"imessage");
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
  assert.equal(sqlite.prepare("SELECT count(*) c FROM agentsam_hook WHERE account_id='acct-1' AND handler_type='web_push'").get().c, 1);
  const stored = sqlite.prepare("SELECT account_id,user_id,scope_type,scope_ref,source_kind,handler_config_json FROM agentsam_hook WHERE handler_type='web_push'").get();
  assert.deepEqual({ ...stored }, { account_id: 'acct-1', user_id: 'user-1', scope_type: 'account', scope_ref: 'acct-1', source_kind: 'stored', handler_config_json: JSON.stringify(subscription) });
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


test("Resend notification tool sends through the account-selected Vault credential", async () => {
  const { env } = makeEnv({ resend: true });
  const requests = [];
  const { handlers } = createNotifyHost(env, {
    resolveCredential: async (_env, accountId, query) => {
      assert.equal(accountId, "acct-1");
      assert.equal(query.provider, "resend");
      assert.equal(query.credentialId, "usec-resend");
      return { value: "re_test_account_key" };
    },
    fetchImpl: async (url, init) => {
      requests.push({ url: String(url), init });
      return Response.json({ id: "re_account_123" });
    },
  });
  const result = await handlers.notify({
    args: { subject: "Workflow completed", message: "Your run finished." },
    context: ctx,
  });

  assert.deepEqual(result, {
    ok: true,
    provider: "resend",
    recipient_scope: "account_notification",
    id: "re_account_123",
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.resend.com/emails");
  assert.equal(requests[0].init.headers.authorization, "Bearer re_test_account_key");
  assert.deepEqual(JSON.parse(requests[0].init.body), {
    from: "notifications@example.test",
    to: ["alerts@example.test"],
    subject: "Workflow completed",
    text: "Your run finished.",
  });
  assert.equal(env.INNERANIMALMEDIA, undefined);
});

test("Resend notification requires an account connection and rejects arbitrary recipients", async () => {
  const { env } = makeEnv();
  const { handlers } = createNotifyHost(env);
  await assert.rejects(
    handlers.notify({ args: { to: "external@example.test", subject: "Hi", message: "Hello" }, context: ctx }),
    /recipient_is_session_scoped/,
  );
  await assert.rejects(
    handlers.notify({ args: { subject: "Hi", message: "Hello" }, context: ctx }),
    /resend_not_connected/,
  );
});

test("notify routes require both the verified account and actor identity", async () => {
  const { env } = makeEnv();
  const response = await handleNotifyRoutesImpl(json("/api/push/devices", "GET"), env, {});
  assert.equal(response.status, 401);
});

test("notify status reports live channel truth and connect paths", async () => {
  const { env } = makeEnv({ channels: { email: true, push: true, imessage: true, in_app: true } });
  const res = await handleNotifyRoutes(json("/api/notify/status", "GET"), env);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.channels.email, true);
  assert.equal(body.push.devices, 0);
  assert.equal(body.email.connected, false);
  assert.equal(body.email.connect_path, "/admin/settings/customize?view=plugins");
  assert.equal(body.imessage.has_phone, true);
});

test("email test without a connected provider returns the connect path, not a dead end", async () => {
  const { env, sqlite } = makeEnv({ channels: { email: true } });
  const res = await handleNotifyRoutes(json("/api/notify/test", "POST", { channel: "email" }), env);
  const body = await res.json();
  assert.equal(res.status, 409);
  assert.equal(body.error, "resend_not_connected");
  assert.equal(body.connect_path, "/admin/settings/customize?view=plugins");
  const row = sqlite.prepare("SELECT channel, status, last_error FROM notification_outbox").get();
  assert.equal(row.channel, "email");
  assert.equal(row.last_error, "resend_not_connected");
});

test("imessage test queues for the Mac pump even before the channel toggle is on", async () => {
  const { env, sqlite } = makeEnv({ channels: { imessage: false } });
  const res = await handleNotifyRoutes(json("/api/notify/test", "POST", { channel: "imessage" }), env);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.queued_for_mac, true);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM notification_outbox WHERE channel='imessage' AND status='pending'").get().n, 1);
});

test("account email goes through the Cloudflare binding when the account has a verified sender", async () => {
  const { env, sqlite } = makeEnv({ channels: { email: true } });
  const sent = [];
  sqlite.exec(`
    CREATE TABLE email_domain_providers (id TEXT, account_id TEXT, domain_id TEXT, provider TEXT, can_send INTEGER, verification_status TEXT, status TEXT);
    CREATE TABLE email_addresses (account_id TEXT, domain_id TEXT, email_domain_provider_id TEXT, provider TEXT, address TEXT, address_type TEXT, status TEXT);
    INSERT INTO email_domain_providers VALUES ('other','acct-2','d2','cloudflare',1,'verified','active'), ('own','acct-1','d1','cloudflare',1,'verified','active'), ('pending','acct-1','d3','cloudflare',1,'pending','active');
    INSERT INTO email_addresses VALUES ('acct-1','d2','other','cloudflare','a-cross-account@example.test','sender','active'), ('acct-1','d1','own','cloudflare','a-route@example.test','route','active'), ('acct-1','d3','pending','cloudflare','a-unverified@example.test','sender','active'), ('acct-1','d1','own','cloudflare','alerts@example.test','sender','active');
    UPDATE accounts SET notification_email='owner@example.test';
  `);
  env.EMAIL = { send: async (message) => { sent.push(message); return { messageId: "cf_1" }; } };
  const out = await createNotifyHost(env).handlers.notify({ args: { subject: "Hi", message: "Hello" }, context: ctx });
  assert.equal(out.provider, "cloudflare-email");
  assert.deepEqual(sent, [{ from: "alerts@example.test", to: "owner@example.test", subject: "Hi", text: "Hello" }]);
  const status = await (await handleNotifyRoutes(json("/api/notify/status", "GET"), env)).json();
  assert.deepEqual([status.email.connected, status.email.provider, status.email.has_address], [true, "cloudflare-email", true]);
});

const COMPANIES = `CREATE TABLE company (name TEXT, support_email TEXT, meta_json TEXT, created_at INTEGER);
  INSERT INTO company VALUES ('Parent', 'hey@parent.test', '{}', 1), ('Studio', 'hey@studio.test', '{"portal":"local-studio","hosts":["studio.test"]}', 2);`;

test("an account without Resend still gets its notification email, from the platform", async () => {
  const { env, sqlite } = makeEnv();
  sqlite.exec(COMPANIES);
  sqlite.prepare("UPDATE accounts SET meta_json='{}'").run(); // never opened notification settings
  env.RESEND_API_KEY = "re_platform";
  const sent = [];
  const host = createNotifyHost(env, { fetchImpl: async (url, init) => { sent.push([init.headers.authorization, JSON.parse(init.body)]); return Response.json({ id: "m1" }); } });
  const out = await host.events.emit({ accountId: "acct-1", userId: "user-1", type: "agent_done", body: "Your run finished.", dedupKey: "r1" });
  assert.deepEqual(out.delivered, ["in_app", "email"]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][0], "Bearer re_platform");
  // The unverified alert address is never mailed with the platform key.
  assert.deepEqual([sent[0][1].from, sent[0][1].to], ["Studio <hey@studio.test>", ["owner@example.test"]]);
  assert.equal(sqlite.prepare("SELECT status FROM notification_outbox WHERE channel='email'").get().status, "sent");
  const status = await (await handleNotifyRoutes(json("/api/notify/status", "GET"), env)).json();
  assert.deepEqual([status.email.connected, status.email.provider], [true, "platform"]);
});

test("a refused personal key falls back to the platform, an unclear outcome is never sent twice", async () => {
  for (const [code, expected] of [[401, ["Bearer re_user", "Bearer re_platform"]], [500, ["Bearer re_user"]]]) {
    const { env, sqlite } = makeEnv({ resend: true });
    sqlite.exec(COMPANIES);
    env.RESEND_API_KEY = "re_platform";
    const used = [];
    const host = createNotifyHost(env, {
      resolveCredential: async () => ({ value: "re_user" }),
      fetchImpl: async (url, init) => { used.push(init.headers.authorization); return used.length === 1 ? new Response("{}", { status: code }) : Response.json({ id: "m2" }); },
    });
    await host.email.send({ context: ctx, subject: "Hi", text: "Hello" }).catch(() => {});
    assert.deepEqual(used, expected);
  }
});
