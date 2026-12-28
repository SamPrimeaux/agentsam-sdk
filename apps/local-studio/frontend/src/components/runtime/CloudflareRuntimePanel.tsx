import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity, AlertTriangle, Box, Database, History, Loader2, Plug, RefreshCw, Search,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  selectLocalStudioCloudflareAccount,
  startLocalStudioProviderConnection,
} from "@/lib/connections/client";
import {
  containerStateLabel,
  formatBytes,
  formatCount,
  formatMicroseconds,
  invocationStatusLabel,
  invocationTypeLabel,
  loadCloudflareRuntime,
  type CloudflareRange,
  type CloudflareRepair,
  type CloudflareRuntime,
} from "@/lib/runtime-cloudflare";

const when = (value: string | null | undefined) => (value ? new Date(value).toLocaleString() : null);

/**
 * Cloudflare as one provider with two modes: Sandbox is the agent-facing
 * environment, Containers are the Linux machines underneath. This panel is
 * the monitor for both — container applications/instances, Durable Object
 * namespaces/objects, metrics, deployments, observability, and usage —
 * read through the account's own Cloudflare authorization.
 *
 * No dead ends: any section that cannot load carries a repair action
 * (connect, add a named permission, choose an account, retry) rendered as
 * a modal with one click to fix it.
 */
