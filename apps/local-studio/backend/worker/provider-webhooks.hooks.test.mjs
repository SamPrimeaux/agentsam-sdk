import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { consumeProviderWebhookEvent } from "./provider-webhook-consumers.js";

// Production table definitions (inneranimalmedia-business D1), foreign keys off
// because the referenced tables are outside this test's scope.
const DDL = `
CREATE TABLE "agentsam_hook" (
  id TEXT PRIMARY KEY, tenant_id TEXT, workspace_id TEXT, user_id TEXT NOT NULL, provider TEXT NOT NULL DEFAULT 'system', external_id TEXT,
  trigger TEXT NOT NULL CHECK(trigger IN ('start','stop','pre_deploy','post_deploy','pre_commit','error','imessage_reply','email_reply','Notification','PermissionRequest')),
  command TEXT NOT NULL DEFAULT '', target_id TEXT NOT NULL DEFAULT '', metadata TEXT DEFAULT '{}', is_active INTEGER NOT NULL DEFAULT 1, run_count INTEGER DEFAULT 0,
  last_run_at TEXT, subagent_slug TEXT, person_uuid TEXT, created_at TEXT NOT NULL DEFAULT (datetime('now')), event_type TEXT, hook_key TEXT,
  handler_type TEXT DEFAULT 'log_only', handler_config TEXT DEFAULT '{}', priority INTEGER DEFAULT 100, updated_at TEXT, workflow_id TEXT,
  account_id TEXT, scope_type TEXT NOT NULL DEFAULT 'account' CHECK (scope_type IN ('global','account')), scope_ref TEXT,
  source_kind TEXT NOT NULL DEFAULT 'stored', handler_config_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(handler_config_json)),
  match_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(match_json)), failure_mode TEXT NOT NULL DEFAULT 'open' CHECK (failure_mode IN ('open','closed','error')),
  timeout_ms INTEGER NOT NULL DEFAULT 15000, description TEXT, metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)),
  revision INTEGER NOT NULL DEFAULT 1, created_at_unix INTEGER, updated_at_unix INTEGER);
CREATE TABLE agentsam_hook_execution (
  id TEXT PRIMARY KEY DEFAULT ('hexec_' || lower(hex(randomblob(6)))), tenant_id TEXT, workspace_id TEXT, hook_id TEXT NOT NULL, user_id TEXT NOT NULL,
  agent_id TEXT, session_id TEXT, plan_id TEXT, todo_id TEXT, command_run_id TEXT, workflow_run_id TEXT, execution_step_id TEXT, capability_key TEXT,
  workflow_key TEXT, tool_key TEXT, handler_key TEXT, route_key TEXT, source TEXT, event_type TEXT, action TEXT, actor TEXT, target_type TEXT, target_id TEXT,
  payload_json TEXT DEFAULT '{}', metadata_json TEXT DEFAULT '{}', status TEXT NOT NULL DEFAULT 'success' CHECK(status IN ('success','fail','timeout','skipped')),
  duration_ms INTEGER, output TEXT, error TEXT, person_uuid TEXT, ran_at TEXT NOT NULL DEFAULT (datetime('now')), created_at INTEGER DEFAULT (unixepoch()),
  created_at_unix INTEGER, agent_run_id TEXT DEFAULT NULL, conversation_id TEXT DEFAULT NULL, resolved INTEGER NOT NULL DEFAULT 0, resolved_at INTEGER, account_id TEXT,
  receipt_status TEXT CHECK (receipt_status IN ('queued','running','completed','failed','cancelled')), receipt_json TEXT NOT NULL DEFAULT '{}', invocation_id TEXT,
  input_keys_json TEXT NOT NULL DEFAULT '[]', output_keys_json TEXT NOT NULL DEFAULT '[]', error_code TEXT, error_message TEXT, correlation_json TEXT NOT NULL DEFAULT '{}',
  ran_at_unix INTEGER, source_kind TEXT NOT NULL DEFAULT 'stored' CHECK (source_kind IN ('stored','config','code','system')),
  decision TEXT CHECK (decision IS NULL OR decision IN ('allow','deny','ask')), reason TEXT);
CREATE TABLE agentsam_hook_invocation_claims (
  account_id TEXT NOT NULL, hook_id TEXT NOT NULL, invocation_id TEXT NOT NULL, execution_id TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL CHECK (status IN ('running','completed','failed','cancelled')), started_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
  completed_at_unix INTEGER, metadata_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(metadata_json)), PRIMARY KEY (account_id, hook_id, invocation_id));
`;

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

