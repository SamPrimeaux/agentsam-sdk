import type { AgentSamAnalyticsReadModels } from "../contracts";
import type { Cell, DashboardSpec, Row, Tone } from "./dashboard-types";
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
  const t = data.timeline;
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
        rows: data.top_operations.map((o) => ({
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
  const w = data.workers_ai;
  const tokens = data.totals.input_tokens + data.totals.output_tokens + data.totals.reasoning_tokens;
  const requests = data.by_provider_model.reduce((a, r) => a + r.samples, 0);
  const cached = data.totals.cached_input_tokens;
  const cachedShare = data.totals.input_tokens > 0 ? cached / data.totals.input_tokens : null;
  const rows: Row[] = data.by_provider_model.map((r) => ({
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
  const hasDaily = w.daily.length > 0;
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
          labels: w.daily.map((d) => bucketLabel(d.day)),
          series: [
            { name: "Neurons", color: "s1", data: w.daily.map((d) => d.total_neurons) },
            { name: "Cache savings", color: "s2", data: w.daily.map((d) => d.cache_savings_neurons) },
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
  const days = data.by_day;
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
      labels: days.map((d) => bucketLabel(d.day)),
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
          { label: "Cache hits", align: "right" },
        ],
        rows: data.by_tool.map((r) => ({
          cells: [
            { kind: "mono", value: r.tool_key },
            bar(r.success_rate, r.successes, r.calls),
            right(num(r.calls)),
            right(num(r.failures)),
            right(ms(r.average_duration_ms)),
            right(num(r.cache_hits)),
          ],
        })),
        empty: EMPTY,
      },
    ],
    notes: [
      `Covers ${num(data.coverage.measured_calls || t.calls)} recorded calls. Untracked executions and unrecorded provider costs are not included.`,
    ],
  };
}

export function performanceSpec(data: Models["performance"]): DashboardSpec {
  const ops = data.operations;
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
        rows: data.failure_clusters.map((c) => ({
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
        rows: data.recent_failures.map((f) => ({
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

export function scoresSpec(data: Models["scores"]): DashboardSpec {
  const f = data.families;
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
  };
}
