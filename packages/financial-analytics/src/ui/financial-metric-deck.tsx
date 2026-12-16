import React from "react";
import {
  formatFinancialMetric,
  selectFinancialMetrics,
  type FinancialAnalyticsReadModel,
  type FinancialMetricDefinition,
  type FinancialMetricId,
  type FinancialMetricValue,
  type FinancialSourceStatus,
} from "../index.js";

const OVERVIEW_METRICS: FinancialMetricId[] = [
  "revenue",
  "income",
  "expenses",
  "tracked_usage_cost",
];

function metricStatus(metric: FinancialMetricValue | undefined): string {
  if (!metric) return "Not reported";
  if (metric.state === "available") return "Reporting";
  if (metric.state === "empty") return "No activity";
  if (metric.note === "source_not_installed") return "Not connected";
  return "Unavailable";
}

function metricValue(
  metric: FinancialMetricValue | undefined,
  currency: string,
  locale?: string,
): string {
  if (!metric || metric.state !== "available") return "—";
  return formatFinancialMetric(metric, currency, locale);
}

function metricDescription(
  definition: FinancialMetricDefinition,
  metric: FinancialMetricValue | undefined,
): string {
  if (!metric) return "This metric is not reported by a connected source.";
  if (metric.state === "empty") return definition.description;
  if (metric.state === "unavailable") {
    if (metric.note === "source_not_installed") return "No connected source is available yet.";
    if (metric.note === "account_scope_missing") return "Account-level data is not available for this source.";
    return "The source could not provide this metric.";
  }
  return metric.note || definition.description;
}

function sourceStatus(source: FinancialSourceStatus): string {
  if (source.state === "available") return "Reporting";
  if (source.state === "empty") return "Connected";
  if (source.reason === "source_not_installed") return "Not connected";
  return "Unavailable";
}

function metricSourceLabel(source: string): string {
  const labels: Record<string, string> = {
    transactions: "Accounting",
    sales: "Sales",
    subscriptions: "Subscriptions",
    invoices: "Invoices",
    payments: "Payments",
    customers: "Customers",
    inventory: "Inventory",
    "usage ledger": "AgentSam usage",
    "platform usage rollup": "Platform usage",
    "Cloudflare billing": "Cloudflare billing",
  };
  return labels[source] || source;
}

function sourceDescription(source: FinancialSourceStatus): string {
  if (source.state === "available") {
    const count = source.recordCount == null ? "Reporting" : `${source.recordCount.toLocaleString()} records`;
    if (!source.latestAt) return count;
    const date = new Date(source.latestAt);
    return Number.isFinite(date.getTime())
      ? `${count} · latest ${date.toLocaleDateString()}`
      : count;
  }
  if (source.state === "empty") return "No activity in the selected period.";
  if (source.reason === "source_not_installed") return "No connected source is available yet.";
  if (source.reason === "account_scope_missing") return "Account-level data is not available.";
  return "Source data could not be read.";
}

export function FinancialMetricDeck({
  model,
  locale,
  variant = "full",
}: {
  model: FinancialAnalyticsReadModel;
  locale?: string;
  variant?: "overview" | "full";
}) {
  const allDefinitions = selectFinancialMetrics(model.capabilities);
  const overviewDefinitions = allDefinitions.filter((definition) => OVERVIEW_METRICS.includes(definition.id));
  const definitions = variant === "overview"
    ? (overviewDefinitions.length ? overviewDefinitions : allDefinitions.slice(0, 4))
    : allDefinitions;
  const byId = new Map(model.metrics.map((metric) => [metric.id, metric]));
  const noActivity = definitions.length > 0 && definitions.every((definition) => byId.get(definition.id)?.state === "empty");

  if (!definitions.length) {
    return (
      <section className="financial-empty card" aria-live="polite">
        <span className="financial-empty-mark" aria-hidden="true">↗</span>
        <div>
          <h2>No financial metrics available yet</h2>
          <p>Connect a sales, accounting, or usage source to start seeing recorded business activity. Missing data is never treated as zero.</p>
        </div>
      </section>
    );
  }

  return (
    <section className="financial-metric-section" aria-label="Financial metrics">
      {noActivity && (
        <div className="financial-period-note">
          <span aria-hidden="true">i</span>
          <div><strong>No financial activity in this period</strong><p>These sources are connected, but no matching records were returned. Missing data is not shown as a zero balance.</p></div>
        </div>
      )}
      <div className="financial-metric-deck">
      {definitions.map((definition) => {
        const metric = byId.get(definition.id);
        const state = metric?.state || "unavailable";
        return (
          <article className="financial-metric-card" data-state={state} key={definition.id}>
            <div className="financial-metric-top">
              <span className="financial-metric-label">{definition.label}</span>
              <span className="financial-state-pill" data-state={state}>{metricStatus(metric)}</span>
            </div>
            <div className="financial-metric-value">{metricValue(metric, model.currency, locale)}</div>
            <p>{metricDescription(definition, metric)}</p>
            <div className="financial-metric-foot">Source · {metricSourceLabel(definition.source)}</div>
          </article>
        );
      })}
      </div>
    </section>
  );
}

export function FinancialSourceCoverage({ model }: { model: FinancialAnalyticsReadModel }) {
  const reporting = model.sources.filter((source) => source.state === "available").length;
  const connected = model.sources.filter((source) => source.state !== "unavailable").length;
  return (
    <section className="card financial-source-panel" aria-label="Financial source coverage">
      <header className="financial-source-head">
        <div>
          <h2>Connected sources</h2>
          <p>Only account-scoped records contribute to these metrics.</p>
        </div>
        <span className="financial-source-count">{reporting} reporting · {connected} connected</span>
      </header>
      <div className="financial-source-grid">
        {model.sources.map((source) => (
          <article className="financial-source-card" data-state={source.state} key={source.id}>
            <div className="financial-source-title">
              <span className="financial-source-dot" aria-hidden="true" />
              <strong>{source.label}</strong>
            </div>
            <span className="financial-source-status" data-state={source.state}>{sourceStatus(source)}</span>
            <p>{sourceDescription(source)}</p>
          </article>
        ))}
      </div>
    </section>
  );
}
