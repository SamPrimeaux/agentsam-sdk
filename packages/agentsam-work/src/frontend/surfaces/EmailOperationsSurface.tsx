import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  ArrowUpRight,
  CheckCircle2,
  Clock3,
  Inbox,
  LoaderCircle,
  Mail,
  RefreshCw,
  RotateCcw,
  Server,
  ShieldAlert,
  XCircle,
  type LucideIcon,
} from "lucide-react";
import type {
  WorkEmailOperationsRange,
  WorkEmailOperationsSnapshot,
  WorkEmailQueueJob,
} from "../../contracts/index";

type Props = {
  preview?: boolean;
  onLoad: (range: WorkEmailOperationsRange) => Promise<WorkEmailOperationsSnapshot>;
  onRetry: (jobId: string, idempotencyKey: string) => Promise<void>;
  onOpenWebhooks?: () => void;
  domains?: ReactNode;
};

type Tab = "overview" | "domains" | "delivery" | "queue";

const RANGE_OPTIONS: Array<{ value: WorkEmailOperationsRange; label: string }> = [
  { value: "1h", label: "Last hour" },
  { value: "24h", label: "Last 24 hours" },
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
];

function formatTimestamp(value?: string | number | null): string {
  if (value == null || value === "") return "—";
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function humanize(value?: string | null): string {
  return String(value || "unknown").replaceAll("_", " ").replaceAll(".", " · ");
}

function statusTone(value?: string | null): string {
  const status = String(value || "").toLowerCase();
  if (["accepted", "sent", "delivered", "received", "completed", "active", "verified"].includes(status)) {
    return "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300";
  }
  if (["failed", "bounced", "complained", "dead_letter", "unknown", "needs_scope"].includes(status)) {
    return "border-destructive/25 bg-destructive/10 text-destructive";
  }
  if (["queued", "retry_scheduled", "claimed", "running", "pending", "delayed"].includes(status)) {
    return "border-amber-500/25 bg-amber-500/10 text-amber-700 dark:text-amber-300";
  }
  return "border-border bg-muted/60 text-muted-foreground";
}

function StatusPill({ value }: { value?: string | null }) {
  return (
    <span className={"inline-flex max-w-full items-center rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize " + statusTone(value)}>
      {humanize(value)}
    </span>
  );
}

function StatCard({ label, value, detail, icon: Icon }: {
  label: string;
  value: number | string;
  detail: string;
  icon: LucideIcon;
}) {
  return (
    <div className="rounded-xl border border-border bg-card p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
        <Icon className="size-4 text-muted-foreground" />
      </div>
      <div className="mt-3 text-[27px] font-semibold tracking-tight tabular-nums">{value}</div>
      <div className="mt-1 text-[10px] text-muted-foreground">{detail}</div>
    </div>
  );
}

function EmptyState({ title, description }: { title: string; description: string }) {
  return (
    <div className="grid min-h-40 place-items-center rounded-xl border border-dashed border-border bg-card/50 px-5 py-8 text-center">
      <div>
        <Inbox className="mx-auto size-6 text-muted-foreground" />
        <div className="mt-3 text-[13px] font-semibold">{title}</div>
        <p className="mx-auto mt-1 max-w-md text-[11px] leading-5 text-muted-foreground">{description}</p>
      </div>
    </div>
  );
}

export function EmailOperationsSurface({ preview = false, onLoad, onRetry, onOpenWebhooks, domains }: Props) {
  const [tab, setTab] = useState<Tab>("overview");
  const [range, setRange] = useState<WorkEmailOperationsRange>("24h");
  const [snapshot, setSnapshot] = useState<WorkEmailOperationsSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [retryingId, setRetryingId] = useState("");
  const [notice, setNotice] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const loadRef = useRef(onLoad);
  const retryRef = useRef(onRetry);

  useEffect(() => { loadRef.current = onLoad; }, [onLoad]);
  useEffect(() => { retryRef.current = onRetry; }, [onRetry]);

  const refresh = useCallback(async () => {
    if (preview) {
      setSnapshot(null);
      setError("");
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      setSnapshot(await loadRef.current(range));
    } catch (cause) {
      setSnapshot(null);
      setError(cause instanceof Error ? cause.message : "email_operations_unavailable");
    } finally {
      setLoading(false);
    }
  }, [preview, range]);

  useEffect(() => { void refresh(); }, [refresh]);

  async function retryJob(job: WorkEmailQueueJob) {
    if (!job.canRetry || retryingId) return;
    setRetryingId(job.id);
    setNotice(null);
    try {
      const idempotencyKey = globalThis.crypto?.randomUUID?.() || "mail-retry-" + Date.now();
      await retryRef.current(job.id, idempotencyKey);
      setNotice({ tone: "success", message: "Delivery retry queued. The original attempt remains in history." });
      await refresh();
    } catch (cause) {
      setNotice({ tone: "error", message: cause instanceof Error ? cause.message : "email_retry_failed" });
    } finally {
      setRetryingId("");
    }
  }

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: "overview", label: "Overview" },
    { id: "domains", label: "Cloudflare routing" },
    { id: "delivery", label: "Delivery activity" },
    { id: "queue", label: "Queue & recovery" },
  ];

  const counts = snapshot?.totals;
  const queue = snapshot?.queue;

  return (
    <section className="min-w-0 space-y-5" aria-label="Email operations">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Mail className="size-5 text-muted-foreground" />
            <h1 className="text-[25px] font-semibold tracking-[-0.7px]">Email operations</h1>
          </div>
          <p className="mt-1 max-w-2xl text-[12px] leading-5 text-muted-foreground">
            Configure account mail infrastructure and monitor delivery across connected providers.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {tab !== "domains" ? (
            <>
              <select
                aria-label="Email operations time range"
                value={range}
                onChange={(event) => setRange(event.target.value as WorkEmailOperationsRange)}
                className="h-9 rounded-lg border border-border bg-background px-3 text-[11px] text-foreground"
                disabled={preview}
              >
                {RANGE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <button
                type="button"
                onClick={() => void refresh()}
                disabled={loading || preview}
                className="inline-flex h-9 items-center gap-2 rounded-lg border border-border bg-card px-3 text-[11px] font-medium hover:bg-muted disabled:opacity-50"
              >
                {loading ? <LoaderCircle className="size-3.5 animate-spin" /> : <RefreshCw className="size-3.5" />}
                Refresh
              </button>
            </>
          ) : null}
        </div>
      </header>

      {preview ? (
        <div className="flex items-start gap-2 rounded-lg border border-amber-500/25 bg-amber-500/10 px-3 py-2.5 text-[11px] leading-5 text-amber-800 dark:text-amber-200" role="status">
          <ShieldAlert className="mt-0.5 size-4 shrink-0" />
          <span><strong>Local design preview.</strong> Domain rows and changes are in-memory examples. Live delivery telemetry, queue state and retry actions are intentionally unavailable here; no provider calls or email sends are made.</span>
        </div>
      ) : null}

      <nav aria-label="Email operations sections" className="flex gap-1 overflow-x-auto border-b border-border">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => { setTab(item.id); setNotice(null); }}
            className={"min-h-10 shrink-0 border-b-2 px-3 text-[11px] font-medium transition-colors " +
              (tab === item.id ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {notice ? (
        <div role={notice.tone === "error" ? "alert" : "status"} className={"flex items-center gap-2 rounded-lg border px-3 py-2 text-[11px] " +
          (notice.tone === "error" ? "border-destructive/25 bg-destructive/10 text-destructive" : "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300")}>
          {notice.tone === "error" ? <XCircle className="size-4 shrink-0" /> : <CheckCircle2 className="size-4 shrink-0" />}
          <span>{notice.message}</span>
        </div>
      ) : null}

      {tab === "domains" ? (
        domains || <EmptyState title="Domain controls unavailable" description="The host has not supplied a domain and routing manager." />
      ) : null}

      {tab === "overview" ? (
        <div className="space-y-5">
          {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">{humanize(error)}</div> : null}
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
            <StatCard label="Sent" value={counts ? counts.sent.toLocaleString() : "—"} detail="Provider accepted or delivered" icon={Mail} />
            <StatCard label="Received" value={counts ? counts.received.toLocaleString() : "—"} detail="Inbound messages recorded" icon={Inbox} />
            <StatCard label="Failed" value={counts ? counts.failed.toLocaleString() : "—"} detail="Definitive delivery failures" icon={XCircle} />
            <StatCard label="Queued" value={counts ? counts.queued.toLocaleString() : "—"} detail="Waiting for dispatch or retry" icon={Clock3} />
            <StatCard label="Unknown outcome" value={counts ? counts.unknown.toLocaleString() : "—"} detail="Requires provider reconciliation" icon={ShieldAlert} />
          </div>

          <div className="grid gap-4 xl:grid-cols-[1.2fr_0.8fr]">
            <section className="overflow-hidden rounded-xl border border-border bg-card">
              <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
                <div>
                  <h2 className="text-[13px] font-semibold">Provider readiness</h2>
                  <p className="mt-0.5 text-[10px] text-muted-foreground">Account-owned domains and configured mail providers.</p>
                </div>
                <Server className="size-4 text-muted-foreground" />
              </div>
              {snapshot?.providers.length ? (
                <div className="divide-y divide-border">
                  {snapshot.providers.map((provider) => (
                    <div key={provider.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="text-[12px] font-medium">{provider.domain}</div>
                        <div className="mt-1 text-[10px] text-muted-foreground">{humanize(provider.provider)} · {provider.addressCount} address{provider.addressCount === 1 ? "" : "es"}</div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <StatusPill value={provider.status} />
                        <StatusPill value={provider.verificationStatus} />
                      </div>
                      <div className="flex gap-1 text-[10px] text-muted-foreground">
                        <span>{provider.canReceive ? "Inbound" : "No inbound"}</span>
                        <span>·</span>
                        <span>{provider.canSend ? "Outbound" : "No outbound"}</span>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="px-4 py-7 text-center text-[11px] text-muted-foreground">
                  {preview ? "Provider readiness appears when this view is connected to the hosted runtime." : loading ? "Loading provider status…" : "No account-owned email providers are configured."}
                </div>
              )}
            </section>

            <section className="rounded-xl border border-border bg-card p-4">
              <div className="flex items-center gap-2">
                <Activity className="size-4 text-muted-foreground" />
                <h2 className="text-[13px] font-semibold">Queue health</h2>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                {[
                  ["Queued", queue?.queued],
                  ["Running", queue?.running],
                  ["Retry scheduled", queue?.retryScheduled],
                  ["Failed", queue?.failed],
                  ["Dead letter", queue?.deadLetter],
                ].map(([label, value]) => (
                  <div key={String(label)} className="rounded-lg bg-muted/50 px-3 py-2">
                    <div className="text-[10px] text-muted-foreground">{label}</div>
                    <div className="mt-1 text-[18px] font-semibold tabular-nums">{typeof value === "number" ? value.toLocaleString() : "—"}</div>
                  </div>
                ))}
              </div>
              <button type="button" onClick={() => setTab("queue")} className="mt-3 inline-flex items-center gap-1 text-[11px] font-medium text-primary hover:underline">
                Review queue <ArrowUpRight className="size-3" />
              </button>
            </section>
          </div>

          <section className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
              <div>
                <h2 className="text-[13px] font-semibold">Recent delivery activity</h2>
                <p className="mt-0.5 text-[10px] text-muted-foreground">The latest events recorded by the shared communications ledger.</p>
              </div>
              <button type="button" onClick={() => setTab("delivery")} className="text-[11px] font-medium text-primary hover:underline">View activity</button>
            </div>
            {snapshot?.events.length ? (
              <div className="divide-y divide-border">
                {snapshot.events.slice(0, 6).map((event) => (
                  <div key={event.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[11px] font-medium">{humanize(event.eventType)}</div>
                      <div className="mt-1 truncate text-[10px] text-muted-foreground">{event.subject || event.recipient || event.emailId || "Email event"}</div>
                    </div>
                    <span className="text-[10px] text-muted-foreground">{humanize(event.provider)}</span>
                    <time className="text-[10px] text-muted-foreground">{formatTimestamp(event.occurredAt)}</time>
                  </div>
                ))}
              </div>
            ) : (
              <div className="px-4 py-7 text-center text-[11px] text-muted-foreground">
                {preview ? "Live delivery events are not loaded in local preview." : loading ? "Loading recent activity…" : "No delivery events in this time range."}
              </div>
            )}
          </section>

          {onOpenWebhooks ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3">
              <div>
                <div className="text-[12px] font-semibold">Send email events to other systems</div>
                <p className="mt-0.5 text-[10px] text-muted-foreground">Manage signed outbound event delivery separately from mailbox and domain settings.</p>
              </div>
              <button type="button" onClick={onOpenWebhooks} className="inline-flex h-8 items-center gap-2 rounded-lg border border-border bg-background px-3 text-[11px] font-medium hover:bg-muted">
                Webhook settings <ArrowUpRight className="size-3.5" />
              </button>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "delivery" ? (
        <div className="space-y-3">
          {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">{humanize(error)}</div> : null}
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="grid grid-cols-[minmax(130px,1.1fr)_minmax(90px,.8fr)_minmax(100px,1fr)_minmax(90px,.8fr)] gap-3 border-b border-border bg-muted/40 px-4 py-2.5 text-[10px] font-semibold text-muted-foreground max-sm:grid-cols-[1fr_auto]">
              <span>Event</span><span>Provider</span><span>Recipient / message</span><span className="max-sm:hidden">Recorded</span>
            </div>
            {snapshot?.events.length ? snapshot.events.map((event) => (
              <div key={event.id} className="grid grid-cols-[minmax(130px,1.1fr)_minmax(90px,.8fr)_minmax(100px,1fr)_minmax(90px,.8fr)] items-center gap-3 border-b border-border px-4 py-3 last:border-0 text-[10px] max-sm:grid-cols-[1fr_auto]">
                <div className="min-w-0">
                  <div className="font-medium">{humanize(event.eventType)}</div>
                  <div className="mt-1 truncate text-muted-foreground">{event.subject || event.emailId || "Email event"}</div>
                </div>
                <span className="text-muted-foreground">{humanize(event.provider)}</span>
                <span className="truncate text-muted-foreground">{event.recipient || event.to || "—"}</span>
                <time className="text-muted-foreground max-sm:hidden">{formatTimestamp(event.occurredAt)}</time>
              </div>
            )) : (
              <div className="px-4 py-10 text-center text-[11px] text-muted-foreground">
                {preview ? "Live delivery activity is unavailable in this preview." : loading ? "Loading delivery events…" : "No delivery events in this time range."}
              </div>
            )}
          </div>
        </div>
      ) : null}

      {tab === "queue" ? (
        <div className="space-y-3">
          {error ? <div role="alert" className="rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-[11px] text-destructive">{humanize(error)}</div> : null}
          <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
            {[
              ["Queued", queue?.queued],
              ["Claimed", queue?.claimed],
              ["Running", queue?.running],
              ["Retry scheduled", queue?.retryScheduled],
              ["Dead letter", queue?.deadLetter],
            ].map(([label, value]) => (
              <div key={String(label)} className="rounded-lg border border-border bg-card px-3 py-2.5">
                <div className="text-[10px] text-muted-foreground">{label}</div>
                <div className="mt-1 text-[17px] font-semibold tabular-nums">{typeof value === "number" ? value.toLocaleString() : "—"}</div>
              </div>
            ))}
          </div>
          <div className="overflow-hidden rounded-xl border border-border bg-card">
            <div className="grid grid-cols-[minmax(140px,1.1fr)_minmax(80px,.7fr)_minmax(80px,.6fr)_minmax(100px,.8fr)_auto] gap-3 border-b border-border bg-muted/40 px-4 py-2.5 text-[10px] font-semibold text-muted-foreground max-sm:grid-cols-[1fr_auto]">
              <span>Job</span><span>Status</span><span>Attempts</span><span className="max-sm:hidden">Created</span><span />
            </div>
            {snapshot?.jobs.length ? snapshot.jobs.map((job) => (
              <div key={job.id} className="grid grid-cols-[minmax(140px,1.1fr)_minmax(80px,.7fr)_minmax(80px,.6fr)_minmax(100px,.8fr)_auto] items-center gap-3 border-b border-border px-4 py-3 last:border-0 text-[10px] max-sm:grid-cols-[1fr_auto]">
                <div className="min-w-0">
                  <div className="truncate font-medium">{humanize(job.kind)}</div>
                  <div className="mt-1 truncate text-muted-foreground">{job.subject || job.emailId || job.id}</div>
                  {job.errorCode ? <div className="mt-1 truncate text-destructive">{humanize(job.errorCode)}</div> : null}
                </div>
                <StatusPill value={job.status} />
                <span className="text-muted-foreground">{job.attempt} / {job.maxAttempts}</span>
                <time className="text-muted-foreground max-sm:hidden">{formatTimestamp(job.createdAt)}</time>
                {job.canRetry ? (
                  <button
                    type="button"
                    onClick={() => void retryJob(job)}
                    disabled={Boolean(retryingId) || preview}
                    className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border bg-background px-2 text-[10px] font-medium hover:bg-muted disabled:opacity-50"
                  >
                    {retryingId === job.id ? <LoaderCircle className="size-3 animate-spin" /> : <RotateCcw className="size-3" />}
                    Retry
                  </button>
                ) : <span className="text-[10px] text-muted-foreground">—</span>}
              </div>
            )) : (
              <div className="px-4 py-10 text-center text-[11px] text-muted-foreground">
                {preview ? "Queue state and recovery controls are unavailable in this preview." : loading ? "Loading queue…" : "No email jobs in this time range."}
              </div>
            )}
          </div>
          <p className="text-[10px] leading-5 text-muted-foreground">
            Only definitive failed sends can be manually retried. Unknown provider outcomes are deliberately excluded to prevent duplicate messages.
          </p>
        </div>
      ) : null}
    </section>
  );
}
