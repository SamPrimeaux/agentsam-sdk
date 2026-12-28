import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ChevronLeft, ChevronRight, Cloud, Loader2, Plug, RefreshCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { selectLocalStudioCloudflareAccount, startLocalStudioProviderConnection } from "@/lib/connections/client";
import {
  isTunnelId, loadCloudflareTunnels, type CloudflareTunnel, type TunnelDetail, type TunnelRepair,
  type TunnelResponse,
} from "@/lib/cloudflare-tunnels";

type Props = {
  returnTo?: string;
  selectedTunnel?: string;
  onSelectTunnel?: (id: string | undefined) => void;
};
type ReadState = { key: string; data?: TunnelResponse; error?: string };
const value = (text: string | number | null | undefined) => text == null ? "—" : String(text);
const when = (time: string | null) => time ? new Date(time).toLocaleString() : "—";
const count = (n: number | null) => n == null ? "—" : n.toLocaleString();

function TunnelStatus({ status }: { status: CloudflareTunnel["status"] }) {
  const tone = status === "healthy" ? "text-emerald-600 dark:text-emerald-400" :
    status === "degraded" ? "text-amber-600 dark:text-amber-400" :
    status === "down" ? "text-destructive" : "text-muted-foreground";
  return <span className={"inline-flex items-center gap-1.5 text-xs font-medium " + tone}>
    <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
    {status ? status.charAt(0).toUpperCase() + status.slice(1) : "Unknown"}
  </span>;
}

