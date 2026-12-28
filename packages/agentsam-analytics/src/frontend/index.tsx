import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import { DashboardSkeleton, DashboardView, InlineNotice, PanelBoundary, tableToCsv } from "./dashboard.js";
import type { DashboardSpec } from "./dashboard-types";
import { sampleSpec, type SampleSection } from "./sample.js";
import { startAnalyticsRequest } from "./request.js";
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
  if (message.includes("authenticated_account_required") || /unauthorized|session_required|forbidden|\((401|403)\)/i.test(message)) return "Sign in to the same AgentSam account to see these numbers.";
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

type DashboardResult = { queryKey: string; requestKey: string; models: Models; error?: string };
const EMPTY_MODELS: Models = {};

export function AgentSamAnalyticsPage({ baseUrl = "", settingsHref, initialSection, navigation, accountScope, commerceHref }: {
  baseUrl?: string;
  settingsHref?: string;
  /** Current verified principal/account identity from the host. No retention without it. */
  accountScope?: string | null;
  /** Host-owned commerce analytics destination, when available. */
  commerceHref?: string;
  initialSection?: string;
  /** Optional host router; standalone consumers retain local navigation. */
  navigation?: AnalyticsDashboardNavigation;
}) {
  const [range, setRange] = useState<AgentSamAnalyticsRange>("30d");
  const [localKey, setLocalKey] = useState(() => normalizeAnalyticsDashboardSection(initialSection));
  const key = navigation?.section ?? localKey;
  const [useSample, setUseSample] = useState(false);
  const [result, setResult] = useState<DashboardResult | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [toolDraft, setToolDraft] = useState("");
  const [toolFilter, setToolFilter] = useState("");
  const [tableSelection, setTableSelection] = useState<{ key: string; id: string } | null>(null);
  const rail = useRef<HTMLElement>(null);

  useEffect(() => {
    // Keep initial deep-linked sections visible in the horizontal compact rail.
    const nav = rail.current;
    const active = nav?.querySelector<HTMLElement>('[aria-current="page"]');
    if (!nav || !active || nav.scrollWidth <= nav.clientWidth) return;
    const delta = active.getBoundingClientRect().left - nav.getBoundingClientRect().left;
    if (delta < 0) nav.scrollLeft += delta;
    else if (delta + active.offsetWidth > nav.clientWidth) nav.scrollLeft += delta + active.offsetWidth - nav.clientWidth;
  }, [key]);

  const section = ANALYTICS_DASHBOARD_SECTIONS.find((s) => s.key === key) ?? ANALYTICS_DASHBOARD_SECTIONS[0];
  const live: LiveSection | undefined = useSample ? undefined : section.live;
  const activeTool = !useSample && section.live === "tool-usage" ? toolFilter.trim() : "";

  // Only retain the last successful response during a refresh of the same
  // query AND verified host principal/account. Never cross a different range,
  // section, tool, identity, or host; a failed read also discards its snapshot.
  const queryKey = JSON.stringify([baseUrl, accountScope ?? null, live, range, activeTool]);
  const requestKey = JSON.stringify([queryKey, refresh]);
  const matching = result?.queryKey === queryKey ? result : null;
  const current = matching?.requestKey === requestKey ? matching : null;
  const retained = accountScope && live && !current && matching && !matching.error ? matching : null;
  const models = (current ?? retained)?.models ?? EMPTY_MODELS;
  const loading = !!live && !current;

  useEffect(() => {
    if (!live) {
      setResult(null);
      return;
    }
    setResult((previous) => previous?.queryKey === queryKey ? previous : null);
    return startAnalyticsRequest(
      (signal) => fetchLive(live, range, baseUrl, signal, activeTool || undefined),
      {
        success: (data) => {
          const dashboard = (data as { __healthDashboard?: AgentSamHealthDashboard })?.__healthDashboard;
          setResult({
            queryKey, requestKey,
            models: dashboard ? { "health-dashboard": dashboard } : { [live]: data },
          });
        },
        failure: (cause) => setResult({
          queryKey, requestKey, models: {}, error: cause instanceof Error ? cause.message : String(cause),
        }),
      },
    );
  }, [baseUrl, live, range, activeTool, queryKey, requestKey]);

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
  const selectedTableIndex = tableSelection?.key === key ? spec.tables.findIndex((table) => table.id === tableSelection.id) : -1;
  const activeTable = Math.max(0, selectedTableIndex);
  const exportTable = spec.tables[activeTable];
  const exportCsv = () => {
    if (exportTable) download(`analytics-${spec.id}-${exportTable.id}.csv`, tableToCsv(exportTable));
  };
  const showSamplePill = !!spec.sample;
  const applyToolFilter = (value: string) => {
    setToolFilter(value.trim());
  };

  return (
    <div className="aa-shell">
      <header className="aa-topbar">
        <h1>Platform analytics</h1>
        {showSamplePill ? <span className="aa-badge">Sample data</span> : null}
        {commerceHref ? <a className="aa-context-link" href={commerceHref}>Commerce analytics <span aria-hidden="true">↗</span></a> : null}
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
        <button type="button" className="aa-btn" onClick={exportCsv} disabled={loading || !exportTable?.rows.length}>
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
        <nav ref={rail} className="aa-rail" aria-label="Platform dashboards">
          <div className="aa-rail-label">Platform dashboards</div>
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

        <main className="aa-main" aria-busy={loading}>
          <div className="aa-title-row">
            <div>
              <h2>{spec.title || section.label}</h2>
              {spec.subtitle ? <p>{spec.subtitle}</p> : null}
            </div>
            {retained ? <div className="aa-refresh-status" role="status">Refreshing · Last successful read</div> : null}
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
          {specResult.specError ? <InlineNotice message={`This dashboard couldn't be displayed (${specResult.specError}). Other dashboards are unaffected.`} onRetry={retry} /> : null}
          {error ? <InlineNotice message={describeError(error)} tone={error.includes("authenticated_account_required") ? "warn" : "bad"} onRetry={retry} /> : null}
          <PanelBoundary resetKey={`${key}:${useSample}:${range}:${activeTool}`}>
            {waiting ? (
              <DashboardSkeleton section={section.label} />
            ) : unavailable ? (
              <div className="aa-card aa-empty-state" role="status">
                <div className="aa-empty-title">{error ? "Analytics unavailable" : "No analytics returned"}</div>
                <div className="aa-empty-body">{error ? "A successful read is required to show measured data." : "Try a longer range or refresh."}</div>
              </div>
            ) : (
              <DashboardView key={`${key}:${useSample}`} spec={spec} loading={loading && !!live && !hasModel}
                activeTable={activeTable} onActiveTable={(index) => {
                  const table = spec.tables[index];
                  if (table) setTableSelection({ key, id: table.id });
                }} />
            )}
          </PanelBoundary>
        </main>
      </div>
    </div>
  );
}
