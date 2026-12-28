import type { AgentSamAnalyticsReadModels } from "../contracts";
import type { AgentSamFinancialReadModel, AgentSamHealthDashboard, AgentSamSecurityReadModel } from "../client";
import type { Cell, DashboardSpec, KpiSpec, Row, SeriesColor, Tone } from "./dashboard-types";
import { bucketLabel, money, ms, num, pct, rate, short } from "./format.js";

type Models = AgentSamAnalyticsReadModels;

const EMPTY = {
  title: "No activity in this period",
  body: "Nothing was recorded for the selected range. Try a longer range or refresh.",
};

const rateTone = (r: number | null | undefined): Tone =>
  r == null ? "neutral" : r >= 0.97 ? "ok" : r >= 0.92 ? "warn" : "bad";

const bar = (r: number | null | undefined, ok: number, total: number): Cell => {
  const value = (r ?? (total > 0 ? ok / total : 0)) * 100;
  return { kind: "bar", value, label: `${value.toFixed(1)}%` };
};

const right = (value: string | number): Cell => ({ kind: "text", value, align: "right" });
const muted = (value: string | number, alignRight = false): Cell =>
  ({ kind: "muted", value, ...(alignRight ? { align: "right" as const } : {}) });

function dayLabel(unix: number): string {
  return new Date(unix * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function overviewSpec(data: Models["overview"]): DashboardSpec {
  const t = Array.isArray(data.timeline) ? data.timeline : [];
  const s = data.summary;
  const avgPerBucket = t.map((p) => (p.events > 0 ? p.duration_ms / p.events : 0));
  const okRate = t.map((p) => (p.events > 0 ? (p.events - p.failures) / p.events : 1));
  return {
    id: "overview",
    title: "Overview",
    subtitle: "Activity, reliability and recorded cost across your account.",
    kpis: [
      { label: "Events", value: short(s.total_events), trend: t.map((p) => p.events), color: "s1" },
      { label: "Success rate", value: rate(s.success_rate, s.successful_events, s.total_events), tone: rateTone(s.success_rate), trend: okRate, color: "s2" },
      { label: "Recorded cost", value: money(s.total_cost_usd), trend: t.map((p) => p.cost_usd), color: "s3" },
      { label: "Avg duration", value: ms(s.average_duration_ms), trend: avgPerBucket, color: "s4" },
    ],
    chart: {
      head: "Total events",
      unit: "count",
      stack: true,
      allowBar: true,
      total: "sum",
      labels: t.map((p) => bucketLabel(p.bucket)),
      series: [
        { name: "Succeeded", color: "s2", data: t.map((p) => Math.max(0, p.events - p.failures)) },
        { name: "Failed", color: "bad", data: t.map((p) => p.failures) },
      ],
    },
    tables: [
      {
        id: "operations",
        label: "Top operations",
        columns: [
          { label: "Operation" },
          { label: "Success", width: "200px" },
          { label: "Samples", align: "right" },
          { label: "Avg duration", align: "right" },
          { label: "Cost", align: "right" },
        ],
        rows: (data.top_operations ?? []).map((o) => ({
          cells: [
            { kind: "mono", value: `${o.domain}.${o.operation}` },
            bar(o.success_rate, o.successes, o.samples),
            right(num(o.samples)),
            right(ms(o.average_duration_ms)),
            right(money(o.total_cost_usd)),
          ],
        })),
        empty: EMPTY,
      },
    ],
    notes: [`Retries in range: ${num(s.total_retries)}.`],
  };
}

export function usageSpec(data: Models["usage"]): DashboardSpec {
  const w = data.workers_ai ?? ({} as Models["usage"]["workers_ai"]);
  const tokens = data.totals.input_tokens + data.totals.output_tokens + data.totals.reasoning_tokens;
  const requests = (data.by_provider_model ?? []).reduce((a, r) => a + r.samples, 0);
  const cached = data.totals.cached_input_tokens;
  const cachedShare = data.totals.input_tokens > 0 ? cached / data.totals.input_tokens : null;
  const rows: Row[] = (data.by_provider_model ?? []).map((r) => ({
    cells: [
      { kind: "text", value: r.model_key ?? "Unknown model", weight: "strong" },
      muted(r.provider ?? "—"),
      right(num(r.samples)),
      right(short(r.input_tokens)),
      right(short(r.output_tokens)),
      right(short(r.cached_input_tokens)),
      right(money(r.total_cost_usd)),
    ],
  }));
  const daily = Array.isArray(w.daily) ? w.daily : [];
  const hasDaily = daily.length > 0;
  return {
    id: "usage",
    title: "Usage and cost",
    subtitle: "Token volume, Workers AI neurons and recorded cost by model.",
    kpis: [
      { label: "Total tokens", value: short(tokens), color: "s1" },
      { label: "Requests", value: num(requests), color: "s2" },
      { label: "Cached share", value: pct(cachedShare), color: "s3" },
      { label: "Recorded cost", value: money(data.totals.total_cost_usd), color: "s4" },
    ],
    chart: hasDaily
      ? {
          head: "Workers AI neurons per day",
          unit: "count",
          stack: false,
          allowBar: true,
          total: "sum",
          labels: daily.map((d) => bucketLabel(d.day)),
          series: [
            { name: "Neurons", color: "s1", data: daily.map((d) => d.total_neurons) },
            { name: "Cache savings", color: "s2", data: daily.map((d) => d.cache_savings_neurons) },
          ],
        }
      : undefined,
    tables: [
      {
        id: "models",
        label: "By model",
        columns: [
          { label: "Model" },
          { label: "Provider" },
          { label: "Requests", align: "right" },
          { label: "Input", align: "right" },
          { label: "Output", align: "right" },
          { label: "Cached", align: "right" },
          { label: "Cost", align: "right" },
        ],
        rows,
        empty: EMPTY,
      },
      {
        id: "neurons",
        label: "Workers AI estimate",
        columns: [{ label: "Measure" }, { label: "Value", align: "right" }],
        rows: ([
          ["Neurons used", short(w.total_neurons)],
          ["Gross estimate", money(w.estimated_gross_cost_usd)],
          ["Cache savings (neurons)", short(w.cache_savings_neurons)],
          [
            "Paid-plan overage",
            w.estimated_paid_plan_overage_cost_usd == null ? "Needs account-level data" : money(w.estimated_paid_plan_overage_cost_usd),
          ],
          ["Requests without a neuron estimate", num(w.unpriced_requests)],
          ["Requests on paid-required models", num(w.paid_billing_method_required_requests)],
          ["Pricing as of", w.pricing_as_of],
        ] as Array<[string, string]>).map(([label, value]) => ({ cells: [label, right(value)] })),
      },
    ],
    notes: [w.billing_note].filter(Boolean),
  };
}

export function toolsSpec(data: Models["tool-usage"]): DashboardSpec {
  const t = data.totals;
  const days = Array.isArray(data.by_day) ? data.by_day : [];
  return {
    id: "tools",
    title: "Tools",
    subtitle: "Measured tool calls, success rates and latency.",
    kpis: [
      { label: "Measured calls", value: short(t.calls), trend: days.map((d) => d.calls), color: "s1" },
      { label: "Success rate", value: rate(t.success_rate, t.successes, t.calls), tone: rateTone(t.success_rate), color: "s2" },
      { label: "Avg execution", value: ms(t.average_duration_ms), color: "s3" },
      { label: "Recorded cost", value: money(t.recorded_cost_usd), color: "s4" },
    ],
    chart: {
      head: "Tool calls",
      unit: "count",
      stack: true,
      allowBar: true,
      total: "sum",
      labels: days.map((d) => bucketLabel(d.day ?? d.bucket)),
      series: [
        { name: "Succeeded", color: "s2", data: days.map((d) => d.successes) },
        { name: "Failed", color: "bad", data: days.map((d) => d.failures) },
      ],
    },
    tables: [
      {
        id: "tools",
        label: "By tool",
        columns: [
          { label: "Tool" },
          { label: "Success", width: "200px" },
          { label: "Calls", align: "right" },
          { label: "Failures", align: "right" },
          { label: "Avg latency", align: "right" },
          { label: "Recorded cost", align: "right" },
        ],
        rows: (data.by_tool ?? []).map((r) => ({
          cells: [
            { kind: "mono", value: r.tool_key },
            bar(r.success_rate, r.successes, r.calls),
            right(num(r.calls)),
            right(num(r.failures)),
            right(ms(r.average_duration_ms)),
            right(money(r.recorded_cost_usd)),
          ],
        })),
        empty: EMPTY,
      },
    ],
    notes: [
      `Covers ${num(t.calls)} recorded calls. Untracked executions are not included.`,
      ...(t.priced_calls != null && data.coverage?.unpriced_calls != null
        ? [`${num(t.priced_calls)} calls have a recorded positive metered or subscription cost; ${num(data.coverage.unpriced_calls)} have no recorded positive charge. Recorded cost is not total provider billing.`]
        : ["Recorded cost excludes unrecorded provider charges."]),
    ],
  };
}

export function performanceSpec(data: Models["performance"]): DashboardSpec {
  const ops = Array.isArray(data.operations) ? data.operations : [];
  const samples = ops.reduce((a, o) => a + o.samples, 0);
  const weighted = (pick: (o: (typeof ops)[number]) => number | null) => {
    let sum = 0;
    let n = 0;
    for (const o of ops) {
      const v = pick(o);
      if (v != null) { sum += v * o.samples; n += o.samples; }
    }
    return n > 0 ? sum / n : null;
  };
  const failures = ops.reduce((a, o) => a + o.failures, 0);
  const slowest = ops.reduce<number | null>((m, o) => (o.max_duration_ms != null && (m == null || o.max_duration_ms > m) ? o.max_duration_ms : m), null);
  const byDuration = [...ops].sort((a, b) => (b.average_duration_ms ?? 0) - (a.average_duration_ms ?? 0)).slice(0, 12);
  return {
    id: "performance",
    title: "Performance",
    subtitle: "Where time goes: queue wait, external wait and active model time.",
    kpis: [
      { label: "Avg duration", value: ms(weighted((o) => o.average_duration_ms)), color: "s1" },
      { label: "Avg queue wait", value: ms(weighted((o) => o.average_queue_wait_ms)), color: "s2" },
      { label: "Avg external wait", value: ms(weighted((o) => o.average_external_wait_ms)), color: "s3" },
      { label: "Slowest single run", value: ms(slowest), color: "s4" },
    ],
    chart: byDuration.length
      ? {
          head: "Average time per operation",
          unit: "ms",
          stack: true,
          allowBar: false,
          total: "avg",
          labels: byDuration.map((o) => o.operation),
          series: [
            { name: "Queue wait", color: "s2", data: byDuration.map((o) => o.average_queue_wait_ms ?? 0) },
            { name: "External wait", color: "s3", data: byDuration.map((o) => o.average_external_wait_ms ?? 0) },
            { name: "Active model", color: "s1", data: byDuration.map((o) => o.average_active_model_ms ?? 0) },
          ],
        }
      : undefined,
    tables: [
      {
        id: "operations",
        label: "By operation",
        columns: [
          { label: "Operation" },
          { label: "Success", width: "200px" },
          { label: "Samples", align: "right" },
          { label: "Avg", align: "right" },
          { label: "Max", align: "right" },
          { label: "Queue", align: "right" },
          { label: "External", align: "right" },
          { label: "Model", align: "right" },
        ],
        rows: ops.map((o) => ({
          cells: [
            { kind: "mono", value: `${o.domain}.${o.operation}` },
            bar(o.success_rate, o.successes, o.samples),
            right(num(o.samples)),
            right(ms(o.average_duration_ms)),
            right(ms(o.max_duration_ms)),
            right(ms(o.average_queue_wait_ms)),
            right(ms(o.average_external_wait_ms)),
            right(ms(o.average_active_model_ms)),
          ],
        })),
        empty: EMPTY,
      },
    ],
    notes: [`${num(samples)} samples, ${num(failures)} failed.`],
  };
}

export function healthSpec(data: Models["health"]): DashboardSpec {
  const s = data.summary;
  return {
    id: "health",
    title: "Health",
    subtitle: "Failure patterns and recent operational evidence.",
    kpis: [
      { label: "Success rate", value: rate(s.success_rate, s.successful_events, s.total_events), tone: rateTone(s.success_rate), color: "s2" },
      { label: "Failures", value: num(s.failed_events), tone: s.failed_events > 0 ? "warn" : "ok", color: "s1" },
      { label: "Retries", value: num(s.total_retries), color: "s3" },
      { label: "Avg duration", value: ms(s.average_duration_ms), color: "s4" },
    ],
    tables: [
      {
        id: "clusters",
        label: "Failure clusters",
        columns: [
          { label: "Operation" },
          { label: "Error" },
          { label: "Origin" },
          { label: "Failures", align: "right" },
        ],
        rows: (data.failure_clusters ?? []).map((c) => ({
          cells: [
            { kind: "mono", value: `${c.domain}.${c.operation}` },
            c.error_code ? { kind: "pill", value: c.error_code, tone: "bad" } : muted("—"),
            muted(c.failure_origin ?? "—"),
            right(num(c.failures)),
          ],
        })),
        empty: { title: "No failures in this period", body: "Nothing failed in the selected range." },
      },
      {
        id: "recent",
        label: "Recent failures",
        columns: [
          { label: "Operation" },
          { label: "Error" },
          { label: "Origin" },
          { label: "Reference" },
          { label: "When", align: "right" },
        ],
        rows: (data.recent_failures ?? []).map((f) => ({
          cells: [
            { kind: "mono", value: `${f.domain}.${f.operation}` },
            f.error_code ? { kind: "pill", value: f.error_code, tone: "bad" } : muted("—"),
            muted(f.failure_origin ?? "—"),
            { kind: "mono", value: f.artifact_ref ?? f.id },
            muted(dayLabel(f.created_at_unix), true),
          ],
        })),
        empty: { title: "No recent failures", body: "No failed events were recorded in the selected range." },
      },
    ],
  };
}

const metricLabel = (id: string): string =>
  id.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");

const metricDisplay = (value: number | null, unit: "currency" | "count"): string =>
  value == null ? "No records" : unit === "currency" ? money(value) : num(value);

/**
 * Finance maps the host-owned financial read model (account-owned D1 rows).
 * Metrics with no records render as "No records", never as sample numbers,
 * and the spec is never flagged `sample`.
 */
export function financeSpec(data: AgentSamFinancialReadModel): DashboardSpec {
  const pick = (id: string) => data.metrics.find((m) => m.id === id);
  const revenue = pick("revenue");
  const income = pick("income");
  const expenses = pick("expenses");
  const net = pick("net_cash_flow");
  const kpiFor = (m: { value: number | null; unit: "currency" | "count" } | undefined, label: string, color: SeriesColor): KpiSpec => ({
    label,
    value: m ? metricDisplay(m.value, m.unit) : "No records",
    tone: m?.value == null ? "neutral" : undefined,
    color,
  });
  return {
    id: "finance",
    title: "Finance",
    subtitle: `Recorded sales, transactions and tracked usage cost (${data.currency}).`,
    kpis: [
      kpiFor(revenue, "Revenue", "s1"),
      kpiFor(income, "Income", "s2"),
      kpiFor(expenses, "Expenses", "s3"),
      kpiFor(net, "Net cash flow", "s4"),
    ],
    tables: [
      {
        id: "metrics",
        label: "Metrics",
        columns: [
          { label: "Metric" },
          { label: "Value", align: "right" },
          { label: "State" },
          { label: "Source", align: "right" },
        ],
        rows: (data.metrics ?? []).map((m) => ({
          cells: [
            { kind: "text", value: metricLabel(m.id), weight: "strong" },
            right(metricDisplay(m.value, m.unit)),
            m.state === "available"
              ? { kind: "pill", value: "Recorded", tone: "ok" as Tone }
              : m.state === "empty"
                ? { kind: "pill", value: "No records", tone: "neutral" as Tone }
                : { kind: "pill", value: "Unavailable", tone: "warn" as Tone },
            muted(m.note ? `${m.source} · ${m.note}` : m.source, true),
          ],
        })),
        empty: { title: "No finance sources connected", body: "Connect a sales or accounting source to see recorded numbers." },
      },
      {
        id: "sources",
        label: "Sources",
        columns: [
          { label: "Source" },
          { label: "State" },
          { label: "Records", align: "right" },
          { label: "Latest", align: "right" },
        ],
        rows: (data.sources ?? []).map((s) => ({
          cells: [
            { kind: "text", value: s.label, weight: "strong" },
            s.state === "available"
              ? { kind: "pill", value: "Available", tone: "ok" as Tone }
              : s.state === "empty"
                ? { kind: "pill", value: "Empty", tone: "neutral" as Tone }
                : { kind: "pill", value: s.reason ?? "Unavailable", tone: "warn" as Tone },
            right(s.recordCount ?? "—"),
            muted(s.latestAt ?? "—", true),
          ],
        })),
        empty: { title: "No sources", body: "No finance sources are installed for this account." },
      },
    ],
    actions: (data.sources ?? []).some((s) => s.state === "available") ? [] : [
      { label: "Connect a sales source", href: "/admin/settings/integrations", detail: "Connect Shopify or Stripe — one authorization, then recorded sales appear here." },
    ],
    notes: [`Generated ${data.generatedAt}. Values are recorded D1 rows, not invoice reconciliation.`],
  };
}

const scanTone = (status: string): Tone =>
  status === "clean" ? "ok" : status === "incomplete" ? "neutral" : "bad";

/**
 * Security maps the host-owned security read model (account-scoped
 * `security.scan` receipts). An account with no scans gets an explicit empty
 * state, never illustrative sign-in rows.
 */
export function securitySpec(data: AgentSamSecurityReadModel): DashboardSpec {
  const counts = new Map<string, number>();
  for (const scan of data.scans ?? []) counts.set(scan.status, (counts.get(scan.status) ?? 0) + 1);
  return {
    id: "security",
    title: "Security",
    subtitle: "Imported software-composition scan receipts for this account.",
    kpis: [
      { label: "Scans", value: num((data.scans ?? []).length), color: "s1" },
      { label: "Clean", value: num(counts.get("clean") ?? 0), tone: (counts.get("clean") ?? 0) > 0 ? "ok" : "neutral", color: "s2" },
      { label: "Action required", value: num(counts.get("action-required") ?? 0), tone: (counts.get("action-required") ?? 0) > 0 ? "bad" : "neutral", color: "s3" },
      { label: "Incomplete", value: num(counts.get("incomplete") ?? 0), tone: (counts.get("incomplete") ?? 0) > 0 ? "warn" : "neutral", color: "s4" },
    ],
    tables: [
      {
        id: "scans",
        label: "Scans",
        columns: [
          { label: "Repository" },
          { label: "Status" },
          { label: "Source" },
          { label: "Checked", align: "right" },
        ],
        rows: (data.scans ?? []).map((scan) => ({
          cells: [
            { kind: "text", value: scan.repository, weight: "strong" },
            { kind: "pill", value: scan.status, tone: scanTone(scan.status) },
            muted(scan.source),
            muted(new Date(scan.checked_at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }), true),
          ],
        })),
        empty: { title: "No security scans yet", body: "Import a scan receipt to see measured results here." },
      },
    ],
    actions: (data.scans ?? []).length ? [] : [
      { label: "Import a security scan", href: "/admin/store/analytics/security", detail: "Run the scanner on your repo, then import the JSON summary — only metrics and evidence hashes are submitted." },
      { label: "Connect GitHub", href: "/admin/settings/integrations", detail: "One authorization approves GitHub tools for repository work." },
    ],
    notes: [`Source: ${data.source}. Showing up to ${data.limit} scans.`],
  };
}

export function scoresSpec(data: Models["scores"]): DashboardSpec {
  const f = Array.isArray(data.families) ? data.families : [];
  const samples = f.reduce((a, r) => a + r.samples, 0);
  const avg = samples > 0 ? f.reduce((a, r) => a + r.average_score * r.samples, 0) / samples : null;
  return {
    id: "scores",
    title: "Scores",
    subtitle: "Evaluation results by family.",
    kpis: [
      { label: "Weighted average", value: avg == null ? "—" : avg.toFixed(3), color: "s1" },
      { label: "Score families", value: num(f.length), color: "s2" },
      { label: "Samples", value: num(samples), color: "s3" },
    ],
    chart: f.length
      ? {
          head: "Average score by family",
          unit: "score",
          stack: false,
          allowBar: false,
          total: "avg",
          labels: f.map((r) => r.score_family),
          series: [
            { name: "Average", color: "s1", data: f.map((r) => r.average_score) },
            { name: "Min", color: "warn", data: f.map((r) => r.min_score) },
            { name: "Max", color: "s2", data: f.map((r) => r.max_score) },
          ],
        }
      : undefined,
    tables: [
      {
        id: "families",
        label: "Families",
        columns: [
          { label: "Family" },
          { label: "Weights" },
          { label: "Samples", align: "right" },
          { label: "Average", align: "right" },
          { label: "Min", align: "right" },
          { label: "Max", align: "right" },
        ],
        rows: f.map((r) => ({
          cells: [
            { kind: "text", value: r.score_family, weight: "strong" },
            { kind: "mono", value: r.weights_version },
            right(num(r.samples)),
            right(r.average_score.toFixed(3)),
            right(r.min_score.toFixed(3)),
            right(r.max_score.toFixed(3)),
          ],
        })),
        empty: { title: "No scores yet", body: "Score families appear once evaluations are recorded." },
      },
    ],
    actions: f.length ? [] : [
      { label: "Open Workflows", href: "/admin/agentsam", detail: "Run an evaluation workflow — recorded scores appear here by family." },
    ],
  };
}

/**
 * Aggregated health: app ledgers plus Cloudflare edge, containers, Durable
 * Objects and Workers. A missing Cloudflare grant renders a connect button,
 * never a dead "unavailable" label.
 */
export function healthDashboardSpec(data: AgentSamHealthDashboard): DashboardSpec {
  const cf = data.cloudflare;
  const edge = data.edge ?? ({} as AgentSamHealthDashboard["edge"]);
  const totals = data.app?.totals ?? { events: 0, failures: 0, successes: 0, costUsd: null, avgDurationMs: null };
  const containers = cf?.containers ?? [];
  const running = containers.reduce((sum, c) => sum + (c.instancesActive || 0), 0);
  const connect = cf?.connect ?? edge.connect;
  const packs = cf?.packs ?? [];
  const missingPacks = packs.filter((pack) => !pack.connected && pack.connectHref);
  const actions = [
    ...(connect && (!cf?.available || !edge.available)
      ? [{ label: connect.label, href: connect.href, detail: connect.detail }]
      : []),
    ...missingPacks.map((pack) => ({
      label: `Connect ${pack.label}`,
      href: pack.connectHref!,
      detail: pack.description || "One authorization approves this pack's tools.",
    })),
  ];
  return {
    id: "health",
    title: "Health",
    subtitle: "App reliability plus your Cloudflare containers, Durable Objects and Workers.",
    kpis: [
      { label: "App events", value: data.app?.available ? short(totals.events) : "Unavailable", tone: data.app?.available ? undefined : "warn", color: "s1" },
      { label: "App failures", value: data.app?.available ? num(totals.failures) : "Unavailable", tone: data.app?.available && totals.failures === 0 ? "ok" : "warn", color: "s2" },
      { label: "Edge requests", value: edge.available && edge.requests != null ? short(edge.requests) : edge.connect ? "Connect" : "Unavailable", tone: edge.available && edge.requests != null ? undefined : "warn", color: "s3" },
      { label: "Durable Object requests", value: cf?.durableObjects ? short(cf.durableObjects.requests) : cf?.connect ? "Connect" : "Unavailable", tone: cf?.durableObjects ? undefined : "warn", color: "s4" },
    ],
    actions,
    tables: [
      {
        id: "containers",
        label: `Cloudflare containers (${containers.length}, ${running} running)`,
        columns: [
          { label: "Container" },
          { label: "Image" },
          { label: "Running", align: "right" },
          { label: "Assigned", align: "right" },
          { label: "Logs" },
        ],
        rows: containers.map((c) => ({
          cells: [
            { kind: "text", value: c.name, weight: "strong" },
            { kind: "mono", value: c.image ?? "—" },
            right(num(c.instancesActive)),
            right(num(c.instancesAssigned)),
            c.observabilityLogs
              ? { kind: "pill", value: "Observability on", tone: "ok" as Tone }
              : { kind: "pill", value: "Logs off", tone: "warn" as Tone },
          ],
        })),
        empty: {
          title: cf?.available ? "No containers returned" : cf?.connect ? "Connect Cloudflare to see your containers" : "Container inventory unavailable",
          body: cf?.available
            ? "The connected account returned no container applications."
            : cf?.connect ? "Authorize container and analytics access in Next steps." : "Refresh or check the provider connection; this is not an empty inventory.",
        },
      },
      {
        id: "cloudflare-packs",
        label: `Cloudflare permission packs (${packs.filter((pack) => pack.connected).length}/${packs.length} connected)`,
        columns: [
          { label: "Pack" },
          { label: "State" },
          { label: "Health" },
          { label: "Granted scopes", align: "right" },
          { label: "Capabilities", align: "right" },
        ],
        rows: packs.map((pack) => ({
          cells: [
            { kind: "text", value: pack.label, weight: "strong" },
            pack.connected
              ? { kind: "pill", value: pack.enabled ? "Connected" : "Connected · disabled", tone: pack.enabled ? "ok" as Tone : "warn" as Tone }
              : { kind: "pill", value: "Connect below", tone: "warn" as Tone },
            muted(pack.health),
            right(num(pack.grantedScopes)),
            right(num(pack.capabilities.length)),
          ],
        })),
        empty: {
          title: "Connect Cloudflare to inventory your permission packs",
          body: "Each pack is one authorization covering its tools — containers, analytics, observability and the rest of your Cloudflare account.",
        },
      },
      {
        id: "durable-objects",
        label: "Durable Objects",
        columns: [
          { label: "Worker script" },
          { label: "Requests", align: "right" },
          { label: "Errors", align: "right" },
          { label: "Rows read", align: "right" },
          { label: "Rows written", align: "right" },
          { label: "Active time", align: "right" },
        ],
        rows: (cf?.durableObjects?.byScript ?? []).map((row) => ({
          cells: [
            { kind: "mono", value: row.script },
            right(num(row.requests)),
            right(num(row.errors)),
            right(num(row.rowsRead)),
            right(num(row.rowsWritten)),
            right(`${num(Math.round(row.activeTimeSeconds))}s`),
          ],
        })),
        empty: {
          title: cf?.durableObjects ? "No Durable Object traffic in this period" : cf?.connect ? "Connect Cloudflare to see Durable Object metrics" : "Durable Object metrics unavailable",
          body: "Requests, errors and storage rows come from Cloudflare Analytics through your account grant.",
        },
      },
      {
        id: "workers",
        label: "Workers",
        columns: [
          { label: "Worker script" },
          { label: "Requests", align: "right" },
          { label: "Errors", align: "right" },
          { label: "Subrequests", align: "right" },
          { label: "Wall time", align: "right" },
        ],
        rows: (cf?.workers ?? []).map((row) => ({
          cells: [
            { kind: "mono", value: row.script },
            right(num(row.requests)),
            right(num(row.errors)),
            right(num(row.subrequests)),
            right(ms(row.wallTimeMs)),
          ],
        })),
        empty: {
          title: cf?.available ? "No Worker traffic returned" : cf?.connect ? "Connect Cloudflare to see Worker metrics" : "Worker metrics unavailable",
          body: "Worker requests and errors come from Cloudflare GraphQL Analytics through your grant.",
        },
      },
      {
        id: "operations",
        label: "App operations",
        columns: [
          { label: "Operation" },
          { label: "Samples", align: "right" },
          { label: "Failures", align: "right" },
          { label: "Avg duration", align: "right" },
        ],
        rows: (data.app?.operations ?? []).map((row) => ({
          cells: [
            { kind: "mono", value: `${row.domain}.${row.operation}` },
            right(num(row.samples)),
            right(num(row.failures)),
            right(ms(row.duration_ms)),
          ],
        })),
        empty: data.app?.available ? EMPTY : { title: "App operations unavailable", body: "No account telemetry was returned. Refresh before drawing conclusions." },
      },
      {
        id: "recent",
        label: "Recent app failures",
        columns: [
          { label: "Operation" },
          { label: "Error" },
          { label: "When", align: "right" },
        ],
        rows: (data.app?.failures ?? []).map((row) => ({
          cells: [
            { kind: "mono", value: `${row.domain}.${row.operation}` },
            row.error_code ? { kind: "pill", value: row.error_code, tone: "bad" as Tone } : muted("—"),
            muted(dayLabel(row.occurred_at), true),
          ],
        })),
        empty: data.app?.available
          ? { title: "No recent failures", body: "No failed app events were recorded in the selected range." }
          : { title: "App failure evidence unavailable", body: "A successful account telemetry read is required." },
      },
    ],
    notes: [
      edge.available
        ? `Edge: ${num(edge.requests)} requests, ${num(edge.errors)} server errors (${edge.errorRate == null ? "rate unavailable" : edge.errorRate.toFixed(2) + "%"}).`
        : edge.connect ? "Edge metrics need the Cloudflare Account Analytics permission — authorize in Next steps." : "Edge metrics unavailable.",
      cf?.containerUsage
        ? `Containers live usage: ${num(cf.containerUsage.instances)} instances, ${cf.containerUsage.vcpus} vCPUs, ${num(cf.containerUsage.memoryMib)} MiB memory, ${num(cf.containerUsage.diskMb)} MB disk.`
        : "Container usage appears once Cloudflare is connected.",
    ],
  };
}
