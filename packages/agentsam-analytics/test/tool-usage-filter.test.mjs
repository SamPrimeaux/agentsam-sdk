import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import {
  handleAnalyticsQueryRequest,
  normalizeToolFilter,
  queryAgentSamToolUsage,
} from "../dist/server/index.js";
import {
  assertAnalyticsShape,
  fetchAgentSamAnalytics,
  fetchAgentSamFinancial,
  fetchAgentSamSecurity,
} from "../dist/client/index.js";
import { financeSpec, securitySpec, toolsSpec } from "../dist/frontend/specs.js";

function d1(sqlite, statements = []) {
  return {
    prepare(sql) {
      statements.push(sql);
      return {
        all() { return { results: sqlite.prepare(sql).all() }; },
        bind(...values) {
          return {
            async first() { return sqlite.prepare(sql).get(...values) || null; },
            async all() { return { results: sqlite.prepare(sql).all(...values) }; },
          };
        },
      };
    },
  };
}

function seed() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE agentsam_tool_call_log (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL, tool_key TEXT NOT NULL,
    status TEXT NOT NULL, error_code TEXT NOT NULL DEFAULT '', failure_origin TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
    cost_basis TEXT NOT NULL DEFAULT 'unknown', created_at_unix INTEGER NOT NULL
  );`);
  const now = Math.floor(Date.now() / 1000);
  const insert = sqlite.prepare(`INSERT INTO agentsam_tool_call_log
    (id,account_id,tool_key,status,error_code,failure_origin,duration_ms,cost_usd,cost_basis,created_at_unix)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  insert.run("a1", "account_A", "catalog.search", "success", "", null, 120, 0.25, "api_metered", now - 10);
  insert.run("a2", "account_A", "catalog.search", "error", "upstream_timeout", "tool", 900, 0, "unknown", now - 9);
  insert.run("a3", "account_A", "shell.run", "success", "", null, 2000, 0, "unknown", now - 8);
  insert.run("b1", "account_B", "catalog.search", "success", "", null, 50, 9000, "api_metered", now - 7);
  return { sqlite, now };
}

test("tool filter narrows every tool-usage aggregate server-side", async () => {
  const { sqlite } = seed();
  const statements = [];
  try {
    const unfiltered = await queryAgentSamToolUsage(
      { db: d1(sqlite, statements), accountId: "account_A" }, "30d",
    );
    assert.equal(unfiltered.totals.calls, 3);
    assert.equal(unfiltered.by_tool.length, 2);
    assert.equal(unfiltered.filter.tool_key, null);
    assert.equal(unfiltered.source, "agentsam_tool_call_log");
    assert.ok(Number.isFinite(Date.parse(unfiltered.generated_at)));
    assert.equal(unfiltered.totals.priced_calls, 1);
    assert.equal(unfiltered.coverage.unpriced_calls, 2);
    const dashboard = toolsSpec(unfiltered);
    assert.match(dashboard.notes.join(" "), /Covers 3 recorded calls/);
    assert.match(dashboard.notes.join(" "), /1 calls have a recorded positive metered or subscription cost; 2 have no recorded positive charge/);
    assert.equal(dashboard.tables[0].columns.at(-1).label, "Recorded cost");

    statements.length = 0;
    const filtered = await queryAgentSamToolUsage(
      { db: d1(sqlite, statements), accountId: "account_A" }, "30d", "catalog.search",
    );
    assert.equal(filtered.filter.tool_key, "catalog.search");
    assert.equal(filtered.totals.calls, 2);
    assert.equal(filtered.totals.successes, 1);
    assert.equal(filtered.totals.failures, 1);
    assert.equal(filtered.by_tool.length, 1);
    assert.equal(filtered.by_tool[0].tool_key, "catalog.search");
    assert.equal(filtered.recent_failures.length, 1);
    assert.equal(filtered.recent_failures[0].tool_key, "catalog.search");
    // The other account's identically-keyed rows never leak through the filter.
    assert.ok(!filtered.recent_failures.some((row) => row.id === "b1"));
    for (const sql of statements) {
      assert.match(sql, /WHERE account_id = \? AND created_at_unix >= \?/);
      assert.match(sql, /tool_key = \?/);
    }

    const empty = await queryAgentSamToolUsage(
      { db: d1(sqlite), accountId: "account_A" }, "30d", "no.such.tool",
    );
    assert.equal(empty.totals.calls, 0);
    assert.equal(empty.by_tool.length, 0);
  } finally {
    sqlite.close();
  }
});

