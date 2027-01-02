import { useCallback, useEffect, useState } from "react";
import { ArrowDown, ArrowUp, Copy, Info, KeyRound, Loader2, RefreshCw, Search, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { toast } from "sonner";
import { vaultRequest } from "@/lib/vault/client";

export type StudioMintedCredential = {
  id: string;
  name: string;
  kind: "account" | "service";
  env: string;
  prefix: string;
  status: string;
  created_at_unix: number;
  expires_at_unix: number | null;
  last_used_at_unix: number | null;
  secret_preview: string;
};

function formatUnixDate(epoch: number | string | null | undefined) {
  if (epoch == null || epoch === "") return "—";
  const seconds = typeof epoch === "number" ? epoch : Number(epoch);
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const ms = seconds < 1e12 ? seconds * 1000 : seconds;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(date);
  } catch {
    return "—";
  }
}

export function CredentialsTable({ refreshToken = 0 }: { refreshToken?: number }) {
  const [rows, setRows] = useState<StudioMintedCredential[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [kind, setKind] = useState("all");
  const [newestFirst, setNewestFirst] = useState(true);
  const detail = rows.find(row => row.id === detailId);
  const confirming = rows.find(row => row.id === confirmId);
  const search = query.trim().toLowerCase();
  const statuses = [...new Set(rows.map(row => row.status))].sort();
  const visible = rows.filter(row =>
    (status === "all" || row.status === status) &&
    (kind === "all" || row.kind === kind) &&
    (!search || [row.name, row.id, row.kind, row.env, row.prefix].some(value => String(value ?? "").toLowerCase().includes(search)))
  ).sort((a,b) => newestFirst ? b.created_at_unix - a.created_at_unix : a.created_at_unix - b.created_at_unix);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string; credentials?: StudioMintedCredential[] }>(
        "/api/vault/credentials",
      );
      if (!response.ok) throw new Error(response.data.error || `Could not load credentials (${response.status})`);
      if (!Array.isArray(response.data.credentials)) throw new Error("The credential inventory returned an incomplete response.");
      setRows(response.data.credentials);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load credentials");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshToken]);

  async function revoke(id: string) {
    setRevoking(id);
    setError(null);
    try {
      const response = await vaultRequest<{ error?: string; ok?: boolean }>(
        `/api/vault/credentials/${encodeURIComponent(id)}`,
        { method: "DELETE" },
      );
      if (!response.ok || response.data.ok === false) throw new Error(response.data.error || "Could not revoke");
      setConfirmId(null);
      await load();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not revoke");
    } finally {
      setRevoking(null);
    }
  }

  const copyId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      toast.success("Tracking ID copied");
    } catch {
      toast.error("Couldn't copy the tracking ID");
    }
  };
  const heading = "whitespace-nowrap px-3 py-3 text-left text-xs font-medium text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-3 text-sm text-muted-foreground";
  const info = (label: string, description: string) => (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" aria-label={label} className="inline-flex rounded p-0.5 align-middle text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-ring">
          <Info aria-hidden="true" className="size-3.5" />
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-64">{description}</TooltipContent>
    </Tooltip>
  );
  return (
    <TooltipProvider>
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-48 flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <Input className="h-9 pl-9" aria-label="Search credentials" placeholder="Search credentials" value={query} onChange={event => setQuery(event.target.value)} />
          </label>
          <select aria-label="Filter credentials by status" value={status} onChange={event => setStatus(event.target.value)} className="h-9 rounded-md border border-border bg-background px-3 text-sm text-foreground focus-visible:outline focus-visible:outline-ring">
            <option value="all">All statuses</option>
            {statuses.map(value => <option key={value} value={value}>{value.charAt(0).toUpperCase() + value.slice(1)}</option>)}
          </select>
          <select aria-label="Filter keys by type" value={kind} onChange={event => setKind(event.target.value)} className="h-9 rounded-md border border-border bg-background px-3 text-sm"><option value="all">All key types</option><option value="account">Account API</option><option value="service">Service API</option></select>
          <span className="text-xs tabular-nums text-muted-foreground" role="status">{loading ? "Refreshing…" : `${visible.length} of ${rows.length} credentials`}</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button type="button" size="icon" variant="ghost" className="ml-auto" disabled={loading} onClick={() => void load()} aria-label="Refresh credentials">
                <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
              </Button>
            </TooltipTrigger>
            <TooltipContent>Refresh credentials</TooltipContent>
          </Tooltip>
        </div>
        {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-4 py-3 text-sm text-destructive">{error}<Button type="button" variant="ghost" size="sm" onClick={() => void load()}>Retry</Button></div>}
        <div className="overflow-hidden rounded-xl border border-border bg-card">
          {loading && rows.length === 0 ? (
            <div role="status" className="flex min-h-40 items-center justify-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" /> Loading credentials…</div>
          ) : visible.length === 0 ? (
            <div className="flex min-h-40 flex-col items-center justify-center gap-2 px-5 py-6 text-center">
              <KeyRound className="size-5 text-muted-foreground" aria-hidden="true" />
              <p className="text-sm font-medium text-foreground">{error ? "Credential inventory unavailable" : rows.length ? "No matching credentials" : "No credentials yet"}</p>
              {!error && rows.length > 0 && <Button type="button" size="sm" variant="ghost" onClick={() => { setQuery(""); setStatus("all"); setKind("all"); }}>Clear filters</Button>}
              {!error && rows.length === 0 && <p className="text-sm text-muted-foreground">Create an account API key or service API key to get started.</p>}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[960px] border-collapse text-left">
                <thead className="border-b border-border bg-muted/30"><tr>
                  <th scope="col" className={heading}>Name</th>
                  <th scope="col" className={heading}>Status</th>
                  <th scope="col" className={heading}>Type</th>
                  <th scope="col" className={heading}>Variable</th>
                  <th scope="col" className={heading}>Secret preview {info("About secret previews", "Only the masked preview is available after creation.")}</th>
                  <th scope="col" className={heading} aria-sort={newestFirst ? "descending" : "ascending"}><button type="button" className="inline-flex items-center gap-1 rounded hover:text-foreground focus-visible:outline focus-visible:outline-ring" onClick={() => setNewestFirst(value => !value)}>Created {newestFirst ? <ArrowDown className="size-3" /> : <ArrowUp className="size-3" />}</button></th>
                  <th scope="col" className={heading}>Expires</th>
                  <th scope="col" className={heading}>Last used {info("About last use", "The latest recorded use of this credential. Never indicates no recorded use.")}</th>
                  <th scope="col" className={heading}><span className="sr-only">Actions</span></th>
                </tr></thead>
                <tbody className="divide-y divide-border">
                  {visible.map(row => (
                    <tr key={row.id} className="transition-colors hover:bg-muted/30 focus-within:bg-muted/30">
                      <td className="px-3 py-3 text-sm font-medium text-foreground">
                        <button type="button" className="max-w-64 truncate rounded text-left hover:underline focus-visible:outline focus-visible:outline-ring" onClick={() => setDetailId(row.id)} title={row.name}>{row.name}</button>
                      </td>
                      <td className={cell}><span className={`inline-flex rounded-md px-2 py-1 text-xs font-medium capitalize ${row.status === "active" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-muted text-muted-foreground"}`}>{row.status}</span></td>
                      <td className={cell}>{row.kind === "service" ? "Service API" : "Account API"}</td>
                      <td className={cell}>{row.env}</td>
                      <td className={cell}><code className="text-xs">{row.secret_preview || row.prefix}</code></td>
                      <td className={cell}>{formatUnixDate(row.created_at_unix)}</td>
                      <td className={cell}>{row.expires_at_unix ? formatUnixDate(row.expires_at_unix) : "Never"}</td>
                      <td className={cell}>{row.last_used_at_unix ? formatUnixDate(row.last_used_at_unix) : "Never"}</td>
                      <td className={cell}><div className="flex justify-end gap-1">
                        <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={`Copy tracking ID for ${row.name}`} onClick={() => void copyId(row.id)}><Copy className="size-4" /></Button></TooltipTrigger><TooltipContent>Copy tracking ID</TooltipContent></Tooltip>
                        <Tooltip><TooltipTrigger asChild><Button type="button" variant="ghost" size="icon" aria-label={`Revoke ${row.name}`} disabled={row.status === "revoked"} className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setConfirmId(row.id)}><Trash2 className="size-4" /></Button></TooltipTrigger><TooltipContent>Revoke credential</TooltipContent></Tooltip>
                      </div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
      <Dialog open={Boolean(detail)} onOpenChange={open => { if (!open) setDetailId(null); }}>
        {detail && <DialogContent className="gap-4">
          <div><DialogTitle>{detail.name}</DialogTitle><DialogDescription>Credential details</DialogDescription></div>
          <dl className="grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-3 text-sm">
            {[
              ["Tracking ID", detail.id], ["Status", detail.status], ["Type", detail.kind], ["Variable", detail.env],
              ["Secret preview", detail.secret_preview || detail.prefix], ["Created", formatUnixDate(detail.created_at_unix)],
              ["Expires", detail.expires_at_unix ? formatUnixDate(detail.expires_at_unix) : "Never"],
              ["Last used", detail.last_used_at_unix ? formatUnixDate(detail.last_used_at_unix) : "Never"],
            ].map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="break-all text-foreground">{value}</dd></div>)}
          </dl>
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" onClick={() => void copyId(detail.id)}><Copy className="size-4" /> Copy ID</Button><Button type="button" onClick={() => setDetailId(null)}>Close</Button></div>
        </DialogContent>}
      </Dialog>
      <Dialog open={Boolean(confirming)} onOpenChange={open => { if (!open && !revoking) setConfirmId(null); }}>
        {confirming && <DialogContent className="gap-4">
          <div><DialogTitle>Revoke credential?</DialogTitle><DialogDescription>Applications using {confirming.name} will lose access. This cannot be undone.</DialogDescription></div>
          {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
          <div className="flex justify-end gap-2"><Button type="button" variant="secondary" disabled={Boolean(revoking)} onClick={() => setConfirmId(null)}>Cancel</Button><Button type="button" variant="destructive" disabled={Boolean(revoking)} onClick={() => void revoke(confirming.id)}>{revoking && <Loader2 className="size-4 animate-spin" />} Revoke key</Button></div>
        </DialogContent>}
      </Dialog>
    </TooltipProvider>
  );
}
