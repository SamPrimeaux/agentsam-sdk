import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { QueueControl, SqliteQueueAdapter, buildQueueTopology } from "../../../../packages/agentsam-queue-control/src/index.js";
import {
  handleCloudflareInboundEmail,
  handleResendInboundWebhook,
  handleResendOutboundWebhook,
  drainCommunicationsQueue,
  enqueueTemplatedEmail,
  enqueueDueGmailSyncJobs,
  handleMailApi,
} from "./email-runtime.js";

function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec([
    "PRAGMA foreign_keys=ON;",
    "CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT);",
    "INSERT INTO accounts VALUES ('acct_1','active');",
    "CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,status TEXT,role TEXT,PRIMARY KEY(account_id,user_id));",
    "INSERT INTO account_memberships VALUES ('acct_1','member_2','active','admin'),('acct_1','user_1','active','owner');",
    "CREATE TABLE domains(id TEXT PRIMARY KEY,domain_name TEXT);",
    "INSERT INTO domains VALUES ('domain_cf','cloudflare.example'),('domain_rs','resend.example');",
    "CREATE TABLE email_domain_providers(id TEXT PRIMARY KEY,account_id TEXT,domain_id TEXT,provider TEXT,can_send INTEGER,can_receive INTEGER,verification_status TEXT,status TEXT);",
    "INSERT INTO email_domain_providers VALUES ('dp_cf','acct_1','domain_cf','cloudflare',1,1,'verified','active'),('dp_rs_cf','acct_1','domain_cf','resend',1,1,'verified','active'),('dp_rs','acct_1','domain_rs','resend',1,1,'verified','active');",
    "CREATE TABLE email_addresses(id TEXT PRIMARY KEY,account_id TEXT,domain_id TEXT,provider TEXT,provider_connection_ref TEXT,address TEXT,local_part TEXT,domain TEXT,display_name TEXT,status TEXT,email_domain_provider_id TEXT,route_config_json TEXT,address_type TEXT,route_kind TEXT,notes TEXT);",
    "INSERT INTO email_addresses VALUES ('addr_cf','acct_1','domain_cf','cloudflare',NULL,'support@cloudflare.example','support','cloudflare.example','Support','active','dp_cf','{}','mailbox','none',NULL),('addr_cf_split','acct_1','domain_cf','resend',NULL,'support-split@cloudflare.example','support-split','cloudflare.example','Support','active','dp_rs_cf','{}','mailbox','none',NULL),('addr_rs','acct_1','domain_rs','resend',NULL,'support@resend.example','support','resend.example','Support','active','dp_rs','{}','mailbox','none',NULL),('addr_gmail','acct_1',NULL,'google_gmail','info@gmail.com','info@gmail.com','info','gmail.com','Gmail','active',NULL,'{\"oauthOwnerUserId\":\"user_1\"}','mailbox','none',NULL);",
    "CREATE TABLE email_threads(id TEXT PRIMARY KEY,account_id TEXT,provider TEXT,connection_id TEXT,subject TEXT,participants_json TEXT,metadata_json TEXT,last_message_id TEXT,last_message_at TEXT,created_at TEXT,updated_at TEXT);",
    "CREATE TABLE email_logs(id TEXT PRIMARY KEY,to_email TEXT,from_email TEXT,subject TEXT,status TEXT,html_content TEXT,text_content TEXT,metadata TEXT,created_at TEXT,updated_at TEXT,from_address TEXT,to_address TEXT,user_id TEXT,external_message_id TEXT,provider TEXT,account_id TEXT,direction TEXT,connection_id TEXT,email_address_id TEXT,thread_id TEXT,body_storage_key TEXT,is_read INTEGER,is_starred INTEGER,is_archived INTEGER,category TEXT,has_attachments INTEGER);",
    "CREATE UNIQUE INDEX idx_email_logs_account_provider_external ON email_logs(account_id,provider,external_message_id) WHERE external_message_id IS NOT NULL AND external_message_id<>'';",
    "CREATE TABLE email_events(id TEXT PRIMARY KEY,account_id TEXT,email_id TEXT,provider TEXT,external_event_id TEXT,event_type TEXT,recipient TEXT,occurred_at TEXT,metadata_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);",
    "CREATE TABLE email_attachments(id TEXT PRIMARY KEY,account_id TEXT,email_id TEXT,provider TEXT,storage_key TEXT,filename TEXT,content_type TEXT,size INTEGER,content_id TEXT,disposition TEXT,metadata_json TEXT,created_at TEXT DEFAULT CURRENT_TIMESTAMP);",
    "CREATE TABLE agentsam_email_ingress_quarantine(id TEXT PRIMARY KEY,provider TEXT,recipient TEXT,sender TEXT,external_message_id TEXT,raw_storage_key TEXT,reason TEXT,metadata_json TEXT,created_at_unix INTEGER DEFAULT (unixepoch()));",
    "CREATE TABLE agentsam_email_sync_state(id TEXT PRIMARY KEY,account_id TEXT,email_address_id TEXT,provider TEXT,oauth_owner_user_id TEXT,sync_mode TEXT,history_id TEXT,history_page_token TEXT,full_page_token TEXT,next_sync_at_unix INTEGER,last_sync_at_unix INTEGER,last_error_code TEXT,consecutive_failures INTEGER DEFAULT 0,created_at_unix INTEGER DEFAULT (unixepoch()),updated_at_unix INTEGER DEFAULT (unixepoch()),UNIQUE(account_id,email_address_id,provider));",
    "INSERT INTO agentsam_email_sync_state(id,account_id,email_address_id,provider,oauth_owner_user_id,sync_mode,next_sync_at_unix) VALUES ('sync_1','acct_1','addr_gmail','google_gmail','user_1','full',0);",
    "CREATE TABLE agentsam_webhooks(id TEXT PRIMARY KEY,account_id TEXT,direction TEXT,status TEXT,events_json TEXT);",
    "CREATE TABLE agentsam_plugins(id TEXT PRIMARY KEY,plugin_key TEXT NOT NULL);",
    "CREATE TABLE agentsam_plugin_installations(id TEXT PRIMARY KEY,account_id TEXT,plugin_id TEXT,instance_key TEXT,enabled INTEGER,setup_status TEXT,secret_ref TEXT,config_json TEXT);",
    "CREATE TABLE agentsam_queue_job(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,physical_queue TEXT NOT NULL,logical_queue TEXT NOT NULL,kind TEXT NOT NULL,status TEXT NOT NULL,priority TEXT NOT NULL DEFAULT 'normal',available_at INTEGER NOT NULL,attempt INTEGER NOT NULL DEFAULT 0,max_attempts INTEGER NOT NULL DEFAULT 3,idempotency_key TEXT NOT NULL,source_run_id TEXT,step_id TEXT,lease_owner TEXT,lease_expires_at INTEGER,lease_generation INTEGER NOT NULL DEFAULT 0,job_json TEXT NOT NULL,created_at_unix INTEGER NOT NULL,updated_at_unix INTEGER NOT NULL,completed_at_unix INTEGER,result_json TEXT,error_json TEXT);",
    "CREATE UNIQUE INDEX idx_queue_idempotency ON agentsam_queue_job(account_id,idempotency_key);",
  ].join("\n"));

  const DB = {
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      let args = [];
      return {
        bind(...values) { args = values; return this; },
        async first() { return statement.get(...args) || null; },
        async all() { return { results: statement.all(...args) }; },
        async run() { const result = statement.run(...args); return { changes: Number(result.changes || 0), meta: { changes: Number(result.changes || 0) } }; },
      };
    },
  };
  const objects = new Map();
  const COMMUNICATIONS = {
    async put(key, value) {
      const bytes = typeof value === "string" ? new TextEncoder().encode(value)
        : value instanceof Uint8Array ? value.slice()
        : value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array(value || []);
      objects.set(key, bytes);
    },
    async get(key) {
      const bytes = objects.get(key);
      if (!bytes) return null;
      return {
        async arrayBuffer() { return bytes.slice().buffer; },
        async text() { return new TextDecoder().decode(bytes); },
        async json() { return JSON.parse(new TextDecoder().decode(bytes)); },
      };
    },
  };
  return {
    sqlite, DB, objects,
    env: { DB, COMMUNICATIONS, AGENTSAM_ENVIRONMENT: "test" },
    close() { sqlite.close(); },
  };
}

