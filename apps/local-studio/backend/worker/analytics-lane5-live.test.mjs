import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { handleAnalyticsQueryRequest } from "./analytics-query-service.js";

function d1(sqlite) {
  return {
    prepare(sql) {
      return {
        all() { return { results: sqlite.prepare(sql).all() }; },
        bind(...values) {
          return {
            async first() { return sqlite.prepare(sql).get(...values) || null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
            async run() { return sqlite.prepare(sql).run(...values); },
          };
        },
      };
    },
  };
}

// Seeds the canonical ledgers: the usage-events table is the provider-activity
// ledger the Usage dashboard must reflect, and the tool-call log is the
// receipt ledger the Tools dashboard and finance usage-cost metric must match.
function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`
    CREATE TABLE agentsam_usage_events (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, provider TEXT NOT NULL, model_key TEXT NOT NULL,
      input_tokens INTEGER NOT NULL DEFAULT 0, cached_input_tokens INTEGER NOT NULL DEFAULT 0,
      cache_write_tokens INTEGER NOT NULL DEFAULT 0,
      output_tokens INTEGER NOT NULL DEFAULT 0, reasoning_tokens INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0, created_at_unix INTEGER NOT NULL,
      input_neurons REAL NOT NULL DEFAULT 0, cached_input_neurons REAL NOT NULL DEFAULT 0,
      output_neurons REAL NOT NULL DEFAULT 0, cache_savings_neurons REAL NOT NULL DEFAULT 0,
      total_neurons REAL NOT NULL DEFAULT 0, conversion_tokens INTEGER NOT NULL DEFAULT 0,
      neuron_estimate_status TEXT NOT NULL DEFAULT 'unreported', neuron_pricing_source TEXT,
      neuron_pricing_as_of TEXT, session_affinity_hash TEXT,
      requires_paid_billing_method INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE agentsam_tool_call_log (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, tool_key TEXT NOT NULL,
      status TEXT NOT NULL, error_code TEXT NOT NULL DEFAULT '', failure_origin TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
      cost_basis TEXT NOT NULL DEFAULT 'unknown', created_at_unix INTEGER NOT NULL
    );
    CREATE TABLE agentsam_analytics (
      id TEXT PRIMARY KEY, schema_name TEXT, account_id TEXT,
      event_kind TEXT, domain TEXT, operation TEXT, outcome TEXT,
      source_client TEXT, repository_id TEXT, git_sha TEXT,
      created_at_unix INTEGER NOT NULL, dimensions_json TEXT, metrics_json TEXT
    );
    CREATE TABLE orders (id TEXT PRIMARY KEY, account_id TEXT, status TEXT, total_cents INTEGER, created_at TEXT);
    CREATE TABLE finance_transactions (id TEXT PRIMARY KEY, account_id TEXT, date TEXT, amount_cents INTEGER, direction TEXT, is_business INTEGER DEFAULT 0);
  `);
  const now = Math.floor(Date.now() / 1000);
  const iso = new Date(now * 1000 - 60_000).toISOString();
  const usage = sqlite.prepare(`INSERT INTO agentsam_usage_events
    (id,account_id,provider,model_key,input_tokens,cached_input_tokens,cache_write_tokens,output_tokens,reasoning_tokens,cost_usd,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  usage.run("usage-a", "account_A", "openai", "gpt-test", 100, 20, 0, 40, 10, 0.005, now - 6);
  usage.run("usage-b", "account_B", "other", "private-model", 9000, 0, 0, 9000, 0, 9000, now - 5);
  const tools = sqlite.prepare(`INSERT INTO agentsam_tool_call_log
    (id,account_id,tool_key,status,error_code,failure_origin,duration_ms,cost_usd,cost_basis,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  tools.run("tool-a", "account_A", "catalog.search", "success", "", null, 120, 0.25, "api_metered", now - 8);
  tools.run("tool-a2", "account_A", "shell.run", "success", "", null, 400, 0, "unknown", now - 7);
  tools.run("tool-b", "account_B", "catalog.search", "error", "should_not_leak", "tool", 900, 9000, "api_metered", now - 6);
  const scans = sqlite.prepare(`INSERT INTO agentsam_analytics
    (id,schema_name,account_id,event_kind,domain,operation,outcome,source_client,repository_id,created_at_unix,dimensions_json,metrics_json)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`);
  scans.run("sec-a", "agentsam.scan.v1", "account_A", "assessment", "security", "security.scan", "clean", "user_imported", "owner/repo", now - 100, "{}", '{"finding_count":0}');
  scans.run("sec-b", "agentsam.scan.v1", "account_A", "assessment", "security", "security.scan", "action-required", "user_imported", "owner/other", now - 50, "{}", '{"finding_count":3}');
  scans.run("sec-c", "agentsam.scan.v1", "account_B", "assessment", "security", "security.scan", "clean", "user_imported", "owner/foreign", now - 20, "{}", '{"finding_count":0}');
  sqlite.prepare("INSERT INTO orders (id,account_id,status,total_cents,created_at) VALUES (?,?,?,?,?)").run("order-a", "account_A", "paid", 10000, iso);
  sqlite.prepare("INSERT INTO orders (id,account_id,status,total_cents,created_at) VALUES (?,?,?,?,?)").run("order-b", "account_B", "paid", 900000, iso);
  sqlite.prepare("INSERT INTO finance_transactions (id,account_id,date,amount_cents,direction,is_business) VALUES (?,?,?,?,?,?)").run("finance-a", "account_A", iso, 5000, "credit", 1);
  return { sqlite, env: { DB: d1(sqlite) } };
}

const get = (env, accountId, path) =>
  handleAnalyticsQueryRequest(new Request(`https://localhost${path}`), env, accountId);

test("lane5: tool-usage dashboard filters server-side and stays account-scoped", async () => {
  const { sqlite, env } = fixture();
  try {
    const all = await get(env, "account_A", "/api/analytics/tool-usage?range=30d");
    assert.equal(all.status, 200);
    assert.equal(all.body.totals.calls, 2);
    assert.ok(Math.abs(all.body.totals.recorded_cost_usd - 0.25) < 1e-9);

    const filtered = await get(env, "account_A", "/api/analytics/tool-usage?range=30d&tool=shell.run");
    assert.equal(filtered.status, 200);
    assert.equal(filtered.body.filter.tool_key, "shell.run");
    assert.equal(filtered.body.totals.calls, 1);
    assert.equal(filtered.body.by_tool.length, 1);
    assert.equal(filtered.body.by_tool[0].tool_key, "shell.run");

    // The other account's identically-keyed rows never answer this account.
    const other = await get(env, "account_B", "/api/analytics/tool-usage?range=30d&tool=catalog.search");
    assert.equal(other.body.totals.calls, 1);
    assert.ok(!JSON.stringify(other.body).includes("tool-a"));

    const bad = await get(env, "account_A", "/api/analytics/tool-usage?tool=%27%20OR%201=1");
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, "analytics_invalid_filter");

    const anonymous = await get(env, null, "/api/analytics/tool-usage");
    assert.equal(anonymous.status, 401);
  } finally {
    sqlite.close();
  }
});

