import { useEffect, useMemo, useState } from "react";
import {
  AreaChart,
  KPI,
  RangePicker,
  fmtNum,
  type RangeKey,
} from "@inneranimalmedia/analytics-ui";
import { fetchAgentSamAnalytics } from "../client";
import type {
  AgentSamAnalyticsReadModels,
  AgentSamAnalyticsSection,
} from "../contracts";

const SECTIONS: Array<{ key: AgentSamAnalyticsSection; label: string; description: string }> = [
  { key: "overview", label: "Overview", description: "A concise view of activity, reliability, and recorded cost." },
  { key: "usage", label: "Usage & Cost", description: "Token consumption, Workers AI neurons, cache savings, and rate-card estimates." },
  { key: "tool-usage", label: "Tools", description: "Measured tool calls, success rates, latency, and recorded execution cost." },
  { key: "performance", label: "Performance", description: "Separate queue wait, external wait, and active model time." },
  { key: "health", label: "Health", description: "Failure patterns, retries, and recent operational evidence." },
  { key: "scores", label: "Scores", description: "Versioned score families with their underlying sample counts." },
];

const pct = (v: number | null | undefined) =>
  v == null ? "—" : `${(v * 100).toFixed(1)}%`;

const rateFromCounts = (rate: number | null | undefined, successes: number, samples: number) =>
  pct(rate ?? (samples > 0 ? successes / samples : null));

const money = (v: number | null | undefined) =>
  v == null ? "—" : `$${v.toFixed(v < 1 ? 4 : 2)}`;

const ms = (v: number | null | undefined) => {
  if (v == null) return "—";
  if (v >= 60_000) return `${(v / 60_000).toFixed(1)}m`;
  if (v >= 1_000) return `${(v / 1_000).toFixed(1)}s`;
  return `${Math.round(v)}ms`;
};

