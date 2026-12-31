import { useCallback, useEffect, useMemo, useState } from "react";
import {
  fetchAgentSamAnalytics,
  fetchAgentSamFinancial,
  fetchAgentSamHealthDashboard,
  fetchAgentSamSecurity,
} from "../client/index.js";
import type {
  AgentSamFinancialReadModel,
  AgentSamHealthDashboard,
  AgentSamSecurityReadModel,
} from "../client/index.js";
import type { AgentSamAnalyticsRange, AgentSamAnalyticsReadModels, AgentSamAnalyticsSection } from "../contracts";
import { DashboardView, InlineNotice, PanelBoundary, tableToCsv } from "./dashboard.js";
import type { DashboardSpec } from "./dashboard-types";
import { sampleSpec, type SampleSection } from "./sample.js";
import { forgetAnalyticsModel, rememberAnalyticsModel, startAnalyticsRequest } from "./request.js";
import { financeSpec, healthDashboardSpec, healthSpec, overviewSpec, performanceSpec, scoresSpec, securitySpec, toolsSpec, usageSpec } from "./specs.js";

type LiveSection = AgentSamAnalyticsSection | "finance" | "security";

type PageSection = {
  key: string;
  label: string;
  /** Read-model section behind it. Every dashboard now reads measured data. */
  live: LiveSection;
  sample: SampleSection;
};

export const ANALYTICS_DASHBOARD_SECTIONS = [
  { key: "overview", label: "Overview", live: "overview", sample: "overview" },
  { key: "usage", label: "Usage and cost", live: "usage", sample: "usage" },
  { key: "tool-usage", label: "Tools", live: "tool-usage", sample: "tools" },
  { key: "performance", label: "Performance", live: "performance", sample: "performance" },
  { key: "health", label: "Health", live: "health", sample: "health" },
  { key: "scores", label: "Scores", live: "scores", sample: "scores" },
  { key: "finance", label: "Finance", live: "finance", sample: "finance" },
  { key: "security", label: "Security", live: "security", sample: "security" },
] as const satisfies readonly PageSection[];

export type AnalyticsDashboardSection = (typeof ANALYTICS_DASHBOARD_SECTIONS)[number]["key"];

export function normalizeAnalyticsDashboardSection(value: unknown): AnalyticsDashboardSection {
  return ANALYTICS_DASHBOARD_SECTIONS.find((entry) => entry.key === value)?.key ?? "overview";
}

export type AnalyticsDashboardNavigation = {
  section: AnalyticsDashboardSection;
  href: (section: AnalyticsDashboardSection) => string;
  onNavigate?: (section: AnalyticsDashboardSection) => void;
};

const RANGES: AgentSamAnalyticsRange[] = ["24h", "7d", "30d", "90d", "YTD", "All"];

type Models = Partial<AgentSamAnalyticsReadModels> & {
  finance?: AgentSamFinancialReadModel;
  security?: AgentSamSecurityReadModel;
  "health-dashboard"?: AgentSamHealthDashboard;
};

function fetchLive(
  section: LiveSection,
  range: AgentSamAnalyticsRange,
  baseUrl: string,
  signal: AbortSignal,
  tool?: string,
): Promise<unknown> {
  if (section === "finance") return fetchAgentSamFinancial(range, { baseUrl, signal });
  if (section === "health") {
    // Aggregated health (app + Cloudflare containers/DO/Workers) when the host
    // serves it; portable hosts without that endpoint fall back to the
    // package health read model instead of a blank panel.
    return fetchAgentSamHealthDashboard(range, { baseUrl, signal })
      .then((dashboard) => ({ __healthDashboard: dashboard }))
      .catch((cause) => {
        if (signal.aborted) throw cause;
        return fetchAgentSamAnalytics("health", range, { baseUrl, signal });
      });
  }
  if (section === "security") return fetchAgentSamSecurity(range, { baseUrl, signal });
  return fetchAgentSamAnalytics(section, range, {
    baseUrl,
    signal,
    tool: section === "tool-usage" ? tool || undefined : undefined,
  });
}

function liveSpec(section: LiveSection, models: Models): DashboardSpec | null {
  switch (section) {
    case "overview": return models.overview ? overviewSpec(models.overview) : null;
    case "usage": return models.usage ? usageSpec(models.usage) : null;
    case "tool-usage": return models["tool-usage"] ? toolsSpec(models["tool-usage"]) : null;
    case "performance": return models.performance ? performanceSpec(models.performance) : null;
    case "health": return models["health-dashboard"] ? healthDashboardSpec(models["health-dashboard"]) : models.health ? healthSpec(models.health) : null;
    case "scores": return models.scores ? scoresSpec(models.scores) : null;
    case "finance": return models.finance ? financeSpec(models.finance) : null;
    case "security": return models.security ? securitySpec(models.security) : null;
  }
}

