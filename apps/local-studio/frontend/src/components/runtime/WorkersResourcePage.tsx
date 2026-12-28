import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Cloud, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { selectLocalStudioCloudflareAccount, startLocalStudioProviderConnection } from "@/lib/connections/client";
import { formatCount, loadCloudflareWorkers, type CloudflareRepair, type CloudflareWorkerDetail, type CloudflareWorkers } from "@/lib/runtime-cloudflare";

const cell = "px-3 py-3 align-top text-sm";
const heading = "px-3 py-2 text-left text-xs font-medium text-muted-foreground";
const card = "rounded-xl border border-border bg-card";
const timestamp = (value: string | null | undefined) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString() : "Not reported";
const flag = (value: boolean | null) => value == null ? "Not reported" : value ? "Enabled" : "Disabled";

type Props = {
  selectedWorker?: string;
  onSelectWorker?: (id: string | undefined) => void;
  returnTo?: string;
};

type LoadState = { key: string; data?: CloudflareWorkers; error?: string };

export function WorkersResourcePage({
  selectedWorker, onSelectWorker, returnTo = "/admin/build?view=workers",
}: Props) {
  const [localWorker, setLocalWorker] = useState<string>();
  const worker = onSelectWorker ? selectedWorker : localWorker;
  const selectWorker = onSelectWorker ?? setLocalWorker;
  const [page, setPage] = useState(1);
  const [query, setQuery] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);
  const [result, setResult] = useState<LoadState | null>(null);
  const key = JSON.stringify([worker ?? null, page, refreshVersion]);
  const data = result?.key === key ? result.data : undefined;
  const error = result?.key === key ? result.error : undefined;
  const loading = !data && !error;
  const refresh = () => setRefreshVersion((value) => value + 1);

  useEffect(() => {
    const controller = new AbortController();
    let settled = false;
    const timeout = setTimeout(() => {
      if (settled) return;
      settled = true;
      controller.abort();
      setResult({ key, error: "Cloudflare did not respond in time. Try again." });
    }, 45_000);
    loadCloudflareWorkers(worker ? { worker } : { page }, controller.signal)
      .then((next) => { if (!settled) { settled = true; setResult({ key, data: next }); } })
      .catch((caught) => {
        if (!settled) {
          settled = true;
          setResult({ key, error: caught instanceof Error ? caught.message : "Unable to load Workers. Try again." });
        }
      })
      .finally(() => clearTimeout(timeout));
    return () => {
      settled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, [key, page, worker]);

  const inventory = data?.inventory?.state === "ready" ? data.inventory : null;
  const items = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (inventory?.items ?? []).filter((item) => !needle || item.name.toLowerCase().includes(needle));
  }, [inventory, query]);
  const repairDone = (accountChanged: boolean) => {
    if (accountChanged) { setPage(1); selectWorker(undefined); }
    refresh();
  };
  const repair = (action: CloudflareRepair) => <RepairAction repair={action} returnTo={returnTo} onDone={repairDone} />;

  return (
    <section className="mx-auto grid w-full max-w-6xl gap-5" aria-label="Cloudflare Workers">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          {worker ? <Button type="button" variant="ghost" size="sm" onClick={() => selectWorker(undefined)}><ArrowLeft className="size-4" /> All Workers</Button> : null}
          <h2 className="flex items-center gap-2 text-lg font-semibold"><Cloud className="size-5" /> Workers</h2>
          <p className="mt-1 text-sm text-muted-foreground">Inspect deployments and reported issues for Workers in your connected Cloudflare account.</p>
          {data?.account ? <p className="mt-2 text-xs text-muted-foreground">Cloudflare account: {data.account.label} · Checked {new Date(data.checked_at * 1000).toLocaleString()}</p> : null}
        </div>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={refresh}><RefreshCw className="size-4" /> Refresh</Button>
      </header>
      {loading ? <div className={card + " p-5 text-sm text-muted-foreground"} role="status">Loading {worker ? "Worker detail" : "Worker inventory"}…</div>
        : error ? <div className={card + " grid gap-3 p-5"} role="alert"><p>{error}</p><div><Button type="button" variant="outline" onClick={refresh}>Try again</Button></div></div>
          : data?.connection.state === "repair" ? repair(data.connection.repair)
            : worker ? data?.detail?.state === "repair" ? repair(data.detail.repair)
              : data?.detail?.state === "missing" ? <div className={card + " p-5"} role="status">This Worker was not found in your connected account. Return to the inventory or refresh.</div>
                : data?.detail?.state === "ready" ? <WorkerDetail detail={data.detail} repair={repair} /> : null
              : data?.inventory?.state === "repair" ? repair(data.inventory.repair)
                : inventory ? (
                  <section className={card + " min-w-0"}>
                    <div className="flex flex-wrap items-center justify-between gap-3 p-4">
                      <div>
                        <h3 className="font-semibold">Worker inventory</h3>
                        <p className="text-xs text-muted-foreground">{inventory.total == null ? "Total not reported by Cloudflare" : formatCount(inventory.total) + " Workers"} · Page {inventory.page}</p>
                      </div>
                      <label className="relative min-w-0">
                        <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
                        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter this page" aria-label="Filter Workers on this page" className="h-9 w-full rounded-md border border-border bg-background pl-9 pr-3 text-sm sm:w-56" />
                      </label>
                    </div>
                    {items.length ? (
                      <div className="overflow-x-auto">
                        <table className="w-full min-w-[610px] border-t border-border">
                          <thead className="bg-muted/30"><tr><th scope="col" className={heading}>Worker</th><th scope="col" className={heading}>Latest deployment</th><th scope="col" className={heading}>Observability</th><th scope="col" className={heading}>Action</th></tr></thead>
                          <tbody>{items.map((item) => <tr key={item.id} className="border-t border-border">
                            <td className={cell}><p className="font-medium">{item.name}</p><p className="mt-1 break-all text-xs text-muted-foreground">{item.id}</p></td>
                            <td className={cell}>{timestamp(item.deployed_on)}</td>
                            <td className={cell}>{flag(item.observability_enabled)}</td>
                            <td className={cell}><Button type="button" variant="outline" size="sm" onClick={() => selectWorker(item.id)}>Inspect<span className="sr-only"> {item.name}</span><ChevronRight className="size-4" /></Button></td>
                          </tr>)}</tbody>
                        </table>
                      </div>
                    ) : <div role="status" className="border-t border-border p-6 text-sm text-muted-foreground">{query.trim() ? "No Workers on this page match your filter." : "No Workers were returned on this page."}</div>}
                    <div className="flex flex-wrap justify-between gap-2 border-t border-border p-3">
                      <p className="text-xs text-muted-foreground">Showing {items.length} of {inventory.items.length} returned on this page.{inventory.limit_reached ? " Inventory page limit reached." : ""}</p>
                      <div className="flex gap-2">
                        <Button type="button" variant="outline" size="sm" disabled={page <= 1} onClick={() => { setQuery(""); setPage((value) => value - 1); }}><ChevronLeft className="size-4" /> Previous</Button>
                        <Button type="button" variant="outline" size="sm" disabled={!inventory.has_next} onClick={() => { setQuery(""); setPage((value) => value + 1); }}>Next <ChevronRight className="size-4" /></Button>
                      </div>
                    </div>
                  </section>
                ) : null}
    </section>
  );
}