async function signedResendRequest(path, body, secret) {
  const raw = JSON.stringify(body);
  const id = "msg_" + crypto.randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const keyBytes = Uint8Array.from(atob(secret.slice(6)), value => value.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const signed = id + "." + timestamp + "." + raw;
  const signature = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(signed)))));
  return new Request("https://studio.example" + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": "v1," + signature,
    },
    body: raw,
  });
}

const rawMail = (to, id, subject, body) => [
  "From: sender@example.net",
  "To: " + to,
  "Subject: " + subject,
  "Message-ID: <" + id + "@example.net>",
  "Content-Type: text/plain; charset=utf-8",
  "",
  body,
].join("\r\n");

test("Cloudflare inbound is durably queued, then written through the canonical mail ledger", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const raw = rawMail("support-split@cloudflare.example", "cf-1", "Cloudflare inbound", "Hello from Cloudflare");
  const result = await handleCloudflareInboundEmail({
    to: "support-split@cloudflare.example",
    from: "sender@example.net",
    raw: new TextEncoder().encode(raw),
    headers: new Headers({ "message-id": "<cf-1@example.net>" }),
  }, f.env);
  assert.equal(result.ok, true);
  assert.equal(result.queued, true);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM email_logs").get().n, 0);
  const job = f.sqlite.prepare("SELECT kind,logical_queue FROM agentsam_queue_job").get();
  assert.deepEqual([job.kind, job.logical_queue], ["communications.email.ingest", "communications"]);
  const drained = await drainCommunicationsQueue(f.env);
  assert.deepEqual([drained.completed, drained.failed, drained.retried], [1, 0, 0]);
  const row = f.sqlite.prepare("SELECT provider,direction,status,subject,text_content FROM email_logs").get();
  assert.deepEqual([row.provider, row.direction, row.status, row.subject, row.text_content],
    ["cloudflare", "inbound", "received", "Cloudflare inbound", "Hello from Cloudflare\n"]);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM email_events WHERE event_type='received'").get().n, 1);
});

