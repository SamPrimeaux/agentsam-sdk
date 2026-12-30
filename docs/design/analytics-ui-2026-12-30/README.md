# Analytics UI reference and sprint spec (2026-12-30)

Source: owner screenshots of Local Studio, 1920px desktop, dark theme.
Copies are cropped of browser chrome and the account block is masked.

## Target

One analytics shell in Studio, the platform one (`02-platform-overview.png`), with path URLs.

| URL | Content |
|---|---|
| `/admin/analytics/overview` | Canonical landing page |
| `/admin/analytics/{usage,tools,performance,health,scores,finance,security}` | One path per section |
| `/admin/analytics`, `?section=x` | Redirect to the path above |

- Sidebar: parent "Analytics" opens `overview`; drop the "Platform analytics" child (it would repeat the parent).
- Commerce data stays separate (see `docs/architecture/DUAL_ANALYTICS_PRODUCT.md`) but renders inside this shell.
  The standalone ecommerce install keeps its own "Commerce analytics" console.

## Where the change lands
- `apps/local-studio/frontend/src/components/analytics/StudioAnalyticsPage.tsx`: query links to path links.
- `apps/local-studio/frontend/src/routes/(apps)/admin/analytics/`: add usage, tools, performance, scores.
- `apps/local-studio/frontend/public/admin/host-config.js`: stop sending `/admin/analytics/*` to the commerce app.
- `apps/local-studio/scripts/studio-navigation.mjs`: sidebar.
- Tests: `packaged-console-mount.test.mjs`, `studio-navigation.test.mjs`, ecommerce `commerce-analytics-navigation.test.mjs`.

## Finance (canonical `/admin/analytics/finance`)
Base on `03-platform-finance.png`; take the content of `05-commerce-finance.png`.
- All eight metrics, including transaction count and average sale.
- Connected sources as their own panel.
- A trend chart for usage cost.
- Friendly source names, never table names.
- Empty state: compact, one line per card, with the action that would fill it.

## Health
`06-health-blank.png`: the page renders nothing. Cause not yet found.
The worker already has an aggregated read model at `/api/analytics/health-dashboard`.

## Data accuracy bugs
| Bug | Evidence |
|---|---|
| Overview cost is $0.0000 while Finance shows $0.5002 | Overview never reads `agentsam_usage_events` (`packages/agentsam-analytics/src/server/index.ts`) |
| Usage cost is labelled as coming from the tool log | Value adds tool log and model usage (`packages/financial-analytics/src/server/index.ts`) |
| "AgentSam tool usage" record count ignores model calls | Same file |
| Timeline skips empty days (Dec 19 sits next to Dec 25) | Queries group by day with no zero fill |
| Operation reads `runtime.runtime.verify` | Domain is prefixed onto an operation that already has it |

## Visual rules
- Colors come only from theme tokens (`packages/agentsam-analytics/src/frontend/theme.css` and the active theme).
- Measured at 1920px: sidebar about 263px, dashboard rail about 220px, four KPI cards about 130px tall with about 12px gaps.
- Header order: range, Refresh, Export, sample toggle, Settings.
- One currency format (`$`, not `US$`) and local time (not raw ISO or DD/MM).
- No developer wording, no "coming soon" panels.
- One AgentSam icon per sidebar row (the Apps list currently shows two).

## Patterns worth borrowing from the OpenAI console (described, not copied)
- Section list with a filter panel under it: source, project, key, model.
- Date range with previous/next arrows and Auto / 1d / 1h grouping.
- Compare mode: two sections side by side, each with a section picker.
- Overview tiles with sparklines, plus a spend-limit bar.
- Sections for rate limits, API errors, prompt caching and service health.
- Empty charts still draw their axes.