function RepairPanel({ repair, returnTo, onRefresh, onAccountChanged }: {
  repair: TunnelRepair; returnTo: string; onRefresh: () => void; onAccountChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  useEffect(() => { setBusy(null); setMessage(""); setFailed(false); }, [repair]);
  const perform = async (id?: string) => {
    if (busy) return;
    setBusy(id || "connect"); setMessage(""); setFailed(false);
    try {
      if (id) {
        await selectLocalStudioCloudflareAccount(id);
        onAccountChanged();
      } else {
        const outcome = await startLocalStudioProviderConnection("cloudflare", {
          returnTo, capabilities: repair.capabilities, ...(repair.connection_id ? { connectionId: repair.connection_id } : {}),
        });
        if (outcome.already_authorized) onRefresh();
        else setMessage("Continue authorization in Cloudflare, then refresh this page.");
      }
    } catch {
      setFailed(true); setMessage("Could not complete this action. Check the connection and try again.");
    } finally { setBusy(null); }
  };
  return <div className="grid gap-3 rounded-lg border border-border p-4" role="status">
    <div>
      <h3 className="text-sm font-semibold">{repair.title}</h3>
      <p className="mt-1 text-xs text-muted-foreground">{repair.description}</p>
    </div>
    {repair.kind === "choose_account" ? (
      <div className="flex flex-wrap gap-2">
        {repair.accounts?.map(account => <Button variant="outline" size="sm" key={account.id}
          disabled={busy != null} onClick={() => void perform(account.id)}>
          {busy === account.id && <Loader2 className="size-4 animate-spin" />} {account.label}
        </Button>)}
        {!repair.accounts?.length && <Button variant="outline" size="sm" disabled={busy != null} onClick={() => void perform()}>
          Reconnect Cloudflare
        </Button>}
      </div>
    ) : <div className="flex flex-wrap gap-2">
      <Button size="sm" disabled={busy != null} onClick={() => {
        if (repair.kind === "retry" || repair.kind === "not_found") onRefresh();
        else void perform();
      }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> :
          repair.kind === "retry" || repair.kind === "not_found" ? <RefreshCw className="size-4" /> : <Plug className="size-4" />}
        {repair.action_label}
      </Button>
      {message && !failed && <Button variant="outline" size="sm" onClick={onRefresh}>Refresh authorization</Button>}
    </div>}
    {message && <p role={failed ? "alert" : "status"} className={failed ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>{message}</p>}
  </div>;
}

function Metadata({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="min-w-0 rounded-lg border border-border p-3">
    <dt className="text-xs text-muted-foreground">{label}</dt>
    <dd className="mt-1 break-words text-sm font-medium">{children}</dd>
  </div>;
}

function TunnelDetails({ detail, repair }: { detail: TunnelDetail; repair: (value: TunnelRepair) => React.ReactNode }) {
  const { tunnel, connectors, routes } = detail;
  return <div className="grid gap-5">
    <div className="rounded-xl border border-border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0"><h2 className="break-words text-lg font-semibold">{tunnel.name}</h2>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">{tunnel.id}</p></div>
        <TunnelStatus status={tunnel.status} />
      </div>
      <dl className="mt-4 grid grid-cols-2 gap-2 xl:grid-cols-4">
        <Metadata label="Configuration">{tunnel.config_src === "cloudflare" ? "Remotely managed" : tunnel.config_src === "local" ? "Locally managed" : "Unknown"}</Metadata>
        <Metadata label="Edge connections">{count(tunnel.connection_count)}</Metadata>
        <Metadata label="Created">{when(tunnel.created_at)}</Metadata>
        <Metadata label="Last active">{when(tunnel.conns_active_at)}</Metadata>
      </dl>
      {tunnel.conns_inactive_at && <p className="mt-3 text-xs text-muted-foreground">Last inactive: {when(tunnel.conns_inactive_at)}</p>}
    </div>
    <section className="rounded-xl border border-border">
      <div className="border-b border-border p-4"><h3 className="text-sm font-semibold">Connectors</h3>
        <p className="mt-1 text-xs text-muted-foreground">Cloudflared replicas and their provider-reported edge connections.</p></div>
      {connectors.state === "repair" ? <div className="p-4">{repair(connectors.repair)}</div> :
        connectors.rows.length ? <>
          <div className="overflow-x-auto"><table className="w-full min-w-[620px] text-left text-xs">
            <thead className="bg-muted/30 text-muted-foreground"><tr>
              {["Connector", "Version / architecture", "Edge locations", "Connections", "Started"].map(heading => <th key={heading} scope="col" className="px-4 py-3 font-medium">{heading}</th>)}
            </tr></thead>
            <tbody>{connectors.rows.map(row => <tr key={row.id} className="border-t border-border">
              <td title={row.id} className="px-4 py-3 font-mono">{row.id.slice(0, 8)}…</td>
              <td className="px-4 py-3">{value(row.version)}<div className="text-muted-foreground">{value(row.arch)}</div></td>
              <td className="px-4 py-3">{row.locations.join(", ") || "—"}</td>
              <td className="px-4 py-3">{count(row.connection_count)}{row.pending_reconnect != null && row.pending_reconnect > 0 && <div className="text-amber-600 dark:text-amber-400">{row.pending_reconnect} pending reconnect</div>}</td>
              <td className="whitespace-nowrap px-4 py-3">{when(row.run_at)}</td>
            </tr>)}</tbody>
          </table></div>
          {connectors.truncated && <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">Provider returned more connectors than this view can show.</p>}
        </> : <p className="p-5 text-sm text-muted-foreground">Cloudflare returned no connectors for this tunnel.</p>}
    </section>
    <section className="rounded-xl border border-border">
      <div className="border-b border-border p-4"><h3 className="text-sm font-semibold">Private network routes</h3>
        <p className="mt-1 text-xs text-muted-foreground">CIDR routes assigned to this tunnel. Public hostnames and ingress configuration are not shown.</p></div>
      {routes.state === "repair" ? <div className="p-4">{repair(routes.repair)}</div> :
        routes.rows.length ? <>
          <div className="overflow-x-auto"><table className="w-full min-w-[450px] text-left text-xs">
            <thead className="bg-muted/30 text-muted-foreground"><tr>
              {["Network", "Virtual network", "Created"].map(heading => <th key={heading} scope="col" className="px-4 py-3 font-medium">{heading}</th>)}
            </tr></thead>
            <tbody>{routes.rows.map(row => <tr key={row.id} className="border-t border-border">
              <td className="px-4 py-3 font-mono">{value(row.network)}</td>
              <td className="px-4 py-3">{value(row.virtual_network_name)}</td><td className="px-4 py-3">{when(row.created_at)}</td>
            </tr>)}</tbody>
          </table></div>
          {routes.truncated && <p className="border-t border-border px-4 py-3 text-xs text-muted-foreground">Showing the first page of routes.</p>}
        </> : <p className="p-5 text-sm text-muted-foreground">No private network routes returned.</p>}
    </section>
  </div>;
}

/** First-class read-only account-scoped infrastructure surface. */
export function CloudflareTunnelsPage({ returnTo = "/admin/build?view=tunnels", selectedTunnel, onSelectTunnel }: Props = {}) {
  const [localTunnel, setLocalTunnel] = useState<string>();
  const candidate = onSelectTunnel ? selectedTunnel : localTunnel;
  const selected = isTunnelId(candidate) ? candidate : undefined;
  const selectTunnel = (id: string | undefined) => onSelectTunnel ? onSelectTunnel(id) : setLocalTunnel(id);
  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<ReadState | null>(null);
  const key = (selected ? "detail:" + selected : "page:" + page) + ":" + revision;
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    loadCloudflareTunnels({ page, tunnelId: selected, signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ key, data }); })
      .catch(error => { if (!controller.signal.aborted) setResult({ key, error: error instanceof Error ? error.message : "Could not load Cloudflare tunnels." }); });
    return () => controller.abort();
  }, [key, page, selected]);
  const current = result?.key === key ? result : null;
  const data = current?.data;
  const inventory = data?.inventory?.state === "ready" ? data.inventory : null;
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return inventory?.tunnels.filter(row => !needle || [row.name, row.id, row.status].some(v => v?.toLowerCase().includes(needle))) || [];
  }, [inventory, search]);
  const refresh = () => setRevision(v => v + 1);
  const repair = (state: TunnelRepair) => <RepairPanel repair={state} returnTo={returnTo} onRefresh={refresh}
    onAccountChanged={() => { selectTunnel(undefined); setPage(1); refresh(); }} />;

  return <section aria-label="Cloudflare tunnels" className="mx-auto grid w-full max-w-7xl gap-5">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        {selected && <Button variant="ghost" size="sm" className="mb-2 -ml-2" onClick={() => selectTunnel(undefined)}><ArrowLeft className="size-4" /> All tunnels</Button>}
        <h2 className="flex items-center gap-2 text-lg font-semibold"><Cloud className="size-5" /> Cloudflare tunnels</h2>
        <p className="mt-1 text-xs text-muted-foreground">Review tunnel health, cloudflared connectors and private network routes for your authorized account.</p>
        {data?.account && <p className="mt-1 text-xs text-muted-foreground">Account: {data.account.label} · Checked {new Date(data.checked_at * 1000).toLocaleString()}</p>}
      </div>
      <Button variant="outline" size="sm" onClick={refresh} disabled={!current}>
        {!current ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
      </Button>
    </header>
    {!current ? <div role="status" className="flex items-center gap-2 rounded-lg border border-border p-5 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading Cloudflare {selected ? "tunnel detail" : "tunnels"}…</div> :
      current.error ? <div role="alert" className="grid gap-3 rounded-lg border border-destructive/40 p-4 text-sm">{current.error}<div><Button size="sm" variant="outline" onClick={refresh}>Try again</Button></div></div> :
      data?.connection.state === "repair" ? repair(data.connection.repair) :
      selected ? (data?.detail?.state === "repair" ? repair(data.detail.repair) :
        data?.detail?.state === "ready" ? <TunnelDetails detail={data.detail} repair={repair} /> : null) :
      data?.inventory?.state === "repair" ? repair(data.inventory.repair) :
      inventory ? <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          <Metadata label="Total tunnels">{count(inventory.total)}</Metadata>
          <Metadata label="Healthy on this page">{inventory.tunnels.filter(row => row.status === "healthy").length}</Metadata>
          <Metadata label="Degraded / down on this page">{inventory.tunnels.filter(row => row.status === "degraded" || row.status === "down").length}</Metadata>
          <Metadata label="Inactive on this page">{inventory.tunnels.filter(row => row.status === "inactive").length}</Metadata>
        </dl>
        <div className="rounded-xl border border-border">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-4">
            <h3 className="text-sm font-semibold">Tunnel inventory</h3>
            <label className="relative min-w-0">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input value={search} onChange={event => setSearch(event.target.value)} aria-label="Filter tunnels on this page"
                placeholder="Filter this page" className="w-56 max-w-full rounded-md border border-border bg-background py-2 pl-9 pr-3 text-sm" />
            </label>
          </div>
          {visible.length ? <div className="overflow-x-auto"><table className="w-full min-w-[720px] text-left text-xs">
            <thead className="bg-muted/30 text-muted-foreground"><tr>
              {["Tunnel", "Health", "Configuration", "Edge connections", "Last active", ""].map((heading, idx) => <th key={idx} scope="col" className="px-4 py-3 font-medium">{heading || "Details"}</th>)}
            </tr></thead>
            <tbody>{visible.map(tunnel => <tr key={tunnel.id} className="border-t border-border">
              <td className="px-4 py-3"><button type="button" className="font-medium text-foreground underline-offset-4 hover:underline" onClick={() => selectTunnel(tunnel.id)}>{tunnel.name}</button>
                <div className="mt-1 font-mono text-muted-foreground">{tunnel.id.slice(0, 8)}…</div></td>
              <td className="px-4 py-3"><TunnelStatus status={tunnel.status} /></td>
              <td className="px-4 py-3">{tunnel.config_src === "cloudflare" ? "Remote" : tunnel.config_src === "local" ? "Local" : "Unknown"}</td>
              <td className="px-4 py-3">{count(tunnel.connection_count)}</td><td className="px-4 py-3">{when(tunnel.conns_active_at)}</td>
              <td className="px-4 py-3"><Button variant="ghost" size="sm" aria-label={"Inspect " + tunnel.name} onClick={() => selectTunnel(tunnel.id)}>Inspect <ChevronRight className="size-4" /></Button></td>
            </tr>)}</tbody>
          </table></div> : <p className="p-8 text-center text-sm text-muted-foreground">{search ? "No tunnels match this page filter." : "No active (non-deleted) tunnels returned on this page."}</p>}
          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3">
            <p className="text-xs text-muted-foreground">Page {inventory.page} · {visible.length} of {inventory.tunnels.length} returned{inventory.truncated ? " · provider results capped" : ""}</p>
            <div className="flex gap-2">
              <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage(v => Math.max(1, v - 1))}><ChevronLeft className="size-4" /> Previous</Button>
              <Button variant="outline" size="sm" disabled={inventory.next_page == null} onClick={() => { if (inventory.next_page != null) setPage(inventory.next_page); }}>Next <ChevronRight className="size-4" /></Button>
            </div>
          </footer>
        </div>
      </div> : null}
  </section>;
}