test("Resend inbound verifies Svix, fetches content and attachments with the account key, then shares canonical persistence", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const secret = "whsec_" + btoa("resend-test-secret");
  const request = await signedResendRequest("/api/webhooks/resend/inbound", {
    type: "email.received",
    data: { email_id: "re_in_1", to: ["support@resend.example"], from: "sender@example.net", subject: "Resend inbound" },
  }, secret);
  const response = await handleResendInboundWebhook(request, f.env, null, {
    resolveWebhookSecret: async (_env, accountId, channel) => {
      assert.equal(accountId, "acct_1");
      assert.equal(channel, "inbound");
      return { secret };
    },
  });
  assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
  const accepted = await response.clone().json();
  assert.equal(accepted.queued, true, JSON.stringify(accepted));
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_queue_job").get().n, 1);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM email_logs").get().n, 0);

  const fetchImpl = async input => {
    const url = String(input);
    if (url.includes("/emails/receiving/re_in_1/attachments?")) {
      return Response.json({ data: [{ id: "att_1", filename: "receipt.txt", content_type: "text/plain", download_url: "https://downloads.resend.example/receipt" }] });
    }
    if (url === "https://downloads.resend.example/receipt") return new Response("receipt body", { status: 200 });
    if (url.includes("/emails/receiving/re_in_1")) {
      return Response.json({
        object: "email", id: "re_in_1", message_id: "<resend-1@example.net>",
        to: ["support@resend.example"], from: "sender@example.net",
        subject: "Resend inbound", text: "Hello from Resend", html: "<p>Hello from Resend</p>",
        headers: { "message-id": "<resend-1@example.net>" },
        attachments: [{ id: "att_1", filename: "receipt.txt", content_type: "text/plain" }],
        created_at: new Date().toISOString(),
      });
    }
    throw new Error("unexpected_resend_url:" + url);
  };
  const drained = await drainCommunicationsQueue(f.env, {
    dependencies: {
      resolveResendConnection: async (_env, accountId) => {
        assert.equal(accountId, "acct_1");
        return { apiKey: "account-resend-key" };
      },
      fetchImpl,
    },
  });
  assert.deepEqual([drained.completed, drained.failed, drained.retried], [1, 0, 0]);
  const row = f.sqlite.prepare("SELECT provider,direction,status,subject,text_content,metadata FROM email_logs").get();
  assert.deepEqual([row.provider, row.direction, row.status, row.subject, row.text_content],
    ["resend", "inbound", "received", "Resend inbound", "Hello from Resend"]);
  assert.equal(JSON.parse(row.metadata).rfcMessageId, "<resend-1@example.net>");
  const attachment = f.sqlite.prepare("SELECT filename,content_type,size,storage_key FROM email_attachments").get();
  assert.deepEqual([attachment.filename, attachment.content_type, attachment.size], ["receipt.txt", "text/plain", 12]);
  assert.equal(await (await f.env.COMMUNICATIONS.get(attachment.storage_key)).text(), "receipt body");
});

test("Resend outbound delivery callbacks update canonical status and event history", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.sqlite.prepare(
    "INSERT INTO email_logs(id,to_email,from_email,subject,status,external_message_id,provider,account_id,direction,created_at,updated_at) " +
    "VALUES ('out_1','buyer@example.net','sender@resend.example','Order update','accepted','re_out_1','resend','acct_1','outbound',?,?)",
  ).run(new Date().toISOString(), new Date().toISOString());
  const secret = "whsec_" + btoa("resend-test-secret");
  const request = await signedResendRequest("/api/webhooks/resend/outbound", {
    type: "email.delivered", data: { email_id: "re_out_1", to: ["buyer@example.net"] },
  }, secret);
  const response = await handleResendOutboundWebhook(request, f.env, null, {
    resolveWebhookSecret: async (_env, accountId, channel) => {
      assert.equal(accountId, "acct_1");
      assert.equal(channel, "outbound");
      return { secret };
    },
  });
  assert.equal(response.status, 202, JSON.stringify(await response.clone().json()));
  const drained = await drainCommunicationsQueue(f.env);
  assert.equal(drained.completed, 1);
  assert.equal(f.sqlite.prepare("SELECT status FROM email_logs WHERE id='out_1'").get().status, "delivered");
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM email_events WHERE event_type='email.delivered'").get().n, 1);
});

