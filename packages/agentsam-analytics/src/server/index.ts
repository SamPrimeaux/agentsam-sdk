/**
 * Package-owned operational D1 queries. The host resolves the verified session
 * and passes the account ID; there are no client- or environment-owned identities.
 * Every SQL statement is scoped before a D1 query can execute.
 */
export interface AnalyticsStatement {
  bind(...values: Array<string | number>): AnalyticsStatement;
  first(): Promise<AnalyticsRow | null>;
  all(): Promise<{ results?: AnalyticsRow[] }>;
}
export interface AnalyticsDatabase {
  prepare(sql: string): AnalyticsStatement;
}
export type AnalyticsRow = Record<string, unknown>;
export type AnalyticsQueryContext = {
  db: AnalyticsDatabase;
  accountId: string;
};
const SCOPE_PREDICATE = "WHERE account_id = ? AND created_at_unix >= ?";
function assertScopedSql(sql: string): void {
  if (!sql.includes(SCOPE_PREDICATE)) throw new TypeError("unscoped_analytics_query_rejected");
}

const VALID_RANGES = new Set(["24h", "7d", "30d", "90d", "YTD", "All"]);

export function normalizeAnalyticsRange(value: unknown) {
  const requested = String(value ?? "");
  return VALID_RANGES.has(requested) ? requested : "30d";
}

/**
 * Server-side dashboard filter for the Tools dashboard (`tool_key`).
 * Returns the trimmed key, or null when no filter was requested. Malformed
 * values fail closed with a 400 so a typo never silently shows everything.
 */
export function normalizeToolFilter(value: unknown): string | null {
  if (value == null) return null;
  const requested = String(value).trim();
  if (!requested) return null;
  if (!/^[A-Za-z0-9_.-]{1,64}$/.test(requested)) {
    throw Object.assign(new Error("analytics_invalid_filter"), { status: 400 });
  }
  return requested;
}

export function rangeStartUnix(range: unknown, nowUnix = Math.floor(Date.now() / 1000)) {
  const normalized = normalizeAnalyticsRange(range);

  if (normalized === "All") return 0;
  if (normalized === "24h") return nowUnix - 86_400;
  if (normalized === "7d") return nowUnix - 604_800;
  if (normalized === "30d") return nowUnix - 2_592_000;
  if (normalized === "90d") return nowUnix - 7_776_000;

  const now = new Date(nowUnix * 1000);
  return Math.floor(Date.UTC(now.getUTCFullYear(), 0, 1) / 1000);
}

const number = (value: unknown): number => {
  const n = Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
};