test("tool filter fails closed on malformed values", async () => {
  assert.equal(normalizeToolFilter(null), null);
  assert.equal(normalizeToolFilter(""), null);
  assert.equal(normalizeToolFilter("catalog.search"), "catalog.search");
  assert.throws(() => normalizeToolFilter("a' OR '1'='1"), /analytics_invalid_filter/);
  assert.throws(() => normalizeToolFilter("x".repeat(65)), /analytics_invalid_filter/);
  const { sqlite } = seed();
  try {
    await assert.rejects(
      queryAgentSamToolUsage({ db: d1(sqlite), accountId: "account_A" }, "30d", "drop table"),
      /analytics_invalid_filter/,
    );
    const result = await handleAnalyticsQueryRequest(
      new Request("https://localhost/api/analytics/tool-usage?tool=catalog.search"),
      { db: d1(sqlite), accountId: "account_A" },
    );
    assert.equal(result.status, 200);
    assert.equal(result.body.totals.calls, 2);
    assert.equal(result.body.filter.tool_key, "catalog.search");
    const bad = await handleAnalyticsQueryRequest(
      new Request("https://localhost/api/analytics/tool-usage?tool=%27%20OR%20%271%27=%271"),
      { db: d1(sqlite), accountId: "account_A" },
    );
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, "analytics_invalid_filter");
  } finally {
    sqlite.close();
  }
});

test("finance and security fetchers reject foreign shapes by name", async () => {
  const financeBody = { range: "30d", metrics: [], sources: [] };
  const finance = await fetchAgentSamFinancial("30d", {
    fetchImpl: async () => new Response(JSON.stringify(financeBody), { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.deepEqual(finance.metrics, []);
  await assert.rejects(
    fetchAgentSamFinancial("30d", {
      fetchImpl: async () => new Response(JSON.stringify({ app: "cms" }), { status: 200, headers: { "content-type": "application/json" } }),
    }),
    /analytics_shape_mismatch:finance/,
  );

  const securityBody = { ok: true, range: "30d", scans: [], limit: 100, source: "agentsam_analytics" };
  const security = await fetchAgentSamSecurity("30d", {
    fetchImpl: async () => new Response(JSON.stringify(securityBody), { status: 200, headers: { "content-type": "application/json" } }),
  });
  assert.deepEqual(security.scans, []);
  await assert.rejects(
    fetchAgentSamSecurity("30d", {
      fetchImpl: async () => new Response(JSON.stringify({ totals: {} }), { status: 200, headers: { "content-type": "application/json" } }),
    }),
    /analytics_shape_mismatch:security/,
  );

  // Server errors surface the backend message so the page can name the cause.
  await assert.rejects(
    fetchAgentSamSecurity("30d", {
      fetchImpl: async () => new Response(JSON.stringify({ ok: false, error: "authenticated_account_required" }), { status: 401, headers: { "content-type": "application/json" } }),
    }),
    /authenticated_account_required/,
  );
});

test("live finance and security specs never present sample data", async () => {
  const finance = financeSpec({
    range: "30d",
    currency: "USD",
    generatedAt: new Date().toISOString(),
    capabilities: ["sales"],
    sources: [{ id: "sales_orders", label: "Sales and orders", state: "available", recordCount: 1, latestAt: null }],
    metrics: [
      { id: "revenue", value: 100, unit: "currency", state: "available", source: "orders", sampleCount: 1 },
      { id: "income", value: null, unit: "currency", state: "empty", source: "finance_transactions", sampleCount: 0 },
    ],
  });
  assert.equal(finance.sample, undefined);
  assert.equal(finance.kpis[0].value, "$100.00");
  assert.equal(finance.kpis[1].value, "No records");
  assert.ok(finance.tables.every((table) => table.rows.length > 0 || table.empty));

  const emptyFinance = financeSpec({
    range: "30d",
    currency: "USD",
    generatedAt: new Date().toISOString(),
    capabilities: [],
    sources: [],
    metrics: [],
  });
  assert.equal(emptyFinance.sample, undefined);
  assert.ok(emptyFinance.kpis.every((kpi) => kpi.value === "No records"));

  const security = securitySpec({
    ok: true,
    range: "All",
    scans: [{
      id: "sec_a",
      repository: "owner/repo",
      status: "clean",
      source: "user_imported",
      checked_at: new Date().toISOString(),
      dimensions: {},
      metrics: { finding_count: 0 },
    }],
    limit: 100,
    source: "agentsam_analytics",
  });
  assert.equal(security.sample, undefined);
  assert.equal(security.kpis[0].value, "1");
  assert.equal(security.tables[0].rows.length, 1);

  const emptySecurity = securitySpec({ ok: true, range: "All", scans: [], limit: 100, source: "agentsam_analytics" });
  assert.equal(emptySecurity.tables[0].rows.length, 0);
  assert.equal(emptySecurity.tables[0].empty.title, "No security scans yet");

  // Tool-usage fetch passes the server-side filter through to the query string.
  let seen = "";
  await fetchAgentSamAnalytics("tool-usage", "30d", {
    tool: "catalog.search",
    fetchImpl: async (url) => {
      seen = String(url);
      return new Response(JSON.stringify({ totals: {} }), { status: 200, headers: { "content-type": "application/json" } });
    },
  });
  assert.match(seen, /tool=catalog\.search/);
  assert.doesNotThrow(() => assertAnalyticsShape("tool-usage", { totals: {} }));
});