test("new outbound mail enqueues with the configured five-attempt communications retry policy", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const response = await handleMailApi(
    new Request("https://studio.example/api/mail/messages", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        addressId: "addr_gmail",
        to: ["buyer@example.net"],
        subject: "Retry policy verification",
        text: "The queue policy should be persisted on the durable job.",
      }),
    }),
    f.env,
    "acct_1",
    "member_2",
  );
  assert.equal(response.status, 202);
  const body = await response.json();
  assert.equal(body.ok, true);
  const job = f.sqlite.prepare(
    "SELECT kind,max_attempts,job_json FROM agentsam_queue_job WHERE kind='communications.email.send' LIMIT 1",
  ).get();
  assert.equal(job.kind, "communications.email.send");
  assert.equal(job.max_attempts, 5);
  assert.equal(JSON.parse(job.job_json).retry.max_attempts, 5);
});

test("Email Operations returns account-scoped delivery, provider and queue telemetry", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const timestamp = new Date().toISOString();
  const insertMessage = f.sqlite.prepare(
    "INSERT INTO email_logs(id,to_email,from_email,subject,status,created_at,updated_at,provider,account_id,direction,email_address_id,thread_id) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
  );
  insertMessage.run("out_sent", "buyer@example.net", "support@cloudflare.example", "Accepted message", "accepted",
    timestamp, timestamp, "cloudflare", "acct_1", "outbound", "addr_cf", null);
  insertMessage.run("in_received", "support@resend.example", "sender@example.net", "Inbound message", "received",
    timestamp, timestamp, "resend", "acct_1", "inbound", "addr_rs", null);
  insertMessage.run("out_failed", "buyer@example.net", "support@resend.example", "Failed message", "failed",
    timestamp, timestamp, "resend", "acct_1", "outbound", "addr_rs", null);

  f.sqlite.prepare(
    "INSERT INTO email_events(id,account_id,email_id,provider,external_event_id,event_type,recipient,occurred_at,metadata_json) " +
    "VALUES ('evt_delivery','acct_1','out_sent','cloudflare','cf-event-1','delivered','buyer@example.net',?,'{}')",
  ).run(timestamp);

  const failedEnvelope = {
    id: "q_failed_send",
    account_id: "acct_1",
    kind: "communications.email.send",
    payload: { email_id: "out_failed", actor_id: "member_2" },
  };
  f.sqlite.prepare(
    "INSERT INTO agentsam_queue_job(id,account_id,physical_queue,logical_queue,kind,status,priority,available_at,attempt,max_attempts,idempotency_key,job_json,created_at_unix,updated_at_unix) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run("q_failed_send", "acct_1", "agentsam-test-communications", "communications",
    "communications.email.send", "failed", "normal", Math.floor(Date.now() / 1000), 5, 5,
    "communications.email.send:out_failed", JSON.stringify(failedEnvelope),
    Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));

  const response = await handleMailApi(
    new Request("https://studio.example/api/mail/operations?range=24h"),
    f.env,
    "acct_1",
    "member_2",
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.snapshot.totals, { sent: 1, received: 1, failed: 1, queued: 0, unknown: 0 });
  assert.equal(body.snapshot.providers.some(item => item.domain === "cloudflare.example" && item.canSend), true);
  assert.equal(body.snapshot.queue.failed, 1);
  assert.equal(body.snapshot.events[0].eventType, "delivered");
  assert.equal(body.snapshot.jobs.find(item => item.id === "q_failed_send").canRetry, true);

  const denied = await handleMailApi(
    new Request("https://studio.example/api/mail/operations?range=24h"),
    f.env,
    "acct_1",
    "not_a_member",
  );
  assert.equal(denied.status, 403);
});