function DataTable({
  columns,
  rows,
  emptyMessage = "No activity recorded in this period.",
}: {
  columns: string[];
  rows: Array<Array<string | number>>;
  emptyMessage?: string;
}) {
  return (
    <div className="aa-table-wrap">
      <table className="aa-table">
        <thead>
          <tr>{columns.map((column) => <th key={column}>{column}</th>)}</tr>
        </thead>
        <tbody>
          {rows.length ? rows.map((row, rowIndex) => (
            <tr key={rowIndex}>
              {row.map((cell, cellIndex) => <td key={cellIndex}>{cell}</td>)}
            </tr>
          )) : (
            <tr>
              <td colSpan={columns.length} className="aa-empty">
                {emptyMessage}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function Overview({ data }: { data: AgentSamAnalyticsReadModels["overview"] }) {
  return (
    <>
      <div className="aa-kpis">
        <KPI label="Events" value={fmtNum(data.summary.total_events, { compact: true })} icon="activity" />
        <KPI label="Success rate" value={rateFromCounts(data.summary.success_rate, data.summary.successful_events, data.summary.total_events)} icon="shield" />
        <KPI label="Recorded cost" value={money(data.summary.total_cost_usd)} icon="finance" />
        <KPI label="Avg duration" value={ms(data.summary.average_duration_ms)} icon="clock" />
      </div>

      <div className="aa-grid aa-grid-2">
        <section className="aa-card">
          <div className="aa-card-head">
            <div>
              <h3>Execution activity</h3>
              <p>Normalized AgentSam facts across the selected range.</p>
            </div>
          </div>
          <div className="aa-card-body">
            <AreaChart
              series={[
                {
                  name: "Events",
                  data: data.timeline.map((point) => point.events),
                  color: "var(--aa-accent)",
                },
                {
                  name: "Failures",
                  data: data.timeline.map((point) => point.failures),
                  color: "var(--aa-danger)",
                },
              ]}
              xLabels={data.timeline.map((point) => point.bucket)}
              height={260}
            />
          </div>
        </section>

        <section className="aa-card">
          <div className="aa-card-head">
            <div>
              <h3>Execution posture</h3>
              <p>Mechanical dimensions stay separate instead of one opaque score.</p>
            </div>
          </div>
          <div className="aa-stat-stack">
            <div><span>Successful</span><strong>{fmtNum(data.summary.successful_events)}</strong></div>
            <div><span>Failed</span><strong>{fmtNum(data.summary.failed_events)}</strong></div>
            <div><span>Retries</span><strong>{fmtNum(data.summary.total_retries)}</strong></div>
            <div><span>Cost</span><strong>{money(data.summary.total_cost_usd)}</strong></div>
          </div>
        </section>
      </div>

      <section className="aa-card">
        <div className="aa-card-head">
          <div>
            <h3>Top operations</h3>
            <p>Empirical evidence for routing, GOAP priors, and suspend-vs-poll policy.</p>
          </div>
        </div>
        <DataTable
          columns={["Domain", "Operation", "Samples", "Success", "Avg", "Max", "Retries", "Cost"]}
          rows={data.top_operations.map((row) => [
            row.domain,
            row.operation,
            row.samples,
            pct(row.success_rate),
            ms(row.average_duration_ms),
            ms(row.max_duration_ms),
            row.total_retries,
            money(row.total_cost_usd),
          ])}
        />
      </section>
    </>
  );
}

function Usage({ data }: { data: AgentSamAnalyticsReadModels["usage"] }) {
  // cached_input_tokens is a subset of input_tokens, not an additional token bucket.
  const totalTokens =
    data.totals.input_tokens +
    data.totals.output_tokens +
    data.totals.reasoning_tokens;

  return (
    <>
      <div className="aa-kpis">
        <KPI label="Total tokens" value={fmtNum(totalTokens, { compact: true })} icon="activity" />
        <KPI label="Input" value={fmtNum(data.totals.input_tokens, { compact: true })} />
        <KPI label="Cached input" value={fmtNum(data.totals.cached_input_tokens, { compact: true })} />
        <KPI label="Recorded AI cost" value={money(data.totals.total_cost_usd)} icon="finance" />
      </div>
      <section className="aa-card">
        <div className="aa-card-head">
          <div>
            <h3>Provider & model usage</h3>
            <p>Visible cost and token evidence; never hidden routing magic.</p>
          </div>
        </div>
        <DataTable
          columns={["Provider", "Model", "Requests", "Input", "Cached input", "Output", "Neurons", "Cache saved", "Billing gate", "Recorded cost"]}
          emptyMessage="No model usage recorded in this period."
          rows={data.by_provider_model.map((row) => [
            row.provider || "unknown",
            row.model_key || "unknown",
            row.samples,
            fmtNum(row.input_tokens, { compact: true }),
            fmtNum(row.cached_input_tokens, { compact: true }),
            fmtNum(row.output_tokens, { compact: true }),
            row.provider === "cloudflare" ? fmtNum(row.total_neurons, { compact: true }) : "—",
            row.provider === "cloudflare" ? fmtNum(row.cache_savings_neurons, { compact: true }) : "—",
            row.requires_paid_billing_method === 1 ? "Paid required" : row.billing_gate_unknown_requests > 0 ? "Unknown" : "Standard",
            money(row.total_cost_usd),
          ])}
        />
      </section>
      <section className="aa-card">
        <div className="aa-card-head">
          <div>
            <h3>Token and cache details</h3>
            <p>Input, output, reasoning, and cache activity remain separate measurements.</p>
          </div>
        </div>
        <div className="aa-stat-stack">
          <div><span>Output tokens</span><strong>{fmtNum(data.totals.output_tokens, { compact: true })}</strong></div>
          <div><span>Reasoning tokens</span><strong>{fmtNum(data.totals.reasoning_tokens, { compact: true })}</strong></div>
          <div><span>Cache write tokens</span><strong>{fmtNum(data.totals.cache_write_tokens, { compact: true })}</strong></div>
          <div><span>Markdown conversion tokens</span><strong>{fmtNum(data.workers_ai.conversion_tokens, { compact: true })}</strong></div>
          <div><span>Requests without a model-level neuron estimate</span><strong>{fmtNum(data.workers_ai.unpriced_requests)}</strong></div>
          <div><span>Requests requiring a paid billing method</span><strong>{fmtNum(data.workers_ai.paid_billing_method_required_requests)}</strong></div>
          <div><span>Requests with an unknown billing gate</span><strong>{fmtNum(data.workers_ai.billing_gate_unknown_requests)}</strong></div>
        </div>
      </section>
      <section className="aa-card">
        <div className="aa-card-head">
          <div>
            <h3>Workers AI neurons & estimate</h3>
            <p>Cloudflare Workers AI usage, priced against the published neuron rate card.</p>
          </div>
        </div>
        <div className="aa-kpis">
          <KPI label="Neurons" value={fmtNum(data.workers_ai.total_neurons, { compact: true })} icon="activity" />
          <KPI label="Gross estimate" value={money(data.workers_ai.estimated_gross_cost_usd)} icon="finance" />
          <KPI label="Paid-plan overage" value={data.workers_ai.estimated_paid_plan_overage_cost_usd == null ? "Account-level data required" : money(data.workers_ai.estimated_paid_plan_overage_cost_usd)} />
          <KPI label="Cache savings" value={fmtNum(data.workers_ai.cache_savings_neurons, { compact: true })} />
        </div>
        <div className="aa-stat-stack">
          <div><span>Cache writes (input tokens)</span><strong>{fmtNum(data.workers_ai.cache_write_tokens, { compact: true })}</strong></div>
          <div><span>Markdown conversion tokens (not neuron-priced by the binding response)</span><strong>{fmtNum(data.workers_ai.conversion_tokens, { compact: true })}</strong></div>
          <div><span>Requests without a model-level neuron estimate</span><strong>{fmtNum(data.workers_ai.unpriced_requests)}</strong></div>
          <div><span>Requests on paid-required models</span><strong>{fmtNum(data.workers_ai.paid_billing_method_required_requests)}</strong></div>
          <div><span>Pricing snapshot</span><strong>{data.workers_ai.pricing_as_of}</strong></div>
        </div>
        <div className="aa-billing-note">
          <div><strong>Rate-card estimate</strong><span>Not a finalized Cloudflare invoice total.</span></div>
          <a href={data.workers_ai.pricing_source} target="_blank" rel="noreferrer">View pricing source ↗</a>
        </div>
        <p className="aa-muted">{data.workers_ai.billing_note}</p>
        <DataTable
          columns={["Day", "Neurons", "Cache saved", "Daily free allocation", "Paid-plan overage neurons", "Overage estimate"]}
          rows={data.workers_ai.daily.map((row) => [
            row.day,
            fmtNum(row.total_neurons, { compact: true }),
            fmtNum(row.cache_savings_neurons, { compact: true }),
            row.free_allocation_neurons == null ? "Account-level" : fmtNum(row.free_allocation_neurons, { compact: true }),
            row.estimated_paid_plan_overage_neurons == null ? "Unavailable" : fmtNum(row.estimated_paid_plan_overage_neurons, { compact: true }),
            row.estimated_paid_plan_overage_cost_usd == null ? "Unavailable" : money(row.estimated_paid_plan_overage_cost_usd),
          ])}
        />
      </section>
    </>
  );
}

function Performance({ data }: { data: AgentSamAnalyticsReadModels["performance"] }) {
  return (
    <section className="aa-card">
      <div className="aa-card-head">
        <div>
          <h3>Operation performance</h3>
          <p>Separate active model, queue, and external wait before changing execution policy.</p>
        </div>
      </div>
      <DataTable
        columns={["Domain", "Operation", "Samples", "Success", "Avg", "Queue", "External", "Model", "Retries", "Cost"]}
        rows={data.operations.map((row) => [
          row.domain,
          row.operation,
          row.samples,
          pct(row.success_rate),
          ms(row.average_duration_ms),
          ms(row.average_queue_wait_ms),
          ms(row.average_external_wait_ms),
          ms(row.average_active_model_ms),
          row.total_retries,
          money(row.total_cost_usd),
        ])}
      />
    </section>
  );
}

function Health({ data }: { data: AgentSamAnalyticsReadModels["health"] }) {
  return (
    <>
      <div className="aa-kpis">
        <KPI label="Success rate" value={rateFromCounts(data.summary.success_rate, data.summary.successful_events, data.summary.total_events)} icon="shield" />
        <KPI label="Failures" value={fmtNum(data.summary.failed_events)} icon="flag" />
        <KPI label="Avg duration" value={ms(data.summary.average_duration_ms)} icon="clock" />
        <KPI label="Retries" value={fmtNum(data.summary.total_retries)} icon="refresh" />
      </div>

      <div className="aa-grid aa-grid-2">
        <section className="aa-card">
          <div className="aa-card-head">
            <div>
              <h3>Failure clusters</h3>
              <p>Recurring failure points worth preflighting or teaching around.</p>
            </div>
          </div>
          <DataTable
            columns={["Domain", "Operation", "Error", "Origin", "Failures"]}
            rows={data.failure_clusters.map((row) => [
              row.domain,
              row.operation,
              row.error_code || "—",
              row.failure_origin || "—",
              row.failures,
            ])}
          />
        </section>

        <section className="aa-card">
          <div className="aa-card-head">
            <div>
              <h3>Recent failures</h3>
              <p>Bulky evidence remains behind artifact references.</p>
            </div>
          </div>
          <DataTable
            columns={["Operation", "Error", "Origin", "Artifact", "Time"]}
            rows={data.recent_failures.map((row) => [
              `${row.domain}.${row.operation}`,
              row.error_code || "—",
              row.failure_origin || "—",
              row.artifact_ref || "—",
              new Date(row.created_at_unix * 1000).toLocaleString(),
            ])}
          />
        </section>
      </div>
    </>
  );
}

function Scores({ data }: { data: AgentSamAnalyticsReadModels["scores"] }) {
  return (
    <section className="aa-card">
      <div className="aa-card-head">
        <div>
          <h3>Versioned score families</h3>
          <p>Raw facts are immutable; scores remain recomputable interpretations.</p>
        </div>
      </div>
      <DataTable
        columns={["Family", "Weights", "Samples", "Average", "Min", "Max"]}
        rows={data.families.map((row) => [
          row.score_family,
          row.weights_version,
          row.samples,
          row.average_score.toFixed(3),
          row.min_score.toFixed(3),
          row.max_score.toFixed(3),
        ])}
      />
    </section>
  );
}

function ToolUsage({data}:{data:AgentSamAnalyticsReadModels["tool-usage"]}) {
  return <section className="aa-section">
    <div className="aa-kpis">
      <KPI label="Measured tool calls" value={fmtNum(data.totals.calls)} icon="activity"/>
      <KPI label="Tool success rate" value={rateFromCounts(data.totals.success_rate, data.totals.successes, data.totals.calls)} icon="shield"/>
      <KPI label="Avg execution" value={ms(data.totals.average_duration_ms)} icon="clock"/>
      <KPI label="Recorded tool cost" value={money(data.totals.recorded_cost_usd)} icon="finance"/>
    </div>
    <div className="aa-section-head"><div><h3>Real tool execution</h3>
      <p>Source: {data.source}. Metrics are account-scoped from recorded calls; untracked executions are not included.</p>
    </div></div>
    <DataTable columns={["Tool","Calls","Successful","Failures","Success rate","Avg latency","Cache hits"]}
      rows={data.by_tool.map(row=>[row.tool_key,row.calls,row.successes,row.failures,
        rateFromCounts(row.success_rate, row.successes, row.calls),ms(row.average_duration_ms),row.cache_hits])}/>
    <p className="aa-muted">Measured coverage: {fmtNum(data.coverage.measured_calls || data.totals.calls)} calls. Unrecorded model/provider costs are not inferred.</p>
  </section>;
}

export function AgentSamAnalyticsPage({ baseUrl = "" }: { baseUrl?: string }) {
  const [range, setRange] = useState<RangeKey>("30d");
  const [section, setSection] = useState<AgentSamAnalyticsSection>("overview");
  const [loaded, setLoaded] = useState<Partial<AgentSamAnalyticsReadModels>>({});
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    setLoading(true);

    fetchAgentSamAnalytics(section, range, {
      baseUrl,
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setLoaded((previous) => ({ ...previous, [section]: data }));
      })
      .catch((cause) => {
        if (!controller.signal.aborted) {
          const message = String(cause?.message || cause);
          setError(message.includes("authenticated_account_required")
            ? "Sign in to the same AgentSam account to view platform analytics."
            : message.includes("analytics_payload_invalid")
              ? "Analytics returned an incomplete response. Refresh to try again."
              : "Analytics could not be loaded. Refresh to try again.");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });

    return () => controller.abort();
  }, [baseUrl, range, section, refresh]);

  const body = useMemo(() => {
    const candidate = loaded[section];
    const data = candidate?.range === range ? candidate : undefined;
    if (!data && loading) return <div className="aa-loading" role="status">Loading measured analytics…</div>;
    if (!data) return <div className="aa-empty-state" role="status">{error ? "No verified data is available for this period." : "No analytics data was returned for this period. Try another range or refresh."}</div>;

    if (section === "overview") {
      return <Overview data={data as AgentSamAnalyticsReadModels["overview"]} />;
    }
    if (section === "usage") {
      return <Usage data={data as AgentSamAnalyticsReadModels["usage"]} />;
    }
    if (section === "tool-usage") {
      return <ToolUsage data={data as AgentSamAnalyticsReadModels["tool-usage"]} />;
    }
    if (section === "performance") {
      return <Performance data={data as AgentSamAnalyticsReadModels["performance"]} />;
    }
    if (section === "health") {
      return <Health data={data as AgentSamAnalyticsReadModels["health"]} />;
    }
    return <Scores data={data as AgentSamAnalyticsReadModels["scores"]} />;
  }, [error, loaded, loading, section, range]);

  const activeSection = SECTIONS.find((item) => item.key === section);
  const activeData = loaded[section]?.range === range ? loaded[section] : undefined;
  const updatedAt = activeData?.generated_at
    ? new Date(activeData.generated_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : null;

  return (
    <div className="aa-shell">
      <header className="aa-page-head">
        <div className="aa-page-title-group">
          <span className="aa-eyebrow">AGENTSAM / PLATFORM</span>
          <h1>Analytics</h1>
          <p>{activeSection?.description || "Execution, cost, timing, health, and score evidence."}</p>
        </div>
        <div className="aa-head-actions">
          <span className={`aa-live-state${loading ? " is-loading" : error ? " is-error" : ""}`} role="status">{loading ? "Updating" : error ? "Connection needed" : updatedAt ? `Updated ${updatedAt}` : "Awaiting data"}</span>
          <button className="aa-refresh" type="button" onClick={() => setRefresh((value) => value + 1)} disabled={loading}>
            {loading ? "Refreshing…" : "Refresh"}
          </button>
          <RangePicker value={range} onChange={setRange} />
        </div>
      </header>

      <nav className="aa-tabs" aria-label="AgentSam analytics">
        {SECTIONS.map((item) => (
          <button
            key={item.key}
            type="button"
            className={section === item.key ? "active" : ""}
            aria-pressed={section === item.key}
            onClick={() => setSection(item.key)}
          >
            {item.label}
          </button>
        ))}
        <a href="/admin/analytics/overview" className="aa-tabs-link" title="Open business analytics">Business analytics</a>
      </nav>

      {error && <div className={`aa-alert ${error.startsWith("Sign in") ? "aa-alert-auth" : "aa-alert-error"}`} role="alert">{error}</div>}
      {body}
    </div>
  );
}
