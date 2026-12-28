import { lazy, Suspense } from "react";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, Box, Cpu, Database, GitBranch, Loader2, Network, Plug, Webhook } from "lucide-react";
import { BUILD_VIEWS, buildHref, type BuildSearch, type BuildView } from "../../../../shared/build-search.mjs";

const WorkersResourcePage = lazy(() => import("@/components/runtime/WorkersResourcePage").then((m) => ({ default: m.WorkersResourcePage })));
const CloudflareTunnelsPage = lazy(() => import("@/components/runtime/CloudflareTunnelsPage").then((m) => ({ default: m.CloudflareTunnelsPage })));
const RuntimeManagerPage = lazy(() => import("@/components/runtime/RuntimeManagerPage").then((m) => ({ default: m.RuntimeManagerPage })));
const OperationsControlPlanePage = lazy(() => import("@/components/operations/OperationsControlPlanePage").then((m) => ({ default: m.OperationsControlPlanePage })));

const icons = { workers: Box, tunnels: Network, machines: Cpu, operations: Webhook };
const rowClass = "flex min-h-10 items-center gap-2 rounded-md px-3 py-2 text-sm text-muted-foreground hover:bg-muted hover:text-foreground";
const currentClass = " bg-muted font-medium text-foreground";

type Props = {
  search: BuildSearch;
  onChange: (search: BuildSearch) => void;
};

export function BuildPage({ search, onChange }: Props) {
  const active = BUILD_VIEWS.find((view) => view.id === search.view) ?? BUILD_VIEWS[0];
  const ActiveIcon = icons[search.view];
  return (
    <section className="flex min-h-full min-w-0 flex-col bg-background text-foreground">
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 sm:px-6">
        <div className="min-w-0 flex-1">
          <h1 className="text-base font-semibold tracking-tight">Build</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">Infrastructure, execution and operational resources.</p>
        </div>
        <Link to="/admin/analytics" className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border px-3 text-xs font-medium hover:bg-muted">
          Platform analytics <ArrowUpRight className="size-3.5" aria-hidden="true" />
        </Link>
      </header>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
        <aside className="w-full shrink-0 border-b border-border bg-background p-3 lg:w-56 lg:border-b-0 lg:border-r">
          <nav className="flex flex-wrap gap-1 lg:flex-col" aria-label="Build workspace">
            <div className="w-full px-3 pb-1 pt-1 text-xs font-medium text-muted-foreground">Infrastructure</div>
            {BUILD_VIEWS.map(({ id, label }) => {
              const Icon = icons[id as BuildView];
              return (
                <Link key={id} to="/admin/build" search={{ view: id as BuildView }}
                  aria-current={search.view === id ? "page" : undefined}
                  className={rowClass + (search.view === id ? currentClass : "")}>
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  {label}
                </Link>
              );
            })}
            <div className="mt-3 w-full px-3 pb-1 pt-1 text-xs font-medium text-muted-foreground">Related workspaces</div>
            <Link to="/admin/settings/$unit" params={{ unit: "customize" }} search={{ view: "plugins", plugin: "github" }} className={rowClass}><GitBranch className="size-4" aria-hidden="true" />GitHub plugin<ArrowUpRight className="ml-auto size-3" aria-hidden="true" /></Link>
            <Link to="/admin/database" className={rowClass}><Database className="size-4" aria-hidden="true" />Databases<ArrowUpRight className="ml-auto size-3" aria-hidden="true" /></Link>
            <Link to="/admin/settings/$unit" params={{ unit: "customize" }} search={{ view: "plugins" }} className={rowClass}><Plug className="size-4" aria-hidden="true" />Provider connections<ArrowUpRight className="ml-auto size-3" aria-hidden="true" /></Link>
          </nav>
        </aside>
        <div className="min-w-0 flex-1" aria-label={active.label}>
          <div className="mx-auto flex w-full max-w-[1500px] flex-col gap-4 p-4 sm:p-6">
            {search.view === "machines" || search.view === "operations" ? <header className="flex min-w-0 items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border border-border bg-card"><ActiveIcon className="size-5" aria-hidden="true" /></div>
              <div className="min-w-0">
                <h2 className="text-lg font-semibold tracking-tight">{active.label}</h2>
                <p className="text-sm text-muted-foreground">{active.description}</p>
              </div>
            </header> : null}
            {search.result === "error" ? <div role="alert" className="rounded-lg border border-destructive/40 p-3 text-sm">Cloudflare authorization was not completed. Check the connection below or try again.</div> : null}
            {search.result === "account_selection_required" ? <div role="status" className="rounded-lg border border-border bg-card p-3 text-sm">Choose an authorized Cloudflare account to continue.</div> : null}
            <Suspense fallback={<div role="status" className="flex items-center gap-2 rounded-lg border border-border p-5 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Loading {active.label}…</div>}>
              {search.view === "workers" ? <WorkersResourcePage returnTo={buildHref("workers") + (search.worker ? "&worker=" + encodeURIComponent(search.worker) : "")} selectedWorker={search.worker} onSelectWorker={(worker) => onChange({ view: "workers", worker })} /> : null}
              {search.view === "tunnels" ? <CloudflareTunnelsPage returnTo={buildHref("tunnels") + (search.tunnel ? "&tunnel=" + encodeURIComponent(search.tunnel) : "")} selectedTunnel={search.tunnel} onSelectTunnel={(tunnel) => onChange({ view: "tunnels", tunnel })} /> : null}
              {search.view === "machines" ? <RuntimeManagerPage embedded returnTo={buildHref("machines")} /> : null}
              {search.view === "operations" ? <OperationsControlPlanePage section={search.section ?? "webhooks"} onSectionChange={(section) => onChange({ view: "operations", section })} returnTo={buildHref("operations") + "&section=email"} /> : null}
            </Suspense>
          </div>
        </div>
      </div>
    </section>
  );
}