test("Email Operations manually retries only definitive failed sends and is idempotent", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const timestamp = new Date().toISOString();
  f.sqlite.prepare(
    "INSERT INTO email_logs(id,to_email,from_email,subject,status,created_at,updated_at,provider,account_id,direction,email_address_id) " +
    "VALUES ('out_retry','buyer@example.net','support@resend.example','Retry this','failed',?,?, 'resend','acct_1','outbound','addr_rs')",
  ).run(timestamp, timestamp);
  const envelope = {
    id: "q_retry_source",
    account_id: "acct_1",
    kind: "communications.email.send",
    payload: { email_id: "out_retry", actor_id: "member_2" },
  };
  f.sqlite.prepare(
    "INSERT INTO agentsam_queue_job(id,account_id,physical_queue,logical_queue,kind,status,priority,available_at,attempt,max_attempts,idempotency_key,job_json,created_at_unix,updated_at_unix) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run("q_retry_source", "acct_1", "agentsam-test-communications", "communications",
    "communications.email.send", "failed", "normal", Math.floor(Date.now() / 1000), 5, 5,
    "communications.email.send:out_retry", JSON.stringify(envelope),
    Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));

  const request = () => new Request("https://studio.example/api/mail/operations/queue/q_retry_source/retry", {
    method: "POST",
    headers: { "content-type": "application/json", "idempotency-key": "mail-retry-001" },
    body: "{}",
  });
  const first = await handleMailApi(request(), f.env, "acct_1", "member_2");
  assert.equal(first.status, 202);
  const firstBody = await first.json();
  assert.equal(firstBody.queued, true);
  assert.equal(f.sqlite.prepare("SELECT status FROM email_logs WHERE id='out_retry'").get().status, "queued");
  const retryJob = f.sqlite.prepare(
    "SELECT kind,status,max_attempts,job_json FROM agentsam_queue_job WHERE id<>? ORDER BY created_at_unix DESC LIMIT 1",
  ).get("q_retry_source");
  assert.equal(retryJob.kind, "communications.email.send");
  assert.equal(retryJob.status, "queued");
  assert.equal(retryJob.max_attempts, 5);
  assert.equal(JSON.parse(retryJob.job_json).payload.email_id, "out_retry");
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_queue_job").get().n, 2);

  const duplicate = await handleMailApi(request(), f.env, "acct_1", "member_2");
  assert.equal(duplicate.status, 202);
  assert.equal((await duplicate.json()).duplicate, true);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_queue_job").get().n, 2);

  const alreadyQueued = await handleMailApi(
    new Request("https://studio.example/api/mail/operations/queue/q_retry_source/retry", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mail-retry-other-key" },
      body: "{}",
    }),
    f.env,
    "acct_1",
    "member_2",
  );
  assert.equal(alreadyQueued.status, 202);
  assert.equal((await alreadyQueued.json()).duplicate, true);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM agentsam_queue_job").get().n, 2);

  const unknownTimestamp = new Date().toISOString();
  f.sqlite.prepare(
    "INSERT INTO email_logs(id,to_email,from_email,subject,status,created_at,updated_at,provider,account_id,direction,email_address_id) " +
    "VALUES ('out_unknown_retry','buyer@example.net','support@resend.example','Unknown outcome','unknown',?,?, 'resend','acct_1','outbound','addr_rs')",
  ).run(unknownTimestamp, unknownTimestamp);
  const unknownEnvelope = {
    id: "q_unknown_source",
    account_id: "acct_1",
    kind: "communications.email.send",
    payload: { email_id: "out_unknown_retry", actor_id: "member_2" },
  };
  f.sqlite.prepare(
    "INSERT INTO agentsam_queue_job(id,account_id,physical_queue,logical_queue,kind,status,priority,available_at,attempt,max_attempts,idempotency_key,job_json,created_at_unix,updated_at_unix) " +
    "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
  ).run("q_unknown_source", "acct_1", "agentsam-test-communications", "communications",
    "communications.email.send", "failed", "normal", Math.floor(Date.now() / 1000), 5, 5,
    "communications.email.send:out_unknown_retry", JSON.stringify(unknownEnvelope),
    Math.floor(Date.now() / 1000), Math.floor(Date.now() / 1000));
  const blocked = await handleMailApi(
    new Request("https://studio.example/api/mail/operations/queue/q_unknown_source/retry", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": "mail-retry-002" },
      body: "{}",
    }),
    f.env,
    "acct_1",
    "member_2",
  );
  assert.equal(blocked.status, 409);
  assert.equal(f.sqlite.prepare("SELECT status FROM email_logs WHERE id='out_unknown_retry'").get().status, "unknown");
});