function RepairAction({ repair, returnTo, onDone }: { repair: CloudflareRepair; returnTo: string; onDone: (accountChanged: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const execute = async (accountId?: string) => {
    setBusy(true); setError(undefined);
    try {
      if (repair.kind === "retry") onDone(false);
      else if (repair.kind === "choose_account" && accountId) {
        await selectLocalStudioCloudflareAccount(accountId);
        onDone(true);
      } else if (repair.kind === "connect" || repair.kind === "add_permission") {
        const outcome = await startLocalStudioProviderConnection("cloudflare", { capabilities: repair.capabilities, returnTo });
        if (outcome.already_authorized) onDone(false);
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Couldn't repair the Cloudflare connection. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return <div className={card + " grid gap-3 p-4"} role="status">
    <p className="font-semibold">{repair.title}</p>
    <p className="text-sm text-muted-foreground">{repair.description}</p>
    {error ? <p role="alert" className="text-sm text-destructive">{error}</p> : null}
    <div className="flex flex-wrap gap-2">
      {repair.kind === "choose_account" ? repair.accounts?.length
        ? repair.accounts.map((account) => <Button key={account.id} type="button" size="sm" disabled={busy} onClick={() => void execute(account.id)}>{account.label}</Button>)
        : <Button type="button" size="sm" onClick={() => onDone(false)}>Refresh authorized accounts</Button>
        : <Button type="button" size="sm" disabled={busy} onClick={() => void execute()}>{busy ? "Working…" : repair.action_label}</Button>}
    </div>
  </div>;
}

function WorkerDetail({ detail, repair }: {
  detail: Extract<CloudflareWorkerDetail, { state: "ready" }>;
  repair: (action: CloudflareRepair) => ReactNode;
}) {
  const { worker, deployments, observability } = detail;
  const metadata = [
    ["Created", timestamp(worker.created_on)], ["Updated", timestamp(worker.updated_on)],
    ["Latest deployment", timestamp(worker.deployed_on)], ["Observability", flag(worker.observability_enabled)],
    ["Issue monitoring", flag(worker.issues_enabled)], ["Logpush", flag(worker.logpush)],
  ];
  return <div className="grid min-w-0 gap-4">
    <section className={card + " grid gap-3 p-4"}>
      <h3 className="break-all text-lg font-semibold">{worker.name}</h3>
      <p className="break-all text-xs text-muted-foreground">Worker ID: {worker.id}</p>
      <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {metadata.map(([label, value]) => <div key={label} className="rounded-lg border border-border p-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-1 text-sm font-medium">{value}</dd></div>)}
      </dl>
      <p className="text-xs text-muted-foreground">Read-only resource metadata from Cloudflare. Script content, binding values and credentials are not exposed.</p>
    </section>
    <section className={card + " min-w-0"}>
      <div className="border-b border-border p-4">
        <h3 className="font-semibold">Deployments</h3>
        <p className="text-xs text-muted-foreground">Recent deployments and traffic allocation reported by Cloudflare.</p>
      </div>
      {deployments.state === "repair" ? repair(deployments.repair) : deployments.items.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[560px]">
            <thead className="bg-muted/30"><tr><th scope="col" className={heading}>Deployment</th><th scope="col" className={heading}>Created</th><th scope="col" className={heading}>Source</th><th scope="col" className={heading}>Version allocation</th></tr></thead>
            <tbody>{deployments.items.map((item) => <tr key={item.id} className="border-t border-border"><td className={cell + " break-all"}>{item.id}</td><td className={cell}>{timestamp(item.created_on)}</td><td className={cell}>{item.source || "Not reported"}</td><td className={cell}>{item.versions.length ? <ul className="grid gap-1">{item.versions.map((version) => <li key={version.version_id} className="break-all text-xs">{version.version_id} · {version.percentage == null ? "Not reported" : version.percentage + "%"}</li>)}</ul> : "Not reported"}</td></tr>)}</tbody>
          </table>
        </div>
      ) : <p className="p-4 text-sm text-muted-foreground">No deployment history was returned.</p>}
      {deployments.state === "ready" && deployments.truncated ? <p className="border-t border-border p-3 text-xs text-muted-foreground">Recent deployment results are limited to the first page.</p> : null}
    </section>
    <section className={card + " min-w-0"}>
      <div className="border-b border-border p-4"><h3 className="font-semibold">Observability issues</h3><p className="text-xs text-muted-foreground">Recent issue metadata for this Worker only. This is not a request/error-rate metric or an audit of the full logs.</p></div>
      {observability.state === "repair" ? repair(observability.repair) : observability.items.length ? (
        <div className="overflow-x-auto"><table className="w-full min-w-[560px]">
          <thead className="bg-muted/30"><tr><th scope="col" className={heading}>Issue</th><th scope="col" className={heading}>Status</th><th scope="col" className={heading}>Occurrences</th><th scope="col" className={heading}>Last observed</th></tr></thead>
          <tbody>{observability.items.map((item) => <tr key={item.id} className="border-t border-border"><td className={cell}><p>{item.type || "Issue"}</p><p className="break-all text-xs text-muted-foreground">{item.id}</p></td><td className={cell}>{item.status || "Not reported"}</td><td className={cell}>{formatCount(item.count)}</td><td className={cell}>{timestamp(item.last_observed)}</td></tr>)}</tbody>
        </table></div>
      ) : <p className="p-4 text-sm text-muted-foreground">No issues were returned for this Worker. This does not establish that all invocations succeeded.</p>}
      {observability.state === "ready" && observability.truncated ? <p className="border-t border-border p-3 text-xs text-muted-foreground">Issue results are limited to a bounded page.</p> : null}
    </section>
  </div>;
}