function fixture(hooks) {
  const db = new DatabaseSync(":memory:", { enableForeignKeyConstraints: false });
  db.exec(DDL);
  for (const h of hooks) {
    db.prepare("INSERT INTO agentsam_hook (id, user_id, trigger, event_type, hook_key, handler_type, account_id, scope_type, scope_ref) VALUES (?, 'user_t', 'post_deploy', ?, ?, 'log_only', 'acct_t', 'account', 'acct_t')")
      .run(h.id, h.eventType, h.key);
  }
  return { db, env: { DB: d1(db) } };
}

const args = (over = {}) => ({
  accountId: "acct_t", webhookId: "awh_t", provider: "github", eventType: "workflow_run", deliveryId: "d-1", ledgerId: "whe_1",
  payload: { action: "completed", repository: { full_name: "o/r" }, workflow_run: { name: "ci", conclusion: "failure" } }, ...over,
});

test("a webhook delivery fires the matching account hook and records an execution receipt", async () => {
  const { db, env } = fixture([
    { id: "hook_ci", eventType: "github.workflow_run.completed", key: "ci-watch" },
    { id: "hook_other", eventType: "github.push", key: "push-watch" },
  ]);
  const out = await consumeProviderWebhookEvent(env, args());
  assert.equal(out.status, "processed");
  assert.equal(out.metadata.dispatch.dispatched, 1);
  assert.equal(out.metadata.dispatch.errors, 0);
  const runs = db.prepare("SELECT hook_id, status, account_id FROM agentsam_hook_execution").all();
  assert.deepEqual(runs.map(r => [r.hook_id, r.status, r.account_id]), [["hook_ci", "success", "acct_t"]]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agentsam_hook_invocation_claims").get().n, 1);
});

test("a redelivery of the same provider event does not re-run hooks", async () => {
  const { db, env } = fixture([{ id: "hook_ci", eventType: "github.workflow_run.completed", key: "ci-watch" }]);
  await consumeProviderWebhookEvent(env, args());
  const again = await consumeProviderWebhookEvent(env, args({ ledgerId: "whe_2" }));
  assert.equal(again.metadata.dispatch.dispatched, 0);
  assert.equal(again.metadata.dispatch.duplicates, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agentsam_hook_execution").get().n, 1);
});

test("a wildcard hook sees openai events and hooks never cross accounts", async () => {
  const { db, env } = fixture([{ id: "hook_all", eventType: "*", key: "everything" }]);
  const hit = await consumeProviderWebhookEvent(env, args({ provider: "openai", eventType: "response.completed", deliveryId: "m-1", payload: { type: "response.completed", data: { id: "resp_1" } } }));
  assert.equal(hit.metadata.dispatch.dispatched, 1);
  const other = await consumeProviderWebhookEvent(env, args({ accountId: "acct_other", deliveryId: "d-9" }));
  assert.equal(other.metadata.dispatch.dispatched, 0);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agentsam_hook_execution").get().n, 1);
});


test("distinct transport deliveries for one exact workflow attempt wake the hook only once", async () => {
  const { db, env } = fixture([{ id: "hook_ci", eventType: "github.workflow_run.completed", key: "ci-watch" }]);
  const payload = { action: "completed", repository: { id: 1, full_name: "o/r" },
    workflow_run: { id: 23, workflow_id: 45, run_attempt: 1, status: "completed", conclusion: "failure", head_sha: "a".repeat(40) } };
  const first = await consumeProviderWebhookEvent(env, args({ payload }));
  assert.equal(first.metadata.dispatch.dispatched, 1);
  assert.equal(first.metadata.analytics.completionIdentityVerified, true);
  const same = await consumeProviderWebhookEvent(env, args({ payload, deliveryId: "d-2", ledgerId: "whe_2" }));
  assert.equal(same.metadata.dispatch.duplicates, 1);
  const retry = await consumeProviderWebhookEvent(env, args({ payload: { ...payload, workflow_run: { ...payload.workflow_run, run_attempt: 2 } }, deliveryId: "d-3", ledgerId: "whe_3" }));
  assert.equal(retry.metadata.dispatch.dispatched, 1);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM agentsam_hook_execution").get().n, 2);
});