test("Gmail full and incremental history sync imports messages into the same canonical thread ledger", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const now = Math.floor(Date.now() / 1000);
  const raw1 = rawMail("info@gmail.com", "gmail-1", "Gmail first", "First Gmail message");
  const raw2 = rawMail("info@gmail.com", "gmail-2", "Gmail reply", "Second Gmail message");
  const encoded = raw => Buffer.from(raw, "utf8").toString("base64url");
  const fetchImpl = async input => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/profile")) return Response.json({ historyId: "h-100" });
    if (url.pathname.endsWith("/messages") && url.pathname.endsWith("/messages")) {
      if (url.searchParams.has("maxResults")) return Response.json({ messages: [{ id: "g-1" }] });
    }
    if (url.pathname.endsWith("/history")) return Response.json({
      historyId: "h-101",
      history: [{ messagesAdded: [{ message: { id: "g-2", threadId: "gt-1" } }] }],
    });
    if (url.pathname.endsWith("/messages/g-1")) return Response.json({
      id: "g-1", threadId: "gt-1", historyId: "h-100", internalDate: String(Date.now()),
      labelIds: ["INBOX", "UNREAD"], raw: encoded(raw1),
    });
    if (url.pathname.endsWith("/messages/g-2")) return Response.json({
      id: "g-2", threadId: "gt-1", historyId: "h-101", internalDate: String(Date.now()),
      labelIds: ["INBOX", "UNREAD"], raw: encoded(raw2),
    });
    throw new Error("unexpected_gmail_url:" + url.toString());
  };
  const firstScheduled = await enqueueDueGmailSyncJobs(f.env, { now: () => now });
  assert.equal(firstScheduled.queued, 1);
  const first = await drainCommunicationsQueue(f.env, {
    nowFn: () => now + 2,
    dependencies: { getGmailAccessToken: async () => "gmail-test-token", fetchImpl },
  });
  assert.equal(first.completed, 1);
  assert.equal(f.sqlite.prepare("SELECT COUNT(*) AS n FROM email_logs WHERE provider='google_gmail'").get().n, 1);
  const state1 = f.sqlite.prepare("SELECT sync_mode,history_id FROM agentsam_email_sync_state WHERE id='sync_1'").get();
  assert.deepEqual([state1.sync_mode, state1.history_id], ["history", "h-100"]);

  f.sqlite.prepare("UPDATE agentsam_email_sync_state SET next_sync_at_unix=0 WHERE id='sync_1'").run();
  const secondScheduled = await enqueueDueGmailSyncJobs(f.env, { now: () => now + 3 });
  assert.equal(secondScheduled.queued, 1);
  const second = await drainCommunicationsQueue(f.env, {
    nowFn: () => now + 5,
    dependencies: { getGmailAccessToken: async () => "gmail-test-token", fetchImpl },
  });
  assert.equal(second.completed, 1);
  const rows = f.sqlite.prepare("SELECT id,thread_id,direction,status FROM email_logs WHERE provider='google_gmail' ORDER BY external_message_id").all();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].thread_id, rows[1].thread_id);
  assert.deepEqual([rows[0].direction, rows[0].status], ["inbound", "received"]);
  assert.equal(f.sqlite.prepare("SELECT history_id FROM agentsam_email_sync_state WHERE id='sync_1'").get().history_id, "h-101");
});

test("outbound queue dispatch sends through each selected provider and persists provider receipts", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const calls = { resend: 0, gmail: 0, cloudflare: 0 };
  f.env.EMAIL = { send: async message => {
    calls.cloudflare++;
    assert.equal(message.to[0], "buyer@example.net");
    return { messageId: "cf-out-1" };
  } };
  const timestamp = new Date().toISOString();
  const rows = [
    ["out_cf", "addr_cf", "cloudflare", "support@cloudflare.example"],
    ["out_rs", "addr_rs", "resend", "support@resend.example"],
    ["out_gmail", "addr_gmail", "google_gmail", "info@gmail.com"],
  ];
  for (const [id, addressId, provider, from] of rows) {
    const threadId = "thread_" + id;
    f.sqlite.prepare("INSERT INTO email_threads(id,account_id,provider,subject,participants_json,metadata_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)")
      .run(threadId, "acct_1", provider, "Outbound " + provider, JSON.stringify([from, "buyer@example.net"]), "{}", timestamp, timestamp);
    f.sqlite.prepare(
      "INSERT INTO email_logs(id,to_email,from_email,subject,status,html_content,text_content,metadata,created_at,updated_at," +
      "from_address,to_address,external_message_id,provider,account_id,direction,email_address_id,thread_id,is_read,is_starred,is_archived,category,has_attachments) " +
      "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
    ).run(id, "buyer@example.net", from, "Outbound " + provider, "queued", "", "Hello buyer",
      JSON.stringify({ actorId: "member_2", to: ["buyer@example.net"], cc: [], bcc: [] }),
      timestamp, timestamp, from, "buyer@example.net", null, provider, "acct_1", "outbound",
      addressId, threadId, 1, 0, 0, "primary", 0);
  }
  const queue = new QueueControl({
    adapter: new SqliteQueueAdapter({ database: f.DB, leaseOwner: "test-communications" }),
    topology: buildQueueTopology({ namespace: "agentsam", environment: "test", mode: "compact" }),
  });
  for (const [id] of rows) {
    await queue.enqueue(
      { kind: "communications.email.send", account_id: "acct_1", payload: { email_id: id, actor_id: "member_2" } },
      { account_id: "acct_1", idempotency_key: "test-send:" + id },
    );
  }
  const drained = await drainCommunicationsQueue(f.env, {
    dependencies: {
      resolveResendConnection: async () => ({ apiKey: "account-resend-key" }),
      fetchImpl: async (url, init) => {
        calls.resend++;
        assert.equal(String(url), "https://api.resend.com/emails");
        assert.equal(init.headers["Idempotency-Key"], "agentsam-email/acct_1/out_rs");
        return Response.json({ id: "re_out_1" }, { status: 200 });
      },
      sendGmailMessage: async (_env, owner, message, mailbox) => {
        calls.gmail++;
        assert.equal(owner, "user_1");
        assert.equal(mailbox, "info@gmail.com");
        assert.equal(message.to[0], "buyer@example.net");
        return { messageId: "gmail_out_1", threadId: "gmail_thread_1" };
      },
    },
  });
  assert.deepEqual([drained.completed, drained.failed, drained.retried], [3, 0, 0]);
  assert.deepEqual(calls, { resend: 1, gmail: 1, cloudflare: 1 });
  const sent = f.sqlite.prepare("SELECT id,status,external_message_id FROM email_logs ORDER BY id").all();
  assert.deepEqual(sent.map(row => [row.status, row.external_message_id]), [
    ["accepted", "cf-out-1"], ["accepted", "gmail_out_1"], ["accepted", "re_out_1"],
  ]);
  const gmailThread = f.sqlite.prepare("SELECT metadata_json FROM email_threads WHERE id='thread_out_gmail'").get();
  assert.equal(JSON.parse(gmailThread.metadata_json).providerThreadId, "gmail_thread_1");
});