export function CloudflareRuntimePanel({ returnTo = "/admin/settings/runtime" }: { returnTo?: string } = {}) {
  const [range, setRange] = useState<CloudflareRange>("24h");
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<CloudflareRuntime | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [repair, setRepair] = useState<CloudflareRepair | null>(null);
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [view, setView] = useState<"containers" | "namespaces" | "metrics" | "deployments" | "issues">("containers");

  const refresh = useCallback(() => { setRevision((value) => value + 1); }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    setLoading(true);
    setError(null);
    setData(null);
    const timeout = setTimeout(() => {
      if (!active) return;
      active = false;
      controller.abort();
      setError("Cloudflare runtime did not respond in time. Try again.");
      setLoading(false);
    }, 30_000);
    void loadCloudflareRuntime(range, controller.signal)
      .then((next) => { if (active) setData(next); })
      .catch((caught) => { if (active) setError(caught instanceof Error ? caught.message : "Cloudflare runtime could not be loaded."); })
      .finally(() => {
        clearTimeout(timeout);
        if (active) setLoading(false);
      });
    return () => {
      active = false;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [range, revision]);

  const sections = data?.sections;
  const namespaceName = useMemo(() => {
    const map = new Map<string, { name: string; className: string | null; script: string | null; sqlite: boolean }>();
    if (sections?.durable_objects.state === "ready") {
      for (const row of sections.durable_objects.namespaces) {
        map.set(row.id, { name: row.name, className: row.class_name, script: row.script, sqlite: row.sqlite });
      }
    }
    return map;
  }, [sections]);

  const needle = query.trim().toLowerCase();
  const matches = (values: (string | null | undefined)[]) =>
    !needle || values.filter(Boolean).join(" ").toLowerCase().includes(needle);

  return (
    <section id="cloudflare-runtime" className="w-full min-w-0 rounded-xl border border-border bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_18rem]">
          <h2 className="text-base font-semibold">Cloudflare</h2>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">Container applications, Durable Objects, deployments and observability.</p>
          {data?.account ? <p className="mt-1 [overflow-wrap:anywhere] text-xs text-muted-foreground">Account: {data.account.label}</p> : null}
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <div className="flex min-w-0 rounded-md border border-border" role="group" aria-label="Metrics range">
            {(["24h", "7d", "30d"] as CloudflareRange[]).map((value) => (
              <button
                key={value}
                type="button"
                aria-pressed={range === value}
                className={`min-h-9 px-3 text-xs font-medium ${range === value ? "bg-muted" : "hover:bg-muted/50"}`}
                onClick={() => { if (value !== range) { setData(null); setLoading(true); setRange(value); } }}
              >
                {value === "24h" ? "24 hours" : value === "7d" ? "7 days" : "30 days"}
              </button>
            ))}
          </div>
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void refresh()}>
            {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
          </Button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="mt-3 grid gap-2 rounded-lg border border-destructive/40 p-3 text-xs leading-5">
          <p>{error}</p>
          <div><Button type="button" size="sm" variant="outline" onClick={() => void refresh()}>Try again</Button></div>
        </div>
      ) : loading && !data ? (
        <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Loading your Cloudflare containers, Durable Objects, and metrics…
        </p>
      ) : data && sections ? (
        <div className="mt-4 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
          {data.connection.state === "repair" ? (
            <RepairCard repair={data.connection.repair} onRepair={setRepair} prominent />
          ) : (
            <>
              <nav aria-label="Cloudflare resources" className="flex min-w-0 flex-wrap gap-1 rounded-lg border border-border bg-background p-1">
                {([
                  ["containers", "Containers"],
                  ["namespaces", "Durable Objects"],
                  ["metrics", "Metrics"],
                  ["deployments", "Deployments"],
                  ["issues", "Observability"],
                ] as const).map(([id, label]) => (
                  <button
                    type="button"
                    key={id}
                    aria-pressed={view === id}
                    className={`min-h-9 rounded-md px-3 text-sm font-medium ${view === id ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"}`}
                    onClick={() => { setView(id); setExpanded(null); setQuery(""); }}
                  >{label}</button>
                ))}
              </nav>
              <label className="relative block min-w-0">
                <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                <input
                  className="min-h-11 w-full min-w-0 rounded-md border border-border bg-background pl-9 pr-3 text-sm"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Filter resources in this view…"
                  aria-label="Search Cloudflare runtime"
                  autoComplete="off"
                  spellCheck={false}
                />
              </label>

              {view === "metrics" ? <Section title="Durable Object metrics" icon={Activity}>
                {sections.metrics.state === "repair" ? (
                  <RepairCard repair={sections.metrics.repair} onRepair={setRepair} />
                ) : (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                    <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
                      <Metric label="Requests" value={formatCount(sections.metrics.totals.requests)} />
                      <Metric label="Errors" value={formatCount(sections.metrics.totals.errors)} />
                      <Metric label="Storage operations" value={formatCount(sections.metrics.totals.storage_operations)} />
                      <Metric label="Wall time" value={formatMicroseconds(sections.metrics.totals.wall_time_us)} />
                      <Metric label="Billable duration" value={`${sections.metrics.totals.billable_duration_gb_s.toFixed(1)} GB-s`} />
                      <Metric label="CPU time" value={formatMicroseconds(sections.metrics.totals.cpu_time_us)} />
                    </dl>
                    {sections.metrics.namespaces.filter((row) =>
                      matches([namespaceName.get(row.namespace_id)?.name, namespaceName.get(row.namespace_id)?.className, row.script, ...row.instances.map((item) => item.name)]),
                    ).map((row) => {
                      const meta = namespaceName.get(row.namespace_id);
                      const key = `metrics:${row.namespace_id}`;
                      return (
                        <div key={key} className="min-w-0 rounded-lg border border-border">
                          <button
                            type="button"
                            className="flex w-full min-w-0 flex-wrap items-start gap-3 p-3 text-left hover:bg-muted/50"
                            aria-expanded={expanded === key}
                            onClick={() => setExpanded((value) => (value === key ? null : key))}
                          >
                            <span className="min-w-0 flex-[1_1_12rem]">
                              <span className="block [overflow-wrap:anywhere] text-sm font-medium">{meta?.className || meta?.name || row.script || row.namespace_id.slice(0, 12)}</span>
                              <span className="mt-0.5 block [overflow-wrap:anywhere] text-xs text-muted-foreground">
                                {meta?.name || row.script || ""}{meta?.sqlite ? " · SQLite storage" : ""}
                              </span>
                            </span>
                            <span className="text-xs text-muted-foreground">
                              {formatCount(row.requests)} requests · {formatCount(row.errors)} errors
                            </span>
                          </button>
                          {expanded === key ? (
                            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-t border-border p-3 text-xs leading-5">
                              <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
                                <Metric label="Storage operations" value={formatCount(row.storage_operations)} detail={`${formatCount(row.rows_read)} read · ${formatCount(row.rows_written)} written · ${formatCount(row.storage_deletes)} deleted`} />
                                <Metric label="Wall time" value={formatMicroseconds(row.wall_time_us)} />
                                <Metric label="Billable duration" value={`${row.billable_duration_gb_s.toFixed(1)} GB-s`} />
                                <Metric label="Active time" value={formatMicroseconds(row.active_time_us)} />
                                <Metric label="Memory (p50 / p95)" value={`${formatBytes(row.memory_p50_bytes)} / ${formatBytes(row.memory_p95_bytes)}`} />
                                <Metric label="Stored data" value={formatBytes(row.stored_bytes)} />
                                <Metric label="Subrequests" value={formatCount(row.subrequests)} />
                                <Metric label="Response size" value={formatBytes(row.response_body_bytes)} />
                              </dl>
                              <Breakdown title="By invocation type" rows={Object.entries(row.by_type).map(([k, v]) => [invocationTypeLabel(k), v])} />
                              <Breakdown title="By outcome" rows={Object.entries(row.by_status).map(([k, v]) => [invocationStatusLabel(k), v])} />
                              {row.instances.length ? (
                                <div>
                                  <p className="font-medium">Instances</p>
                                  <ul className="mt-1 grid gap-1">
                                    {row.instances.map((instance) => (
                                      <li key={instance.name} className="flex flex-wrap gap-2 rounded-md bg-muted/50 px-3 py-2">
                                        <span className="min-w-0 flex-1 break-all font-medium">{instance.name}</span>
                                        <span className="text-muted-foreground">
                                          {formatCount(instance.requests)} requests · {formatCount(instance.errors)} errors · {formatMicroseconds(instance.wall_time_us)} wall
                                        </span>
                                      </li>
                                    ))}
                                  </ul>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      );
                    })}
                    {needle && sections.metrics.namespaces.length > 0 && !sections.metrics.namespaces.some((row) => matches([namespaceName.get(row.namespace_id)?.name, namespaceName.get(row.namespace_id)?.className, row.script, ...row.instances.map((item) => item.name)])) ? <NoMatches /> : null}
                    {sections.metrics.namespaces.length === 0 ? (
                      <EmptyAction
                        text={`No Durable Object activity in the last ${range === "24h" ? "24 hours" : range === "7d" ? "7 days" : "30 days"}. Activity appears here as soon as your Workers run.`}
                        onRefresh={() => void refresh()}
                      />
                    ) : null}
                  </div>
                )}
              </Section> : null}

              {view === "containers" ? <Section title="Container applications & instances" icon={Box}>
                {sections.containers.state === "repair" ? (
                  <RepairCard repair={sections.containers.repair} onRepair={setRepair} />
                ) : sections.containers.applications.length === 0 ? (
                  <EmptyAction
                    text="No container applications on this Cloudflare account yet. Deploy a Worker with containers or a Sandbox environment to this account and it appears here automatically."
                    onRefresh={() => void refresh()}
                  />
                ) : (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
                    {sections.containers.applications
                      .filter((app) => matches([app.name, app.image, app.id, ...app.instances.map((item) => item.name)]))
                      .map((app) => {
                        const key = `app:${app.id}`;
                        const running = app.instances.filter((item) => item.state === "running").length;
                        return (
                          <div key={key} className="min-w-0 rounded-lg border border-border">
                            <button
                              type="button"
                              className="flex w-full min-w-0 flex-wrap items-start gap-3 p-3 text-left hover:bg-muted/50"
                              aria-expanded={expanded === key}
                              onClick={() => setExpanded((value) => (value === key ? null : key))}
                            >
                              <span className="min-w-0 flex-[1_1_12rem]">
                                <span className="block [overflow-wrap:anywhere] text-sm font-medium">{app.name}</span>
                                <span className="mt-0.5 block [overflow-wrap:anywhere] text-xs text-muted-foreground">
                                  {app.sandbox ? "Sandbox environment · " : "Container application · "}
                                  {app.image?.split("@")[0] || "Image not reported"}
                                </span>
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {running} running{app.max_instances ? ` · max ${app.max_instances}` : ""}
                                {app.logs_enabled ? " · logs on" : app.logs_enabled === false ? " · logs off" : ""}
                              </span>
                            </button>
                            {expanded === key ? (
                              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 border-t border-border p-3 text-xs leading-5">
                                <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,10rem),1fr))] gap-2">
                                  <Metric label="Size" value={`${app.vcpu ?? "—"} vCPU · ${app.memory || "—"}`} detail={app.disk ? `${app.disk} disk` : undefined} />
                                  <Metric label="Version" value={app.version != null ? String(app.version) : "—"} />
                                  <Metric label="Updated" value={when(app.updated_at) || "—"} />
                                  <Metric label="SSH" value={app.ssh_enabled ? "Enabled" : "Not enabled"} />
                                </dl>
                                {app.image ? <div className="min-w-0 [overflow-wrap:anywhere]"><p className="font-medium">Container image</p><code className="mt-1 block min-w-0 select-all rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">{app.image}</code></div> : null}
                                {app.instances_repair ? (
                                  <RepairCard repair={app.instances_repair} onRepair={setRepair} />
                                ) : app.instances.length === 0 ? (
                                  <p className="text-muted-foreground">
                                    No instances right now. Instances start when the application receives work and sleep when idle.
                                  </p>
                                ) : (
                                  <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                                    {app.instances.map((instance) => (
                                      <li key={instance.id} className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-3 py-2">
                                        <span className={`size-1.5 shrink-0 rounded-full ${instance.state === "running" ? "bg-emerald-500" : instance.state === "failed" || instance.state === "error" ? "bg-destructive" : "bg-muted-foreground/50"}`} />
                                        <span className="font-medium">{containerStateLabel(instance.state)}</span>
                                        <span className="min-w-0 flex-1 break-all text-muted-foreground">
                                          {instance.name || instance.id.slice(0, 12)}
                                          {instance.location ? ` · ${instance.location}` : ""}
                                          {instance.exit_code != null && instance.state !== "running" ? ` · exit ${instance.exit_code}` : ""}
                                        </span>
                                        {when(instance.state_updated_at) ? <span className="text-muted-foreground">{when(instance.state_updated_at)}</span> : null}
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    {needle && !sections.containers.applications.some((app) => matches([app.name, app.image, app.id, ...app.instances.map((item) => item.name)])) ? <NoMatches /> : null}
                    {sections.containers.truncated ? (
                      <p className="text-xs text-muted-foreground">Showing the first {sections.containers.applications.length} applications; search narrows this list.</p>
                    ) : null}
                  </div>
                )}
                {sections.usage.state === "repair" ? (
                  <div className="mt-2"><RepairCard repair={sections.usage.repair} onRepair={setRepair} /></div>
                ) : sections.usage.usage ? (
                  <p className="mt-2 text-xs text-muted-foreground">
                    Account usage now: {formatCount(sections.usage.usage.instances)} instance(s) ·{" "}
                    {sections.usage.usage.vcpus ?? "—"} vCPU · {formatCount(sections.usage.usage.memory_mib)} MiB memory ·{" "}
                    {formatCount(sections.usage.usage.disk_mb)} MB disk.
                  </p>
                ) : null}
              </Section> : null}

              {view === "namespaces" ? <Section title="Durable Objects" icon={Database}>
                {sections.durable_objects.state === "repair" ? (
                  <RepairCard repair={sections.durable_objects.repair} onRepair={setRepair} />
                ) : sections.durable_objects.namespaces.length === 0 ? (
                  <EmptyAction
                    text="No Durable Object namespaces on this account yet. They appear here when a Worker with Durable Objects is deployed."
                    onRefresh={() => void refresh()}
                  />
                ) : (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
                    {sections.durable_objects.namespaces
                      .filter((row) => matches([row.name, row.class_name, row.script, row.id]))
                      .map((row) => {
                        const key = `ns:${row.id}`;
                        return (
                          <div key={key} className="min-w-0 rounded-lg border border-border">
                            <button
                              type="button"
                              className="flex w-full min-w-0 flex-wrap items-start gap-3 p-3 text-left hover:bg-muted/50"
                              aria-expanded={expanded === key}
                              onClick={() => setExpanded((value) => (value === key ? null : key))}
                            >
                              <span className="min-w-0 flex-[1_1_12rem]">
                                <span className="block [overflow-wrap:anywhere] text-sm font-medium">{row.class_name || row.name}</span>
                                <span className="mt-0.5 block [overflow-wrap:anywhere] text-xs text-muted-foreground">
                                  {row.name}{row.script ? ` · Worker ${row.script}` : ""}{row.sqlite ? " · SQLite storage (SQL / Data Studio)" : " · key-value storage"}
                                </span>
                              </span>
                              <span className="text-xs text-muted-foreground">
                                {row.objects ? `${row.objects.length} object(s)` : ""}
                              </span>
                            </button>
                            {expanded === key ? (
                              <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-t border-border p-3 text-xs leading-5">
                                <p className="break-all text-muted-foreground">Namespace ID {row.id}</p>
                                {row.objects_repair ? (
                                  <RepairCard repair={row.objects_repair} onRepair={setRepair} />
                                ) : row.objects ? (
                                  row.objects.length ? (
                                    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                                      {row.objects.map((object) => (
                                        <li key={object.id} className="flex flex-wrap gap-2 rounded-md bg-muted/50 px-3 py-2">
                                          <span className="min-w-0 flex-1 break-all font-medium">{object.id}</span>
                                          <span className="text-muted-foreground">{object.has_stored_data ? "Has stored data" : "No stored data"}</span>
                                        </li>
                                      ))}
                                    </ul>
                                  ) : <p className="text-muted-foreground">No objects stored yet.</p>
                                ) : (
                                  <p className="text-muted-foreground">
                                    Objects list here once this namespace has activity in the selected range.
                                  </p>
                                )}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    {needle && !sections.durable_objects.namespaces.some((row) => matches([row.name, row.class_name, row.script, row.id])) ? <NoMatches /> : null}
                  </div>
                )}
              </Section> : null}

              {view === "deployments" ? <Section title="Deployments & version history" icon={History}>
                {sections.deployments.state === "repair" ? (
                  <RepairCard repair={sections.deployments.repair} onRepair={setRepair} />
                ) : sections.deployments.scripts.length === 0 ? (
                  <EmptyAction
                    text="No active Workers to show deployments for in this range. Deployments appear here for the Workers behind your containers and Durable Objects."
                    onRefresh={() => void refresh()}
                  />
                ) : (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
                    {sections.deployments.scripts.filter((row) => matches([row.script, ...row.deployments.flatMap((deployment) => [deployment.id, deployment.message, deployment.source])])).map((row) => (
                      <div key={row.script} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                        <p className="[overflow-wrap:anywhere] text-xs font-medium">{row.script}</p>
                        {row.repair ? <RepairCard repair={row.repair} onRepair={setRepair} /> : (
                          <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                            {row.deployments.map((deployment) => (
                              <li key={deployment.id} className="flex flex-wrap gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
                                <span className="min-w-0 flex-[1_1_12rem]">
                                  <span className="font-medium">
                                    {deployment.versions.map((version) => `${version.version_id.slice(0, 8)}${version.percentage != null ? ` · ${version.percentage}%` : ""}`).join(", ") || deployment.id.slice(0, 8)}
                                  </span>
                                  <span className="block truncate text-muted-foreground">
                                    {[deployment.message, deployment.source, deployment.triggered_by, deployment.author_email].filter(Boolean).join(" · ")}
                                  </span>
                                </span>
                                <span className="text-muted-foreground">{when(deployment.created_on) || ""}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    ))}
                    {needle && !sections.deployments.scripts.some((row) => matches([row.script, ...row.deployments.flatMap((deployment) => [deployment.id, deployment.message, deployment.source])])) ? <NoMatches /> : null}
                  </div>
                )}
              </Section> : null}

              {view === "issues" ? <Section title="Observability" icon={AlertTriangle}>
                {sections.observability.state === "repair" ? (
                  <RepairCard repair={sections.observability.repair} onRepair={setRepair} />
                ) : sections.observability.issues.length === 0 ? (
                  <EmptyAction
                    text="No Worker issues reported. Observability is connected; new errors and exceptions will show up here with counts and last-seen times."
                    onRefresh={() => void refresh()}
                  />
                ) : (
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
                    <p className="text-xs text-muted-foreground">
                      {sections.observability.active} active issue(s) across your Workers.
                    </p>
                    <ul className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
                      {sections.observability.issues
                        .filter((issue) => matches([issue.service, issue.title, issue.type, issue.status]))
                        .map((issue) => (
                          <li key={issue.id} className="flex flex-wrap gap-2 rounded-md bg-muted/50 px-3 py-2 text-xs">
                            <span className="min-w-0 flex-[1_1_12rem]">
                              <span className="block truncate font-medium">{issue.title}</span>
                              <span className="block truncate text-muted-foreground">
                                {[issue.service, issue.type, issue.status].filter(Boolean).join(" · ")}
                                {issue.count != null ? ` · ${formatCount(issue.count)} time(s)` : ""}
                              </span>
                            </span>
                            <span className="text-muted-foreground">
                              {when(issue.last_observed) ? `Last seen ${when(issue.last_observed)}` : ""}
                            </span>
                          </li>
                        ))}
                    </ul>
                    {needle && !sections.observability.issues.some((issue) => matches([issue.service, issue.title, issue.type, issue.status])) ? <NoMatches /> : null}
                  </div>
                )}
              </Section> : null}
            </>
          )}
        </div>
      ) : null}

      <RepairModal
        repair={repair}
        returnTo={returnTo}
        onClose={() => setRepair(null)}
        onDone={() => { setRepair(null); void refresh(); }}
      />
    </section>
  );
}

function Section({ title, icon: Icon, children }: { title: string; icon: typeof Activity; children: React.ReactNode }) {
  return (
    <section className="min-w-0 [overflow-wrap:anywhere]" aria-label={title}>
      <h3 className="mb-3 flex items-center gap-2 text-sm font-semibold">
        <Icon className="size-3.5" /> {title}
      </h3>
      {children}
    </section>
  );
}

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 rounded-md bg-muted/50 px-3 py-2 [overflow-wrap:anywhere]">
      <dt className="text-[11px] text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-base font-semibold tabular-nums">{value}</dd>
      {detail ? <dd className="text-[11px] text-muted-foreground">{detail}</dd> : null}
    </div>
  );
}

function Breakdown({ title, rows }: { title: string; rows: [string, number][] }) {
  if (!rows.length) return null;
  return (
    <div>
      <p className="font-medium">{title}</p>
      <ul className="mt-1 flex flex-wrap gap-1">
        {rows.sort((a, b) => b[1] - a[1]).map(([label, value]) => (
          <li key={label} className="rounded-md border border-border px-2 py-1">
            {label}: <span className="font-medium">{formatCount(value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NoMatches() { return <p role="status" className="rounded-lg border border-border p-4 text-sm text-muted-foreground">No resources match this filter.</p>; }

function EmptyAction({ text, onRefresh }: { text: string; onRefresh: () => void }) {
  return (
    <div className="grid gap-2 rounded-lg border border-border p-3 text-xs leading-5">
      <p className="text-muted-foreground">{text}</p>
      <div>
        <Button type="button" size="sm" variant="outline" onClick={onRefresh}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </div>
    </div>
  );
}

function RepairCard({ repair, onRepair, prominent = false }: {
  repair: CloudflareRepair;
  onRepair: (repair: CloudflareRepair) => void;
  prominent?: boolean;
}) {
  return (
    <div className={`grid gap-2 rounded-lg border p-3 text-xs leading-5 ${prominent ? "border-primary/40" : "border-border"}`}>
      <p className="font-medium">{repair.title}</p>
      <p className="text-muted-foreground">{repair.description}</p>
      <div>
        <Button type="button" size="sm" onClick={() => onRepair(repair)}>
          <Plug className="size-3.5" /> {repair.action_label}
        </Button>
      </div>
    </div>
  );
}

/** One modal for every fixable state: connect, add permission, choose account, retry. */
function RepairModal({ repair, returnTo, onClose, onDone }: {
  repair: CloudflareRepair | null;
  returnTo: string;
  onClose: () => void;
  onDone: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { setBusy(null); setError(null); }, [repair]);

  if (!repair) return null;

  const connect = async () => {
    setBusy("connect");
    setError(null);
    try {
      await startLocalStudioProviderConnection("cloudflare", {
        capabilities: repair.capabilities,
        returnTo,
      });
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start the Cloudflare connection. Try again.");
      setBusy(null);
    }
  };

  const choose = async (accountId: string) => {
    setBusy(accountId);
    setError(null);
    try {
      await selectLocalStudioCloudflareAccount(accountId);
      onDone();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not select that account. Try again.");
      setBusy(null);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogTitle>{repair.title}</DialogTitle>
        <DialogDescription>{repair.description}</DialogDescription>
        {error ? <p role="alert" className="text-xs text-destructive">{error}</p> : null}
        {repair.kind === "choose_account" ? (
          <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2">
            {(repair.accounts || []).map((account) => (
              <Button
                key={account.id}
                type="button"
                variant="outline"
                disabled={busy != null}
                onClick={() => void choose(account.id)}
              >
                {busy === account.id ? <Loader2 className="size-4 animate-spin" /> : null}
                {account.label}
              </Button>
            ))}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              disabled={busy != null}
              onClick={() => { if (repair.kind === "retry") onDone(); else void connect(); }}
            >
              {busy ? <Loader2 className="size-4 animate-spin" /> : <Plug className="size-3.5" />}
              {repair.action_label}
            </Button>
            <DialogClose asChild>
              <Button type="button" variant="ghost">Not now</Button>
            </DialogClose>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