const nullableNumber = (value: unknown): number | null => {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const ratio = (numerator: number, denominator: number): number | null =>
  denominator > 0 ? numerator / denominator : null;

async function all(ctx: AnalyticsQueryContext, sql: string, ...bindings: Array<string | number>) {
  assertScopedSql(sql);
  const result = await ctx.db.prepare(sql).bind(ctx.accountId, ...bindings).all();
  return result?.results || [];
}

async function first(ctx: AnalyticsQueryContext, sql: string, ...bindings: Array<string | number>) {
  assertScopedSql(sql);
  return (await ctx.db.prepare(sql).bind(ctx.accountId, ...bindings).first()) || {};
}

async function summary(ctx: AnalyticsQueryContext, since: number) {
  const row = await first(
    ctx,
    `
      SELECT
        COUNT(*) AS total_events,
        SUM(CASE WHEN outcome IN ('passed','success','succeeded','completed','ok') THEN 1 ELSE 0 END) AS successful_events,
        SUM(CASE WHEN outcome IN ('failed','error','blocked','timeout','timed_out','cancelled','action-required') THEN 1 ELSE 0 END) AS failed_events,
        COALESCE(SUM(cost_usd), 0) AS total_cost_usd,
        AVG(duration_ms) AS average_duration_ms,
        COALESCE(SUM(retry_count), 0) AS total_retries
      FROM agentsam_analytics
      WHERE account_id = ? AND created_at_unix >= ?
    `,
    since,
  );

  const total = number(row.total_events);
  const successful = number(row.successful_events);

  return {
    total_events: total,
    successful_events: successful,
    failed_events: number(row.failed_events),
    success_rate: ratio(successful, total),
    total_cost_usd: number(row.total_cost_usd),
    average_duration_ms: nullableNumber(row.average_duration_ms),
    total_retries: number(row.total_retries),
  };
}

async function operations(ctx: AnalyticsQueryContext, since: number, limit = 50) {
  const rows = await all(
    ctx,
    `
      SELECT
        domain,
        operation,
        COUNT(*) AS samples,
        SUM(CASE WHEN outcome IN ('passed','success','succeeded','completed','ok') THEN 1 ELSE 0 END) AS successes,
        SUM(CASE WHEN outcome IN ('failed','error','blocked','timeout','timed_out','cancelled','action-required') THEN 1 ELSE 0 END) AS failures,
        AVG(duration_ms) AS average_duration_ms,
        MAX(duration_ms) AS max_duration_ms,
        AVG(queue_wait_ms) AS average_queue_wait_ms,
        AVG(external_wait_ms) AS average_external_wait_ms,
        AVG(active_model_ms) AS average_active_model_ms,
        COALESCE(SUM(retry_count), 0) AS total_retries,
        COALESCE(SUM(cost_usd), 0) AS total_cost_usd
      FROM agentsam_analytics
      WHERE account_id = ? AND created_at_unix >= ?
      GROUP BY domain, operation
      ORDER BY samples DESC, failures DESC
      LIMIT ?
    `,
    since,
    limit,
  );

  return rows.map((row) => {
    const samples = number(row.samples);
    const successes = number(row.successes);

    return {
      domain: String(row.domain || "unknown"),
      operation: String(row.operation || "unknown"),
      samples,
      successes,
      failures: number(row.failures),
      success_rate: ratio(successes, samples),
      average_duration_ms: nullableNumber(row.average_duration_ms),
      max_duration_ms: nullableNumber(row.max_duration_ms),
      average_queue_wait_ms: nullableNumber(row.average_queue_wait_ms),
      average_external_wait_ms: nullableNumber(row.average_external_wait_ms),
      average_active_model_ms: nullableNumber(row.average_active_model_ms),
      total_retries: number(row.total_retries),
      total_cost_usd: number(row.total_cost_usd),
    };
  });
}

async function timeline(ctx: AnalyticsQueryContext, since: number, range: string) {
  const bucket =
    range === "24h"
      ? "strftime('%Y-%m-%dT%H:00:00Z', created_at_unix, 'unixepoch')"
      : "strftime('%Y-%m-%d', created_at_unix, 'unixepoch')";

  const rows = await all(
    ctx,
    `
      SELECT
        ${bucket} AS bucket,
        COUNT(*) AS events,
        SUM(CASE WHEN outcome IN ('failed','error','blocked','timeout','timed_out','cancelled','action-required') THEN 1 ELSE 0 END) AS failures,
        COALESCE(SUM(cost_usd), 0) AS cost_usd,
        COALESCE(SUM(duration_ms), 0) AS duration_ms
      FROM agentsam_analytics
      WHERE account_id = ? AND created_at_unix >= ?
      GROUP BY bucket
      ORDER BY bucket ASC
      LIMIT 500
    `,
    since,
  );

  return rows.map((row) => ({
    bucket: String(row.bucket),
    events: number(row.events),
    failures: number(row.failures),
    cost_usd: number(row.cost_usd),
    duration_ms: number(row.duration_ms),
  }));
}


/** Tool/run ledgers are canonical activity; agentsam_analytics alone can be
 * empty while the account is busy. Aggregate all three, degrading per-ledger. */
async function ledgerActivity(ctx: AnalyticsQueryContext, range: string) {
  const emptyTools = { totals: { calls: 0, successes: 0, failures: 0, average_duration_ms: null, recorded_cost_usd: 0 }, by_tool: [] as any[], by_day: [] as any[] };
  const emptyRuns = { totals: { runs: 0, successes: 0, failures: 0, average_latency_ms: null, cost_usd: 0 }, by_day: [] as any[] };
  const [tools, runs] = await Promise.all([
    queryAgentSamToolUsage(ctx, range).catch(() => emptyTools),
    queryAgentSamAgentRuns(ctx, range).catch(() => emptyRuns),
  ]);
  return { tools, runs };
}

async function overview(ctx: AnalyticsQueryContext, range: string, since: number) {
  const [totals, points, top, ledger] = await Promise.all([
    summary(ctx, since),
    timeline(ctx, since, range),
    operations(ctx, since, 20),
    ledgerActivity(ctx, range),
  ]);
  const toolCalls = number(ledger.tools.totals.calls);
  const runs = number(ledger.runs.totals.runs);
  const total = totals.total_events + toolCalls + runs;
  const successes = totals.successful_events + number(ledger.tools.totals.successes) + number(ledger.runs.totals.successes);
  const failures = totals.failed_events + number(ledger.tools.totals.failures) + number(ledger.runs.totals.failures);
  const byBucket = new Map(points.map((point) => [point.bucket, { ...point }]));
  for (const day of ledger.tools.by_day) {
    const key = String(day.bucket);
    const cur = byBucket.get(key) || { bucket: key, events: 0, failures: 0, cost_usd: 0, duration_ms: 0 };
    cur.events += number(day.calls); cur.failures += number(day.failures); cur.cost_usd += number(day.recorded_cost_usd);
    byBucket.set(key, cur);
  }
  for (const day of ledger.runs.by_day) {
    const key = String(day.bucket);
    const cur = byBucket.get(key) || { bucket: key, events: 0, failures: 0, cost_usd: 0, duration_ms: 0 };
    cur.events += number(day.runs); cur.failures += number(day.failures);
    byBucket.set(key, cur);
  }
  const toolOps = ledger.tools.by_tool.map((row: any) => ({
    domain: "tools", operation: String(row.tool_key), samples: number(row.calls),
    successes: number(row.successes), failures: number(row.failures),
    success_rate: ratio(number(row.successes), number(row.calls)),
    average_duration_ms: nullableNumber(row.average_duration_ms), max_duration_ms: null,
    average_queue_wait_ms: null, average_external_wait_ms: null, average_active_model_ms: null,
    total_retries: 0, total_cost_usd: number(row.recorded_cost_usd),
  }));
  const runOps = runs > 0 ? [{
    domain: "agents", operation: "agent.run", samples: runs,
    successes: number(ledger.runs.totals.successes), failures: number(ledger.runs.totals.failures),
    success_rate: ratio(number(ledger.runs.totals.successes), runs),
    average_duration_ms: nullableNumber(ledger.runs.totals.average_latency_ms), max_duration_ms: null,
    average_queue_wait_ms: null, average_external_wait_ms: null, average_active_model_ms: null,
    total_retries: 0, total_cost_usd: number(ledger.runs.totals.cost_usd),
  }] : [];
  const weighted = total > 0
    ? ((totals.average_duration_ms || 0) * totals.total_events
      + (ledger.tools.totals.average_duration_ms || 0) * toolCalls
      + (ledger.runs.totals.average_latency_ms || 0) * runs) / total
    : null;
  return {
    range,
    generated_at: new Date().toISOString(),
    summary: {
      ...totals,
      total_events: total,
      successful_events: successes,
      failed_events: failures,
      success_rate: ratio(successes, total),
      total_cost_usd: totals.total_cost_usd + number(ledger.tools.totals.recorded_cost_usd) + number(ledger.runs.totals.cost_usd),
      average_duration_ms: weighted,
    },
    timeline: [...byBucket.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
    top_operations: [...top, ...toolOps, ...runOps].sort((a, b) => b.samples - a.samples).slice(0, 20),
  };
}

async function usage(ctx: AnalyticsQueryContext, range: string, since: number) {
  // Model usage has its own account-scoped ledger. Cloudflare neuron values
  // are rate-card estimates, not invoice-confirmed billing records.
  const [totals, rows, dailyRows] = await Promise.all([
    first(
      ctx,
      "SELECT COALESCE(SUM(input_tokens),0) AS input_tokens, " +
        "COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens, " +
        "COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens, " +
        "COALESCE(SUM(output_tokens),0) AS output_tokens, " +
        "COALESCE(SUM(reasoning_tokens),0) AS reasoning_tokens, " +
        "COALESCE(SUM(cost_usd),0) AS total_cost_usd, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' THEN total_neurons ELSE 0 END),0) AS workers_ai_total_neurons, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' THEN cache_savings_neurons ELSE 0 END),0) AS workers_ai_cache_savings_neurons, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' THEN conversion_tokens ELSE 0 END),0) AS workers_ai_conversion_tokens, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' AND neuron_estimate_status IN ('unreported','unpriced_model') THEN 1 ELSE 0 END),0) AS workers_ai_unpriced_requests, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' AND requires_paid_billing_method = 1 THEN 1 ELSE 0 END),0) AS workers_ai_paid_method_required_requests, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' AND requires_paid_billing_method = -1 THEN 1 ELSE 0 END),0) AS workers_ai_billing_gate_unknown_requests, " +
        "COALESCE(SUM(CASE WHEN provider = 'cloudflare' THEN cost_usd ELSE 0 END),0) AS workers_ai_estimated_gross_cost_usd " +
        "FROM agentsam_usage_events WHERE account_id = ? AND created_at_unix >= ?",
      since,
    ),
    all(
      ctx,
      "SELECT provider, model_key, COUNT(*) AS samples, " +
        "COALESCE(SUM(input_tokens),0) AS input_tokens, " +
        "COALESCE(SUM(cached_input_tokens),0) AS cached_input_tokens, " +
        "COALESCE(SUM(cache_write_tokens),0) AS cache_write_tokens, " +
        "COALESCE(SUM(output_tokens),0) AS output_tokens, " +
        "COALESCE(SUM(reasoning_tokens),0) AS reasoning_tokens, " +
        "COALESCE(SUM(cost_usd),0) AS total_cost_usd, " +
        "COALESCE(SUM(total_neurons),0) AS total_neurons, " +
        "COALESCE(SUM(cache_savings_neurons),0) AS cache_savings_neurons, " +
        "COALESCE(SUM(conversion_tokens),0) AS conversion_tokens, " +
        "COALESCE(SUM(CASE WHEN neuron_estimate_status IN ('unreported','unpriced_model') THEN 1 ELSE 0 END),0) AS unpriced_requests, " +
        "MAX(requires_paid_billing_method) AS requires_paid_billing_method, " +
        "COALESCE(SUM(CASE WHEN requires_paid_billing_method = -1 THEN 1 ELSE 0 END),0) AS billing_gate_unknown_requests " +
        "FROM agentsam_usage_events WHERE account_id = ? AND created_at_unix >= ? " +
        "GROUP BY provider, model_key ORDER BY total_cost_usd DESC, samples DESC LIMIT 100",
      since,
    ),
    all(
      ctx,
      "SELECT strftime('%Y-%m-%d', created_at_unix, 'unixepoch') AS day, " +
        "COALESCE(SUM(total_neurons),0) AS total_neurons, " +
        "COALESCE(SUM(cache_savings_neurons),0) AS cache_savings_neurons " +
        "FROM agentsam_usage_events WHERE account_id = ? AND created_at_unix >= ? AND provider = 'cloudflare' " +
        "GROUP BY day ORDER BY day ASC",
      since,
    ),
  ]);

  // Cloudflare's 10,000-neuron free allocation belongs to the Cloudflare
  // account/plan, not each AgentSam customer account. This read model is
  // intentionally account-scoped, so it must not allocate shared free usage
  // or invent tenant-level paid-plan overage.
  const neuronUsdPer1000 = 0.011;
  const workersAiDaily = dailyRows.map((row) => ({
    day: String(row.day || "unknown"),
    total_neurons: number(row.total_neurons),
    cache_savings_neurons: number(row.cache_savings_neurons),
    free_allocation_neurons: null,
    estimated_paid_plan_overage_neurons: null,
    estimated_paid_plan_overage_cost_usd: null,
  }));

  return {
    range,
    generated_at: new Date().toISOString(),
    totals: {
      input_tokens: number(totals.input_tokens),
      cached_input_tokens: number(totals.cached_input_tokens),
      cache_write_tokens: number(totals.cache_write_tokens),
      output_tokens: number(totals.output_tokens),
      reasoning_tokens: number(totals.reasoning_tokens),
      total_cost_usd: number(totals.total_cost_usd),
    },
    workers_ai: {
      source: "agentsam_usage_events + Cloudflare Workers AI rate card",
      pricing_source: "https://developers.cloudflare.com/workers-ai/platform/pricing/",
      pricing_as_of: "2026-12-14",
      usd_per_1000_neurons: neuronUsdPer1000,
      daily_free_neurons: null,
      total_neurons: number(totals.workers_ai_total_neurons),
      cache_savings_neurons: number(totals.workers_ai_cache_savings_neurons),
      cache_write_tokens: number(rows.filter((row) => row.provider === "cloudflare").reduce((sum, row) => sum + number(row.cache_write_tokens), 0)),
      conversion_tokens: number(totals.workers_ai_conversion_tokens),
      unpriced_requests: number(totals.workers_ai_unpriced_requests),
      paid_billing_method_required_requests: number(totals.workers_ai_paid_method_required_requests),
      billing_gate_unknown_requests: number(totals.workers_ai_billing_gate_unknown_requests),
      estimated_gross_cost_usd: number(totals.workers_ai_estimated_gross_cost_usd),
      estimated_paid_plan_overage_neurons: null,
      estimated_paid_plan_overage_cost_usd: null,
      billing_note: "Gross rate-card estimate, not invoice reconciliation. Cloudflare's 10,000-neuron daily free allocation resets at 00:00 UTC at the Cloudflare account/plan level; this AgentSam customer-account ledger cannot attribute that shared allocation or calculate paid-plan overage. Use Cloudflare Billable Usage for account-level reconciliation. Confirmed paid-method models are marked; unknown model gates remain Unknown.",
      daily: workersAiDaily,
    },
    by_provider_model: rows.map((row) => ({
      provider: row.provider == null ? null : String(row.provider),
      model_key: row.model_key == null ? null : String(row.model_key),
      samples: number(row.samples),
      input_tokens: number(row.input_tokens),
      cached_input_tokens: number(row.cached_input_tokens),
      cache_write_tokens: number(row.cache_write_tokens),
      output_tokens: number(row.output_tokens),
      reasoning_tokens: number(row.reasoning_tokens),
      total_cost_usd: number(row.total_cost_usd),
      total_neurons: number(row.total_neurons),
      cache_savings_neurons: number(row.cache_savings_neurons),
      conversion_tokens: number(row.conversion_tokens),
      unpriced_requests: number(row.unpriced_requests),
      requires_paid_billing_method: number(row.requires_paid_billing_method),
      billing_gate_unknown_requests: number(row.billing_gate_unknown_requests),
    })),
  };
}

async function performance(ctx: AnalyticsQueryContext, range: string, since: number) {
  const [ops, ledger] = await Promise.all([operations(ctx, since, 100), ledgerActivity(ctx, range)]);
  const toolOps = ledger.tools.by_tool.map((row: any) => ({
    domain: "tools", operation: String(row.tool_key), samples: number(row.calls),
    successes: number(row.successes), failures: number(row.failures),
    success_rate: ratio(number(row.successes), number(row.calls)),
    average_duration_ms: nullableNumber(row.average_duration_ms), max_duration_ms: null,
    average_queue_wait_ms: null, average_external_wait_ms: null, average_active_model_ms: null,
    total_retries: 0, total_cost_usd: number(row.recorded_cost_usd),
  }));
  const runs = number(ledger.runs.totals.runs);
  const runOps = runs > 0 ? [{
    domain: "agents", operation: "agent.run", samples: runs,
    successes: number(ledger.runs.totals.successes), failures: number(ledger.runs.totals.failures),
    success_rate: ratio(number(ledger.runs.totals.successes), runs),
    average_duration_ms: nullableNumber(ledger.runs.totals.average_latency_ms), max_duration_ms: null,
    average_queue_wait_ms: null, average_external_wait_ms: null, average_active_model_ms: null,
    total_retries: 0, total_cost_usd: number(ledger.runs.totals.cost_usd),
  }] : [];
  return {
    range,
    generated_at: new Date().toISOString(),
    operations: [...ops, ...toolOps, ...runOps].sort((a, b) => b.samples - a.samples).slice(0, 100),
  };
}

async function health(ctx: AnalyticsQueryContext, range: string, since: number) {
  const [totals, clusters, recent] = await Promise.all([
    summary(ctx, since),
    all(
      ctx,
      `
        SELECT
          domain,
          operation,
          error_code,
          failure_origin,
          COUNT(*) AS failures
        FROM agentsam_analytics
        WHERE account_id = ? AND created_at_unix >= ?
          AND outcome IN ('failed','error','blocked','timeout','timed_out','cancelled','action-required')
        GROUP BY domain, operation, error_code, failure_origin
        ORDER BY failures DESC
        LIMIT 50
      `,
      since,
    ),
    all(
      ctx,
      `
        SELECT
          id,
          domain,
          operation,
          error_code,
          failure_origin,
          artifact_ref,
          created_at_unix
        FROM agentsam_analytics
        WHERE account_id = ? AND created_at_unix >= ?
          AND outcome IN ('failed','error','blocked','timeout','timed_out','cancelled','action-required')
        ORDER BY created_at_unix DESC
        LIMIT 50
      `,
      since,
    ),
  ]);

  return {
    range,
    generated_at: new Date().toISOString(),
    summary: totals,
    failure_clusters: clusters.map((row) => ({
      domain: String(row.domain || "unknown"),
      operation: String(row.operation || "unknown"),
      error_code: row.error_code == null ? null : String(row.error_code),
      failure_origin:
        row.failure_origin == null ? null : String(row.failure_origin),
      failures: number(row.failures),
    })),
    recent_failures: recent.map((row) => ({
      id: String(row.id),
      domain: String(row.domain || "unknown"),
      operation: String(row.operation || "unknown"),
      error_code: row.error_code == null ? null : String(row.error_code),
      failure_origin:
        row.failure_origin == null ? null : String(row.failure_origin),
      artifact_ref:
        row.artifact_ref == null ? null : String(row.artifact_ref),
      created_at_unix: number(row.created_at_unix),
    })),
  };
}

async function scores(ctx: AnalyticsQueryContext, range: string, since: number) {
  const rows = await all(
    ctx,
    `
      SELECT
        score_family,
        weights_version,
        COUNT(*) AS samples,
        AVG(score_value) AS average_score,
        MIN(score_value) AS min_score,
        MAX(score_value) AS max_score
      FROM agentsam_analytics
      WHERE account_id = ? AND created_at_unix >= ?
        AND score_family IS NOT NULL
        AND score_value IS NOT NULL
        AND weights_version IS NOT NULL
      GROUP BY score_family, weights_version
      ORDER BY score_family ASC, weights_version DESC
      LIMIT 100
    `,
    since,
  );

  return {
    range,
    generated_at: new Date().toISOString(),
    families: rows.map((row) => ({
      score_family: String(row.score_family),
      weights_version: String(row.weights_version),
      samples: number(row.samples),
      average_score: number(row.average_score),
      min_score: number(row.min_score),
      max_score: number(row.max_score),
    })),
  };
}

/** Account-scoped tool execution receipts from the canonical D1 tool-call ledger. */
export async function queryAgentSamToolUsage(ctx: AnalyticsQueryContext, rawRange: unknown, rawTool?: unknown) {
  if (!ctx?.db || typeof ctx.db.prepare !== "function") {
    throw new TypeError("analytics DB binding unavailable");
  }
  if (!ctx?.accountId || typeof ctx.accountId !== "string" || !ctx.accountId.trim()) {
    throw Object.assign(new Error("authenticated_account_required"), { status: 401 });
  }

  const range = normalizeAnalyticsRange(rawRange);
  const tool = normalizeToolFilter(rawTool);
  const since = rangeStartUnix(range);
  const bucket = range === "24h"
    ? "strftime('%Y-%m-%dT%H:00:00Z', created_at_unix, 'unixepoch')"
    : "strftime('%Y-%m-%d', created_at_unix, 'unixepoch')";
  const toolPredicate = tool == null ? "" : " AND tool_key = ?";
  const toolBindings: string[] = tool == null ? [] : [tool];

  const [summaryRows, toolRows, dayRows, failureRows] = await Promise.all([
    all(ctx, `
      SELECT
        COUNT(*) AS calls,
        SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successes,
        SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failures,
        AVG(duration_ms) AS average_duration_ms,
        COALESCE(SUM(CASE WHEN cost_basis IN ('api_metered','external_subscription') THEN cost_usd ELSE 0 END), 0) AS recorded_cost_usd,
        SUM(CASE WHEN cost_basis IN ('api_metered','external_subscription') AND cost_usd > 0 THEN 1 ELSE 0 END) AS priced_calls,
        MIN(created_at_unix) AS first_event_unix,
        MAX(created_at_unix) AS last_event_unix
      FROM agentsam_tool_call_log
      WHERE account_id = ? AND created_at_unix >= ?${toolPredicate}
    `, since, ...toolBindings),
    all(ctx, `
      SELECT
        tool_key,
        COUNT(*) AS calls,
        SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successes,
        SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failures,
        AVG(duration_ms) AS average_duration_ms,
        COALESCE(SUM(CASE WHEN cost_basis IN ('api_metered','external_subscription') THEN cost_usd ELSE 0 END), 0) AS recorded_cost_usd,
        SUM(CASE WHEN cost_basis IN ('api_metered','external_subscription') AND cost_usd > 0 THEN 1 ELSE 0 END) AS priced_calls
      FROM agentsam_tool_call_log
      WHERE account_id = ? AND created_at_unix >= ?${toolPredicate}
      GROUP BY tool_key
      ORDER BY calls DESC, tool_key ASC
      LIMIT 100
    `, since, ...toolBindings),
    all(ctx, `
      SELECT
        ${bucket} AS bucket,
        COUNT(*) AS calls,
        SUM(CASE WHEN status = 'success' THEN 1 ELSE 0 END) AS successes,
        SUM(CASE WHEN status != 'success' THEN 1 ELSE 0 END) AS failures,
        COALESCE(SUM(CASE WHEN cost_basis IN ('api_metered','external_subscription') THEN cost_usd ELSE 0 END), 0) AS recorded_cost_usd
      FROM agentsam_tool_call_log
      WHERE account_id = ? AND created_at_unix >= ?${toolPredicate}
      GROUP BY bucket
      ORDER BY bucket ASC
      LIMIT 500
    `, since, ...toolBindings),
    all(ctx, `
      SELECT id, tool_key, status, error_code, failure_origin, duration_ms, cost_usd, created_at_unix
      FROM agentsam_tool_call_log
      WHERE account_id = ? AND created_at_unix >= ? AND status != 'success'${toolPredicate}
      ORDER BY created_at_unix DESC
      LIMIT 50
    `, since, ...toolBindings),
  ]);

  const summaryRow = summaryRows[0] || {};
  return {
    schema: "agentsam.tool-usage.v2",
    range,
    generated_at: new Date().toISOString(),
    source: "agentsam_tool_call_log",
    scope: "authenticated_account",
    filter: { tool_key: tool },
    totals: {
      calls: number(summaryRow.calls),
      successes: number(summaryRow.successes),
      failures: number(summaryRow.failures),
      average_duration_ms: nullableNumber(summaryRow.average_duration_ms),
      success_rate: ratio(number(summaryRow.successes), number(summaryRow.calls)),
      recorded_cost_usd: number(summaryRow.recorded_cost_usd),
      priced_calls: number(summaryRow.priced_calls),
      first_event_unix: nullableNumber(summaryRow.first_event_unix),
      last_event_unix: nullableNumber(summaryRow.last_event_unix),
    },
    coverage: {
      first_event_unix: nullableNumber(summaryRow.first_event_unix),
      last_event_unix: nullableNumber(summaryRow.last_event_unix),
      measured_calls: number(summaryRow.priced_calls),
      unpriced_calls: Math.max(0, number(summaryRow.calls) - number(summaryRow.priced_calls)),
    },
    by_tool: toolRows.map((row) => ({
      tool_key: String(row.tool_key),
      calls: number(row.calls),
      successes: number(row.successes),
      failures: number(row.failures),
      average_duration_ms: nullableNumber(row.average_duration_ms),
      max_duration_ms: null,
      success_rate: ratio(number(row.successes), number(row.calls)),
      cache_hits: 0,
      recorded_cost_usd: number(row.recorded_cost_usd),
      priced_calls: number(row.priced_calls),
    })),
    by_day: dayRows.map((row) => ({
      bucket: String(row.bucket),
      day: String(row.bucket),
      calls: number(row.calls),
      successes: number(row.successes),
      failures: number(row.failures),
      recorded_cost_usd: number(row.recorded_cost_usd),
    })),
    recent_failures: failureRows.map((row) => ({
      id: String(row.id),
      tool_key: String(row.tool_key),
      status: String(row.status),
      error_code: row.error_code == null ? "" : String(row.error_code),
      failure_origin: row.failure_origin == null ? null : String(row.failure_origin),
      duration_ms: nullableNumber(row.duration_ms),
      cost_usd: number(row.cost_usd),
      created_at_unix: number(row.created_at_unix),
    })),
  };
}


/** Account-scoped agent-run receipts from the canonical D1 run ledger. */
export async function queryAgentSamAgentRuns(ctx: AnalyticsQueryContext, rawRange: unknown) {
  if (!ctx?.db || typeof ctx.db.prepare !== "function") {
    throw new TypeError("analytics DB binding unavailable");
  }
  if (!ctx?.accountId || typeof ctx.accountId !== "string" || !ctx.accountId.trim()) {
    throw Object.assign(new Error("authenticated_account_required"), { status: 401 });
  }

  const range = normalizeAnalyticsRange(rawRange);
  const since = rangeStartUnix(range);
  const bucket = range === "24h"
    ? "strftime('%Y-%m-%dT%H:00:00Z', created_at_unix, 'unixepoch')"
    : "strftime('%Y-%m-%d', created_at_unix, 'unixepoch')";
  const [summaryRows, dayRows, failureRows] = await Promise.all([
    all(ctx, "SELECT COUNT(*) AS runs, " +
      "SUM(CASE WHEN status IN ('completed','success','succeeded') THEN 1 ELSE 0 END) AS successes, " +
      "SUM(CASE WHEN status IN ('failed','error','timeout','cancelled') THEN 1 ELSE 0 END) AS failures, " +
      "SUM(CASE WHEN status NOT IN ('completed','success','succeeded','failed','error','timeout','cancelled') THEN 1 ELSE 0 END) AS in_progress, " +
      "COALESCE(SUM(model_call_count),0) AS model_calls, COALESCE(SUM(tool_call_count),0) AS tool_calls, " +
      "COALESCE(SUM(input_tokens),0) AS input_tokens, COALESCE(SUM(output_tokens),0) AS output_tokens, " +
      "COALESCE(SUM(cost_usd),0) AS cost_usd, AVG(latency_ms) AS average_latency_ms, " +
      "MIN(created_at_unix) AS first_run_unix, MAX(updated_at_unix) AS last_run_unix " +
      "FROM agentsam_agent_run WHERE account_id = ? AND created_at_unix >= ?", since),
    all(ctx, "SELECT " + bucket + " AS bucket, COUNT(*) AS runs, " +
      "SUM(CASE WHEN status IN ('completed','success','succeeded') THEN 1 ELSE 0 END) AS successes, " +
      "SUM(CASE WHEN status IN ('failed','error','timeout','cancelled') THEN 1 ELSE 0 END) AS failures " +
      "FROM agentsam_agent_run WHERE account_id = ? AND created_at_unix >= ? " +
      "GROUP BY bucket ORDER BY bucket ASC LIMIT 500", since),
    all(ctx, "SELECT id, mode, surface, status, error_code, latency_ms, created_at_unix " +
      "FROM agentsam_agent_run WHERE account_id = ? AND created_at_unix >= ? " +
      "AND status IN ('failed','error','timeout','cancelled') " +
      "ORDER BY created_at_unix DESC LIMIT 50", since),
  ]);
  const summary = summaryRows[0] || {};
  return {
    schema: "agentsam.agent-runs.v1",
    range,
    scope: "authenticated_account",
    totals: {
      runs: number(summary.runs),
      successes: number(summary.successes),
      failures: number(summary.failures),
      in_progress: number(summary.in_progress),
      model_calls: number(summary.model_calls),
      tool_calls: number(summary.tool_calls),
      input_tokens: number(summary.input_tokens),
      output_tokens: number(summary.output_tokens),
      cost_usd: number(summary.cost_usd),
      average_latency_ms: nullableNumber(summary.average_latency_ms),
      first_run_unix: nullableNumber(summary.first_run_unix),
      last_run_unix: nullableNumber(summary.last_run_unix),
    },
    by_day: dayRows.map((row) => ({
      bucket: String(row.bucket),
      day: String(row.bucket),
      runs: number(row.runs),
      successes: number(row.successes),
      failures: number(row.failures),
    })),
    recent_failures: failureRows.map((row) => ({
      id: String(row.id),
      mode: row.mode == null ? null : String(row.mode),
      surface: row.surface == null ? null : String(row.surface),
      status: String(row.status),
      error_code: row.error_code == null ? "" : String(row.error_code),
      latency_ms: nullableNumber(row.latency_ms),
      created_at_unix: number(row.created_at_unix),
    })),
  };
}

export async function queryAgentSamAnalytics(ctx: AnalyticsQueryContext, section: string, rawRange: unknown) {
  if (!ctx?.db || typeof ctx.db.prepare !== "function") {
    throw new TypeError("analytics DB binding unavailable");
  }

  if (!ctx?.accountId || typeof ctx.accountId !== "string" || !ctx.accountId.trim()) {
    throw Object.assign(new Error("authenticated_account_required"), { status: 401 });
  }
  const range = normalizeAnalyticsRange(rawRange);
  const since = rangeStartUnix(range);

  if (section === "overview") return overview(ctx, range, since);
  if (section === "usage") return usage(ctx, range, since);
  if (section === "performance") return performance(ctx, range, since);
  if (section === "health") return health(ctx, range, since);
  if (section === "scores") return scores(ctx, range, since);

  const error = Object.assign(new Error("analytics_section_not_found"), { status: 404 });
  throw error;
}

export async function handleAnalyticsQueryRequest(request: Request, ctx: AnalyticsQueryContext) {
  if (request.method !== "GET") {
    return {
      status: 405,
      headers: { allow: "GET" },
      body: { ok: false, error: "method_not_allowed" },
    };
  }

  const url = new URL(request.url);
  const section = url.pathname.split("/").filter(Boolean).pop() ?? "";
  const range = url.searchParams.get("range") || "30d";

  try {
    if (section === "tool-usage") {
      return {
        status: 200,
        body: await queryAgentSamToolUsage(ctx, range, url.searchParams.get("tool")),
      };
    }
    return {
      status: 200,
      body: await queryAgentSamAnalytics(ctx, section, range),
    };
  } catch (error) {
    return {
      status: Number((error as Error & { status?: number })?.status || 500),
      body: {
        ok: false,
        error: String((error as Error)?.message || error).slice(0, 200),
      },
    };
  }
}

export * from "./basin.js";