test("Gmail outbound ambiguous server failure is recorded as unknown and is not blindly retried", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const timestamp = new Date().toISOString();
  f.sqlite.prepare("INSERT INTO email_threads(id,account_id,provider,subject,participants_json,metadata_json,created_at,updated_at) VALUES ('thread_unknown','acct_1','google_gmail','Unknown send','[]','{}',?,?)")
    .run(timestamp, timestamp);
  f.sqlite.prepare(
    "INSERT INTO email_logs(id,to_email,from_email,subject,status,text_content,metadata,created_at,updated_at,provider,account_id,direction,email_address_id,thread_id) " +
    "VALUES ('out_unknown','buyer@example.net','info@gmail.com','Unknown send','queued','Hello',?, ?, ?, 'google_gmail','acct_1','outbound','addr_gmail','thread_unknown')",
  ).run(JSON.stringify({ actorId: "member_2", to: ["buyer@example.net"] }), timestamp, timestamp);
  const queue = new QueueControl({
    adapter: new SqliteQueueAdapter({ database: f.DB, leaseOwner: "test-communications" }),
    topology: buildQueueTopology({ namespace: "agentsam", environment: "test", mode: "compact" }),
  });
  await queue.enqueue(
    { kind: "communications.email.send", account_id: "acct_1", payload: { email_id: "out_unknown", actor_id: "member_2" } },
    { account_id: "acct_1", idempotency_key: "test-send:out_unknown" },
  );
  const drained = await drainCommunicationsQueue(f.env, {
    dependencies: {
      sendGmailMessage: async () => {
        throw Object.assign(new Error("gmail response lost"), { code: "gmail_delivery_outcome_unknown", retryable: false });
      },
    },
  });
  assert.equal(drained.failed, 1);
  assert.equal(drained.retried, 0);
  assert.equal(f.sqlite.prepare("SELECT status FROM email_logs WHERE id='out_unknown'").get().status, "unknown");
});


test("Resend webhook verification ignores global environment secrets and requires the account Vault connection", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const secret = "whsec_" + btoa("legacy-global-secret");
  f.env.RESEND_WEBHOOK_SECRET_INBOUND = secret;
  const request = await signedResendRequest("/api/webhooks/resend/inbound", {
    type: "email.received",
    data: { email_id: "re_unconfigured", to: ["support@resend.example"], from: "sender@example.net" },
  }, secret);
  const response = await handleResendInboundWebhook(request, f.env);
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, "resend_not_connected");
});

test("mailbox-scoped thread previews return the last message for that exact account-owned address", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  const ts = "2026-12-16T12:00:00Z";
  f.sqlite.prepare("INSERT INTO email_threads(id,account_id,subject,last_message_id,last_message_at,updated_at) VALUES (?,?,?,?,?,?)")
    .run("shared_thread","acct_1","Shared thread","m_other","2026-12-16T13:00:00Z",ts);
  const insert = f.sqlite.prepare("INSERT INTO email_logs(id,account_id,thread_id,email_address_id,subject,text_content,created_at,direction) VALUES (?,?,?,?,?,?,?,?)");
  insert.run("m_ours","acct_1","shared_thread","addr_cf","Our message","Our body",ts,"inbound");
  insert.run("m_other","acct_1","shared_thread","addr_rs","Other mailbox","Other body","2026-12-16T13:00:00Z","inbound");
  const request = (suffix, actor="member_2") => handleMailApi(new Request("https://studio.example/api/mail/threads"+suffix),f.env,"acct_1",actor);
  const scoped = await request("?addressId=addr_cf");
  assert.equal(scoped.status,200);
  assert.deepEqual((await scoped.json()).threads.map(row=>row.id),["m_ours"]);
  const all = await request("");
  assert.deepEqual((await all.json()).threads.map(row=>row.id),["m_other"]);
  assert.equal((await request("?addressId=missing")).status,404);
  assert.equal((await request("?addressId=addr_cf","foreign")).status,403);
});