test("lane5: security dashboard filters server-side by scan status", async () => {
  const { sqlite, env } = fixture();
  try {
    const all = await get(env, "account_A", "/api/analytics/security?range=All");
    assert.equal(all.status, 200);
    assert.equal(all.body.scans.length, 2);

    const clean = await get(env, "account_A", "/api/analytics/security?range=All&status=clean");
    assert.equal(clean.status, 200);
    assert.equal(clean.body.status, "clean");
    assert.equal(clean.body.scans.length, 1);
    assert.equal(clean.body.scans[0].repository, "owner/repo");

    const action = await get(env, "account_A", "/api/analytics/security?range=All&status=action-required");
    assert.equal(action.body.scans.length, 1);
    assert.equal(action.body.scans[0].repository, "owner/other");

    const invalid = await get(env, "account_A", "/api/analytics/security?status=breached");
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, "invalid_security_status");

    const foreign = await get(env, "account_B", "/api/analytics/security?range=All");
    assert.equal(foreign.body.scans.length, 1);
    assert.equal(foreign.body.scans[0].repository, "owner/foreign");
  } finally {
    sqlite.close();
  }
});

test("lane5: usage ledger matches recorded provider activity, finance matches owned rows", async () => {
  const { sqlite, env } = fixture();
  try {
    const usage = await get(env, "account_A", "/api/analytics/usage?range=30d");
    assert.equal(usage.status, 200);
    // Exactly the seeded provider-activity ledger for this account.
    assert.equal(usage.body.totals.input_tokens, 100);
    assert.equal(usage.body.totals.cached_input_tokens, 20);
    assert.equal(usage.body.totals.output_tokens, 40);
    assert.equal(usage.body.totals.reasoning_tokens, 10);
    assert.ok(Math.abs(usage.body.totals.total_cost_usd - 0.005) < 1e-9);
    assert.equal(usage.body.by_provider_model.length, 1);
    assert.equal(usage.body.by_provider_model[0].model_key, "gpt-test");
    assert.ok(!JSON.stringify(usage.body).includes("private-model"));

    // Tool-usage recorded cost counts only priced (metered) receipts.
    const tools = await get(env, "account_A", "/api/analytics/tool-usage?range=30d");
    assert.equal(tools.body.coverage.measured_calls, 1);
    assert.ok(Math.abs(tools.body.totals.recorded_cost_usd - 0.25) < 1e-9);

    // Finance answers from the same account-owned D1 rows.
    const finance = await get(env, "account_A", "/api/analytics/financial?range=30d");
    assert.equal(finance.status, 200);
    assert.equal(finance.body.metrics.find((row) => row.id === "revenue").value, 100);
    assert.equal(finance.body.metrics.find((row) => row.id === "income").value, 50);
    assert.equal(finance.body.metrics.find((row) => row.id === "tracked_usage_cost").value, 0.255); // model spend 0.005 + tool spend 0.25
  } finally {
    sqlite.close();
  }
});