function describeError(message: string): string {
  if (message === "analytics_request_timeout") return "This dashboard took too long to respond. Retry to request fresh analytics.";
  if (message.includes("authenticated_account_required")) return "Sign in to the same AgentSam account to see these numbers.";
  if (message.startsWith("analytics_shape_mismatch")) return "This source returned an unexpected response, so it can't be shown. Everything else on this page is unaffected.";
  if (message.includes("analytics_invalid_filter")) return "That tool filter isn't valid. Use letters, numbers, dots, dashes and underscores only.";
  return `Couldn't load this dashboard: ${message}`;
}

function download(name: string, body: string) {
  const url = URL.createObjectURL(new Blob([body], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

type DashboardResult = { requestKey: string; models: Models; error?: string };
const EMPTY_MODELS: Models = {};

export function AgentSamAnalyticsPage({ baseUrl = "", settingsHref, initialSection, navigation }: {
  baseUrl?: string;
  settingsHref?: string;
  initialSection?: string;
  /** Optional host router; standalone consumers retain local navigation. */
  navigation?: AnalyticsDashboardNavigation;
}) {
  const [range, setRange] = useState<AgentSamAnalyticsRange>("30d");
  const [localKey, setLocalKey] = useState(() => normalizeAnalyticsDashboardSection(initialSection));
  const key = navigation?.section ?? localKey;
  const [useSample, setUseSample] = useState(false);
  const [result, setResult] = useState<DashboardResult | null>(null);
  const [readModels, setReadModels] = useState<ReadonlyMap<string, Models>>(() => new Map());
  const [refresh, setRefresh] = useState(0);
  const [toolDraft, setToolDraft] = useState("");
  const [toolFilter, setToolFilter] = useState("");

  const section = ANALYTICS_DASHBOARD_SECTIONS.find((s) => s.key === key) ?? ANALYTICS_DASHBOARD_SECTIONS[0];
  const live: LiveSection | undefined = useSample ? undefined : section.live;
  const activeTool = !useSample && section.live === "tool-usage" ? toolFilter.trim() : "";

  // Cache only within this mounted account-bound page and exact view. Refresh
  // keeps the matching last read visible; a different filter never borrows it.
  const viewKey = JSON.stringify([baseUrl, live, range, activeTool]);
  const requestKey = JSON.stringify([viewKey, refresh]);
  const current = result?.requestKey === requestKey ? result : null;
  const models = current?.models ?? readModels.get(viewKey) ?? EMPTY_MODELS;
  const loading = !!live && !current;

  useEffect(() => {
    setResult(null);
    if (!live) return;
    return startAnalyticsRequest(
      (signal) => fetchLive(live, range, baseUrl, signal, activeTool || undefined),
      {
        success: (data) => {
          const dashboard = (data as { __healthDashboard?: AgentSamHealthDashboard })?.__healthDashboard;
          const models: Models = dashboard ? { "health-dashboard": dashboard } : { [live]: data };
          setReadModels((cache) => rememberAnalyticsModel(cache, viewKey, models));
          setResult({ requestKey, models });
        },
        failure: (cause) => {
          // Fail closed: stale authorized results must not be presented as
          // current or successfully revalidated measurements.
          setReadModels((cache) => forgetAnalyticsModel(cache, viewKey));
          setResult({ requestKey, models: {}, error: cause instanceof Error ? cause.message : String(cause) });
        },
      },
    );
  }, [baseUrl, live, range, activeTool, requestKey, viewKey]);

  const specResult = useMemo<{ spec: DashboardSpec; specError?: string }>(() => {
    try {
      if (!live) return { spec: sampleSpec(section.sample) };
      return { spec: liveSpec(live, models) ?? { id: live, title: section.label, subtitle: "", kpis: [], tables: [] } };
    } catch (cause) {
      console.error("analytics spec failed", live, cause);
      return {
        spec: { id: live ?? section.key, title: section.label, subtitle: "", kpis: [], tables: [] },
        specError: String((cause as Error)?.message || cause),
      };
    }
  }, [live, models, section]);
  const spec = specResult.spec;

  const error = live ? current?.error : undefined;
  const hasModel = !!live && (!!models[live] || (live === "health" && !!models["health-dashboard"]));
  const waiting = !!live && !hasModel && loading;
  const unavailable = !!live && !hasModel && !loading;
  const retry = useCallback(() => setRefresh((v) => v + 1), []);
  const exportCsv = () => {
    const table = spec.tables[0];
    if (table) download(`analytics-${spec.id}.csv`, tableToCsv(table));
  };
  const showSamplePill = !!spec.sample;
  const applyToolFilter = (value: string) => {
    setToolFilter(value.trim());

  };

  return (
    <div className="aa-shell">
      <header className="aa-topbar">
        <h1>Analytics</h1>
        {showSamplePill ? <span className="aa-badge">Sample data</span> : null}
        <div className="aa-spacer" />
        <div className="aa-seg-group" role="group" aria-label="Range">
          {RANGES.map((r) => (
            <button key={r} type="button" className="aa-seg" aria-pressed={range === r} onClick={() => setRange(r)} disabled={!live}>{r}</button>
          ))}
        </div>
        <button type="button" className="aa-btn" onClick={retry} disabled={!live || loading} aria-label="Refresh">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.6-5.9M20 4v5h-5" /></svg>
          {loading ? "Refreshing…" : "Refresh"}
        </button>
        <button type="button" className="aa-btn" onClick={exportCsv} disabled={loading || !spec.tables.length || !spec.tables[0]?.rows.length}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 20h14" /></svg>
          Export
        </button>
        <label className="aa-switch-label">
          <button type="button" role="switch" aria-checked={useSample} className="aa-switch" onClick={() => setUseSample(!useSample)} />
          Preview with sample data
        </label>
        {settingsHref ? <a className="aa-btn" href={settingsHref}>Settings</a> : null}
      </header>

      <div className="aa-body">
        <nav className="aa-rail" aria-label="Dashboards">
          <div className="aa-rail-label">Dashboards</div>
          {ANALYTICS_DASHBOARD_SECTIONS.map((s) => navigation ? (
            <a
              key={s.key}
              className="aa-nav"
              aria-current={s.key === key ? "page" : undefined}
              href={navigation.href(s.key)}
              onClick={(event) => {
                if (!navigation.onNavigate || event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                if (s.key !== key) navigation.onNavigate(s.key);
              }}
            >{s.label}</a>
          ) : (
            <button key={s.key} type="button" className="aa-nav" aria-current={s.key === key ? "page" : undefined} onClick={() => setLocalKey(s.key)}>{s.label}</button>
          ))}
        </nav>

        <main className="aa-main">
          <div className="aa-title-row">
            <h2>{spec.title || section.label}</h2>
            <span>{spec.subtitle}</span>
            {spec.status && !waiting && !unavailable ? <span className={`aa-status aa-status-${spec.status.tone}`} role="status">{spec.status.label}</span> : null}
          </div>
          {!useSample && section.live === "tool-usage" ? (
            <form
              className="aa-filter-row"
              onSubmit={(event) => { event.preventDefault(); applyToolFilter(toolDraft); }}
            >
              <label htmlFor="aa-tool-filter">Tool</label>
              <input
                id="aa-tool-filter"
                type="text"
                value={toolDraft}
                onChange={(event) => setToolDraft(event.target.value)}
                placeholder="catalog.search"
                autoComplete="off"
                spellCheck={false}
              />
              <button type="submit" className="aa-btn">Apply</button>
              {activeTool ? (
                <button
                  type="button"
                  className="aa-btn"
                  onClick={() => { setToolDraft(""); applyToolFilter(""); }}
                >
                  Clear: {activeTool}
                </button>
              ) : null}
            </form>
          ) : null}
          {loading && hasModel ? <p role="status" className="aa-muted-12">Refreshing — showing the last received measurements.</p> : null}
          {specResult.specError ? <InlineNotice message={`This dashboard couldn't be displayed (${specResult.specError}). Other dashboards are unaffected.`} onRetry={retry} /> : null}
          {error ? <InlineNotice message={describeError(error)} tone={error.includes("authenticated_account_required") ? "warn" : "bad"} onRetry={retry} /> : null}
          <PanelBoundary resetKey={`${key}:${useSample}:${range}:${activeTool}`}>
            {waiting ? (
              <div className="aa-loading" role="status">Loading measured analytics…</div>
            ) : unavailable ? (
              <div className="aa-empty-state" role="status">
                <div className="aa-empty-title">{error ? "Analytics unavailable" : "No analytics returned"}</div>
                <div className="aa-empty-body">{error ? "Fix the connection above, then retry." : "Try a longer range or refresh."}</div>
              </div>
            ) : (
              <DashboardView spec={spec} loading={loading && !!live && !hasModel} />
            )}
          </PanelBoundary>
        </main>
      </div>
    </div>
  );
}