test("mailbox folder previews pick the latest message in that folder, not the thread overall", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.sqlite.prepare("INSERT INTO email_threads(id,account_id,subject,last_message_id,last_message_at,updated_at) VALUES (?,?,?,?,?,?)")
    .run("folder_thread","acct_1","Folder thread","m_sent_new","2026-12-16T15:00:00Z","2026-12-16T12:00:00Z");
  const insert = f.sqlite.prepare("INSERT INTO email_logs(id,account_id,thread_id,email_address_id,from_email,to_email,subject,text_content,created_at,direction,is_read,is_archived) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)");
  insert.run("m_in_old","acct_1","folder_thread","addr_cf","sender@example.net","support@cloudflare.example","Question","Old inbound","2026-12-16T12:00:00Z","inbound",1,0);
  insert.run("m_in_new","acct_1","folder_thread","addr_cf","sender@example.net","support@cloudflare.example","Re: Question","New inbound","2026-12-16T14:00:00Z","inbound",0,0);
  insert.run("m_sent_new","acct_1","folder_thread","addr_cf","support@cloudflare.example","sender@example.net","Re: Question","Agent reply","2026-12-16T15:00:00Z","outbound",1,0);
  insert.run("m_other_sent","acct_1","folder_thread","addr_rs","support@resend.example","sender@example.net","Other","Other mailbox sent","2026-12-16T16:00:00Z","outbound",1,0);
  const request = suffix => handleMailApi(new Request("https://studio.example/api/mail/threads"+suffix),f.env,"acct_1","member_2");
  const inbox = await request("?addressId=addr_cf&folder=inbox");
  assert.equal(inbox.status,200);
  const inboxThreads = (await inbox.json()).threads;
  assert.deepEqual(inboxThreads.map(row=>row.id),["m_in_new"]);
  assert.equal(inboxThreads[0].unread,true);
  assert.equal(inboxThreads[0].createdAt,"2026-12-16T14:00:00Z");
  const sent = await request("?addressId=addr_cf&folder=sent");
  assert.deepEqual((await sent.json()).threads.map(row=>row.id),["m_sent_new"]);
  assert.equal((await request("?addressId=addr_cf&folder=trash")).status,400);
  // Archiving the newest inbound removes it from the inbox pick.
  f.sqlite.prepare("UPDATE email_logs SET is_archived=1 WHERE id='m_in_new'").run();
  const inboxAfterArchive = await request("?addressId=addr_cf&folder=inbox");
  assert.deepEqual((await inboxAfterArchive.json()).threads.map(row=>row.id),["m_in_old"]);
});

test("email templates render at compose time, via the API and via the queued hook, and fail closed", async (t) => {
  const f = fixture();
  t.after(() => f.close());
  f.sqlite.exec("CREATE TABLE email_templates(id TEXT PRIMARY KEY,subject TEXT,html_content TEXT,text_content TEXT,variables TEXT,is_active INTEGER DEFAULT 1);" +
    "INSERT INTO email_templates VALUES ('tpl_hello','Hello {{name}}','<p>Hi {{name}}</p>','Hi {{name}}','[\"name\"]',1);");
  const post = body => handleMailApi(new Request("https://studio.example/api/mail/messages", {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), f.env, "acct_1", "member_2");
  const bad = await post({ addressId: "addr_gmail", to: ["buyer@example.net"], templateId: "tpl_hello", data: {} });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).error, "email_template_variable_missing");
  assert.equal((await post({ addressId: "addr_gmail", to: ["buyer@example.net"], templateId: "nope" })).status, 404);
  const ok = await post({ addressId: "addr_gmail", to: ["buyer@example.net"], templateId: "tpl_hello", data: { name: "<Sam>" } });
  assert.equal(ok.status, 202);
  let row = f.sqlite.prepare("SELECT subject,html_content,text_content FROM email_logs ORDER BY rowid DESC LIMIT 1").get();
  assert.deepEqual([row.subject, row.html_content, row.text_content], ["Hello <Sam>", "<p>Hi &lt;Sam&gt;</p>", "Hi <Sam>"]);
  await enqueueTemplatedEmail(f.env, "acct_1", { actorId: "member_2", addressId: "addr_gmail", to: ["hook@example.net"], templateId: "tpl_hello", data: { name: "Hook" } });
  await drainCommunicationsQueue(f.env);
  assert.equal(f.sqlite.prepare("SELECT status FROM agentsam_queue_job WHERE kind='communications.email.template'").get().status, "completed");
  row = f.sqlite.prepare("SELECT subject,to_email FROM email_logs WHERE to_email='hook@example.net'").get();
  assert.deepEqual([row.subject, row.to_email], ["Hello Hook", "hook@example.net"]);
});
