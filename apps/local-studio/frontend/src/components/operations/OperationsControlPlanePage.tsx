import { useMemo, useState } from "react";
import {
  Activity, AlertTriangle, ArrowDownLeft, ArrowRight, ArrowUpRight,
  CheckCircle2, ChevronRight, CircleDot, Clock3, Code2,
  FileJson, Filter, GitBranch, Globe, KeyRound,
  Layers3, LockKeyhole, Play, Plus, RefreshCw,
  RotateCcw, Search, Send, Server, ShieldAlert, ShieldCheck, Trash2,
  SlidersHorizontal, Webhook, Workflow, X, Zap, type LucideIcon,
} from "lucide-react";

type Section = "overview" | "webhooks" | "events" | "deliveries" | "coverage" | "access";
type Direction = "inbound" | "outbound";
type Endpoint = {
  id: string;
  name: string;
  provider: string;
  legacySource: string;
  direction: Direction;
  path: string;
  description: string;
  events: string[];
  received: number;
  processed: number;
  failed: number;
  lastReceived: string | null;
  enabled: boolean;
  secretMode: string;
  status: "historical" | "unverified" | "attention";
};

const OPENAI_EVENTS = [
  "health.alert.triggered",
  "health.alert.resolved",
  "batch.completed",
  "batch.failed",
  "batch.expired",
  "batch.cancelled",
  "response.completed",
  "response.failed",
  "response.cancelled",
  "response.incomplete",
  "eval.run.succeeded",
  "eval.run.failed",
  "eval.run.canceled",
  "fine_tuning.job.succeeded",
  "fine_tuning.job.failed",
  "fine_tuning.job.cancelled",
  "realtime.call.incoming",
  "video.completed",
  "video.failed",
  "agent.environment.ready",
  "agent.environment.failed",
  "agent.environment.suspended",
  "agent.environment.expired",
  "agent.session.created",
  "agent.session.action_required",
  "agent.session.in_progress",
  "agent.session.idle",
  "agent.session.failed",
  "safety.alert.created",
];

const ENDPOINTS: Endpoint[] = [
  {
    id: "whe_openai_main", name: "OpenAI Webhook", provider: "OpenAI", legacySource: "custom",
    direction: "inbound", path: "/api/hooks/openai",
    description: "Legacy OpenAI project webhook definition. Its description maps /api/hooks/openai → /api/webhooks/openai and names OPENAI_WEBHOOK_SECRET. It lists 17 events; the supplied current API reference lists 29. Provider registration and receiver route are unverified in this SDK runtime.",
    events: ["batch.completed", "batch.failed", "batch.expired", "batch.cancelled", "response.completed", "response.failed", "response.cancelled", "response.incomplete", "fine_tuning.job.succeeded", "fine_tuning.job.failed", "fine_tuning.job.cancelled", "eval.run.succeeded", "eval.run.failed", "eval.run.canceled", "realtime.call.incoming", "video.completed", "video.failed"],
    received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Legacy worker environment secret", status: "unverified",
  },
  {
    id: "whe_github_main", name: "GitHub — Main Repo", provider: "GitHub", legacySource: "github",
    direction: "inbound", path: "/api/webhooks/github",
    description: "Legacy GitHub endpoint with historical counters. The current SDK checkout does not contain a general GitHub webhook route.",
    events: ["workflow_run", "push", "pull_request", "create", "delete"],
    received: 22984, processed: 22984, failed: 0, lastReceived: "May 4, 2026", enabled: true,
    secretMode: "Legacy worker environment secret", status: "historical",
  },
  {
    id: "whe_supabase_main", name: "Supabase — DB Events", provider: "Supabase", legacySource: "supabase",
    direction: "inbound", path: "/api/webhooks/supabase",
    description: "Historical AutoRAG database-event endpoint. Its old counters show events received but none processed.",
    events: ["INSERT", "UPDATE", "DELETE"],
    received: 102, processed: 0, failed: 0, lastReceived: "May 24, 2026", enabled: true,
    secretMode: "Legacy worker environment secret", status: "attention",
  },
  {
    id: "whe_resend_main", name: "Resend — Email Events", provider: "Resend", legacySource: "resend",
    direction: "inbound", path: "/api/webhooks/resend",
    description: "Legacy delivery, bounce, complaint, open and click event endpoint.",
    events: ["email.sent", "email.delivered", "email.delivery_delayed", "email.complained", "email.bounced", "email.opened", "email.clicked"],
    received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Provider signing secret not verified", status: "unverified",
  },
  {
    id: "whe_email_inbound", name: "Resend — Inbound Email", provider: "Resend", legacySource: "resend",
    direction: "inbound", path: "/api/email/inbound",
    description: "Legacy inbound-email callback configuration.",
    events: ["email.inbound"], received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Legacy worker environment secret", status: "unverified",
  },
  {
    id: "whe_stripe_main", name: "Stripe — Billing", provider: "Stripe", legacySource: "stripe",
    direction: "inbound", path: "/api/webhooks/stripe",
    description: "Legacy payment, subscription, invoice and customer event endpoint.",
    events: ["payment_intent", "subscription", "invoice", "customer"],
    received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Provider signing secret not verified", status: "unverified",
  },
  {
    id: "whe_cf_main", name: "Cloudflare — Platform", provider: "Cloudflare", legacySource: "cloudflare",
    direction: "inbound", path: "/api/webhooks/cloudflare",
    description: "Legacy Worker deploy, D1 alert and R2 event endpoint.",
    events: ["worker_deploy", "d1_alert", "r2_event"],
    received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Legacy worker environment secret", status: "unverified",
  },
  {
    id: "whe_cursor_main", name: "Cursor — Agent Hooks", provider: "Cursor", legacySource: "cursor",
    direction: "inbound", path: "/api/webhooks/cursor",
    description: "Legacy Cursor agent-finish, commit, deploy and review callback configuration.",
    events: ["agent_finish", "commit", "deploy", "review_complete"],
    received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Legacy worker environment secret", status: "unverified",
  },
  {
    id: "whe_internal_main", name: "Internal — Agent Sam", provider: "AgentSam", legacySource: "internal",
    direction: "inbound", path: "/api/webhooks/internal",
    description: "Legacy internal event endpoint. Internal workflow events should eventually use the canonical event bus directly.",
    events: ["task_complete", "memory_write", "cidi_update", "deploy_complete"],
    received: 0, processed: 0, failed: 0, lastReceived: null, enabled: true,
    secretMode: "Legacy worker environment secret", status: "unverified",
  },
];

const NAV: Array<{ id: Section; label: string; icon: typeof Activity }> = [
  { id: "overview", label: "Overview", icon: Activity },
  { id: "webhooks", label: "Webhooks", icon: Webhook },
  { id: "events", label: "Events", icon: Zap },
  { id: "deliveries", label: "Deliveries", icon: Send },
  { id: "coverage", label: "Coverage", icon: Layers3 },
  { id: "access", label: "Access & keys", icon: KeyRound },
];


const LIFECYCLE_STEPS: Array<[string, string, string, LucideIcon]> = [
  ["01", "Receive", "Provider / API / bridge", ArrowDownLeft],
  ["02", "Verify", "Signature · auth · replay guard", ShieldCheck],
  ["03", "Persist", "Canonical event + dedupe key", FileJson],
  ["04", "Dispatch", "Workflow · agent · tool", Workflow],
  ["05", "Deliver", "Attempts · retry · receipts", Send],
];

const PROVIDER_STATUS = [
  { provider: "OpenAI", state: "Legacy definition only", detail: "Vault credential exists, but no OpenAI plugin installation, webhook adapter or receiver route was found in this SDK checkout.", tone: "attention" },
  { provider: "Completeful", state: "Partial implementation", detail: "Native ensure/list tools and a signed inbound callback route exist.", tone: "partial" },
  { provider: "GitHub", state: "Historical counters", detail: "Legacy endpoint counters exist; current SDK route and event ledger need reconciliation.", tone: "attention" },
  { provider: "Supabase", state: "Processing gap", detail: "102 historical receipts and zero recorded processed events.", tone: "attention" },
  { provider: "Stripe", state: "Legacy definition only", detail: "Endpoint and subscription rows exist; no durable delivery history.", tone: "muted" },
  { provider: "Resend", state: "Legacy definitions", detail: "Two endpoint definitions exist; no current delivery evidence.", tone: "muted" },
  { provider: "Cloudflare", state: "Legacy definition only", detail: "Endpoint definition exists; no current delivery evidence.", tone: "muted" },
  { provider: "Cursor", state: "Legacy definition only", detail: "Endpoint definition exists; no current delivery evidence.", tone: "muted" },
];

const cx = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(" ");
const number = (value: number) => new Intl.NumberFormat().format(value);
const statusText = (endpoint: Endpoint) => {
  if (endpoint.status === "attention") return "Processing gap";
  if (endpoint.status === "historical") return "Historical activity";
  return "Enabled · unverified";
};
const statusClass = (status: Endpoint["status"]) => status === "attention"
  ? "border-amber-500/25 bg-amber-500/10 text-amber-300"
  : status === "historical"
    ? "border-sky-500/25 bg-sky-500/10 text-sky-300"
    : "border-border bg-muted/40 text-muted-foreground";

function MetricCard({ label, value, detail, icon: Icon, tone = "default" }: {
  label: string; value: string; detail: string; icon: typeof Activity; tone?: "default" | "warning";
}) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card/70 px-4 py-3.5">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs text-muted-foreground">{label}</span>
        <Icon className={cx("size-4", tone === "warning" ? "text-amber-400" : "text-muted-foreground")} />
      </div>
      <div className={cx("mt-2 text-2xl font-semibold tracking-tight tabular-nums", tone === "warning" && "text-amber-300")}>{value}</div>
      <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{detail}</p>
    </div>
  );
}

function Pill({ children, tone = "muted" }: { children: React.ReactNode; tone?: "muted" | "green" | "amber" | "blue" }) {
  const tones = {
    muted: "border-border bg-muted/40 text-muted-foreground",
    green: "border-emerald-500/25 bg-emerald-500/10 text-emerald-300",
    amber: "border-amber-500/25 bg-amber-500/10 text-amber-300",
    blue: "border-sky-500/25 bg-sky-500/10 text-sky-300",
  };
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2 py-1 text-[10px] font-medium", tones[tone])}>{children}</span>;
}

function EmptyState({ icon: Icon, title, detail }: { icon: typeof Activity; title: string; detail: string }) {
  return (
    <div className="flex min-h-[280px] flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/10 px-6 py-12 text-center">
      <div className="mb-4 grid size-11 place-items-center rounded-xl border border-border bg-card"><Icon className="size-5 text-muted-foreground" /></div>
      <h3 className="text-sm font-semibold">{title}</h3>
      <p className="mt-2 max-w-lg text-xs leading-5 text-muted-foreground">{detail}</p>
    </div>
  );
}

function EndpointTable({ rows, onSelect, selectedId }: {
  rows: Endpoint[]; onSelect: (id: string) => void; selectedId: string | null;
}) {
  return (
    <div className="overflow-hidden rounded-xl border border-border">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[900px] border-collapse text-left text-xs">
          <thead className="bg-muted/30 text-[10px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="px-4 py-3 font-medium">Endpoint</th>
              <th className="px-4 py-3 font-medium">Direction</th>
              <th className="px-4 py-3 font-medium">Status evidence</th>
              <th className="px-4 py-3 text-right font-medium">Received</th>
              <th className="px-4 py-3 text-right font-medium">Processed</th>
              <th className="px-4 py-3 font-medium">Last event</th>
              <th className="px-4 py-3 text-right font-medium"> </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {rows.map((row) => (
              <tr key={row.id} className={cx("cursor-pointer transition-colors hover:bg-muted/25", selectedId === row.id && "bg-muted/30")} onClick={() => onSelect(row.id)}>
                <td className="px-4 py-3.5">
                  <div className="flex items-center gap-3">
                    <div className="grid size-8 shrink-0 place-items-center rounded-lg border border-border bg-muted/30">
                      {row.provider === "GitHub" ? <GitBranch className="size-4 text-muted-foreground" />
                        : row.provider === "OpenAI" ? <Zap className="size-4 text-muted-foreground" />
                          : row.provider === "AgentSam" ? <Webhook className="size-4 text-muted-foreground" />
                            : <Globe className="size-4 text-muted-foreground" />}
                    </div>
                    <div className="min-w-0">
                      <div className="font-medium text-foreground">{row.name}</div>
                      <div className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground">{row.path}</div>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3.5">
                  <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                    <ArrowDownLeft className="size-3.5" /> Inbound
                  </span>
                </td>
                <td className="px-4 py-3.5"><Pill tone={row.status === "attention" ? "amber" : row.status === "historical" ? "blue" : "muted"}>{statusText(row)}</Pill></td>
                <td className="px-4 py-3.5 text-right font-mono tabular-nums">{number(row.received)}</td>
                <td className="px-4 py-3.5 text-right font-mono tabular-nums">{number(row.processed)}</td>
                <td className="px-4 py-3.5 text-muted-foreground">{row.lastReceived || "Never recorded"}</td>
                <td className="px-4 py-3.5 text-right"><ChevronRight className="ml-auto size-4 text-muted-foreground" /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border bg-muted/15 px-4 py-2.5 text-[10px] text-muted-foreground">
        <span>{rows.length} legacy endpoint definitions · production snapshot</span>
        <span>Counters are historical metadata, not live health checks</span>
      </div>
    </div>
  );
}

function EndpointDetail({ endpoint, onClose, onNotice }: {
  endpoint: Endpoint; onClose: () => void; onNotice: (message: string) => void;
}) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/45" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <aside className="flex h-full w-full max-w-[520px] flex-col border-l border-border bg-background shadow-2xl">
        <div className="flex items-start justify-between border-b border-border px-5 py-4">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Endpoint detail · legacy record</div>
            <h2 className="mt-1 truncate text-lg font-semibold">{endpoint.name}</h2>
            <p className="mt-1 font-mono text-[11px] text-muted-foreground">{endpoint.id}</p>
          </div>
          <button className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground" onClick={onClose} aria-label="Close endpoint details"><X className="size-4" /></button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone={endpoint.status === "attention" ? "amber" : endpoint.status === "historical" ? "blue" : "muted"}>{statusText(endpoint)}</Pill>
            <Pill>{endpoint.provider}</Pill>
            <Pill><ArrowDownLeft className="size-3" /> Inbound</Pill>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div className="rounded-lg border border-border p-3"><div className="text-[10px] text-muted-foreground">Received</div><div className="mt-1 text-lg font-semibold tabular-nums">{number(endpoint.received)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-[10px] text-muted-foreground">Processed</div><div className="mt-1 text-lg font-semibold tabular-nums">{number(endpoint.processed)}</div></div>
            <div className="rounded-lg border border-border p-3"><div className="text-[10px] text-muted-foreground">Failed</div><div className="mt-1 text-lg font-semibold tabular-nums">{number(endpoint.failed)}</div></div>
          </div>
          <section>
            <h3 className="text-xs font-semibold">Receiver</h3>
            <div className="mt-2 rounded-lg border border-border bg-muted/15 p-3">
              <div className="text-[10px] text-muted-foreground">Configured route</div>
              <div className="mt-1 break-all font-mono text-xs">{endpoint.path}</div>
              <div className="mt-3 text-[10px] text-muted-foreground">Last recorded event</div>
              <div className="mt-1 text-xs">{endpoint.lastReceived || "No event has been recorded"}</div>
            </div>
          </section>
          <section>
            <h3 className="text-xs font-semibold">Subscribed event types</h3>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {endpoint.events.map((event) => <span key={event} className="rounded-md border border-border bg-muted/20 px-2 py-1 font-mono text-[10px] text-muted-foreground">{event}</span>)}
            </div>
          </section>
          <section>
            <h3 className="text-xs font-semibold">Security configuration</h3>
            <div className="mt-2 flex items-center gap-2 rounded-lg border border-border p-3">
              <LockKeyhole className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <div className="text-xs font-medium">{endpoint.secretMode}</div>
                <div className="mt-0.5 text-[10px] text-muted-foreground">The secret value is deliberately not displayed in this audit preview.</div>
              </div>
            </div>
          </section>
          <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-5 text-amber-200/90">
            {endpoint.description}
          </div>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-border p-4">
          <button onClick={() => onNotice("Preview only: endpoint testing is not connected to a provider API yet.")} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-muted"><Play className="size-3.5" /> Test endpoint</button>
          <button onClick={() => onNotice("Preview only: secret rotation will be wired through the provider adapter and Vault, including the optional 24-hour overlap window.")} className="inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-medium hover:bg-muted"><RotateCcw className="size-3.5" /> Rotate secret</button>
          <button onClick={() => onNotice("Preview only: endpoint deletion is not connected. The real flow will confirm provider-side deletion and preserve the audit trail.")} className="inline-flex items-center gap-2 rounded-lg border border-rose-500/25 px-3 py-2 text-xs font-medium text-rose-300 hover:bg-rose-500/10"><Trash2 className="size-3.5" /> Delete</button>
          <button onClick={() => onNotice("Preview only: configuration changes are not being written to production.")} className="ml-auto inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground"><SlidersHorizontal className="size-3.5" /> Configure</button>
        </div>
      </aside>
    </div>
  );
}

function CreateWebhookDialog({ onClose, onNotice }: { onClose: () => void; onNotice: (message: string) => void }) {
  const [direction, setDirection] = useState<Direction>("inbound");
  const [provider, setProvider] = useState("OpenAI");
  const [name, setName] = useState("OpenAI response events");
  const [url, setUrl] = useState("");
  const [selectedEvents, setSelectedEvents] = useState<string[]>(["response.completed", "response.failed"]);
  const [review, setReview] = useState(false);
  const events = provider === "OpenAI" ? OPENAI_EVENTS : ["*","workflow.completed","workflow.failed","agent.run.completed","tool.execution.failed"];
  const toggleEvent = (event: string) => setSelectedEvents((current) => current.includes(event) ? current.filter((item) => item !== event) : [...current, event]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="flex max-h-[92vh] w-full max-w-[760px] flex-col overflow-hidden rounded-2xl border border-border bg-background shadow-2xl">
        <div className="flex items-start justify-between border-b border-border px-5 py-4">
          <div>
            <div className="text-[10px] uppercase tracking-wider text-muted-foreground">Webhook setup</div>
            <h2 className="mt-1 text-lg font-semibold">{review ? "Review configuration" : "Create webhook"}</h2>
            <p className="mt-1 text-xs text-muted-foreground">One setup flow for provider-managed inbound subscriptions and AgentSam outbound destinations.</p>
          </div>
          <button onClick={onClose} className="rounded-lg p-2 text-muted-foreground hover:bg-muted" aria-label="Close create webhook dialog"><X className="size-4" /></button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {!review ? (
            <>
              <div>
                <label className="mb-2 block text-xs font-medium">Direction</label>
                <div className="grid grid-cols-2 gap-2">
                  <button onClick={() => setDirection("inbound")} className={cx("rounded-xl border p-3 text-left transition-colors", direction === "inbound" ? "border-primary/60 bg-primary/5" : "border-border hover:bg-muted/30")}>
                    <div className="flex items-center gap-2 text-sm font-medium"><ArrowDownLeft className="size-4" /> Receive events</div>
                    <p className="mt-1 text-[11px] leading-4 text-muted-foreground">A provider or external system sends events to AgentSam.</p>
                  </button>
                  <button onClick={() => setDirection("outbound")} className={cx("rounded-xl border p-3 text-left transition-colors", direction === "outbound" ? "border-primary/60 bg-primary/5" : "border-border hover:bg-muted/30")}>
                    <div className="flex items-center gap-2 text-sm font-medium"><ArrowUpRight className="size-4" /> Send events</div>
                    <p className="mt-1 text-[11px] leading-4 text-muted-foreground">AgentSam delivers selected events to your HTTPS destination.</p>
                  </button>
                </div>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium">Provider</span>
                  <select value={provider} onChange={(event) => { setProvider(event.target.value); setSelectedEvents(event.target.value === "OpenAI" ? ["response.completed"] : ["*"]); }} className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-primary">
                    {["OpenAI","GitHub","Stripe","Shopify","Cloudflare","Resend","Supabase","Custom"].map((item) => <option key={item}>{item}</option>)}
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium">Display name</span>
                  <input value={name} onChange={(event) => setName(event.target.value)} placeholder="e.g. Production response events" className="h-10 w-full rounded-lg border border-border bg-card px-3 text-xs outline-none focus:border-primary" />
                </label>
              </div>
              {direction === "outbound" ? (
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium">Destination HTTPS URL</span>
                  <input value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://your-service.example.com/webhooks/agentsam" className="h-10 w-full rounded-lg border border-border bg-card px-3 font-mono text-xs outline-none focus:border-primary" />
                  <span className="mt-1.5 block text-[10px] text-muted-foreground">AgentSam will sign each delivery with a destination-specific secret stored in Vault.</span>
                </label>
              ) : (
                <div className="rounded-xl border border-border bg-muted/15 p-3">
                  <div className="flex items-center gap-2 text-xs font-medium"><Globe className="size-4 text-muted-foreground" /> Provider-managed receiver</div>
                  <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">
                    AgentSam generates the receiving URL. For OpenAI, the setup adapter will create a provider-side webhook using <span className="font-mono">POST /v1/webhook_endpoints</span>, then save the returned endpoint ID and signing secret.
                  </p>
                  {provider === "OpenAI" && <div className="mt-2 space-y-1.5"><div className="flex items-center gap-2 text-[10px]"><Pill tone="green"><CheckCircle2 className="size-3" /> OpenAI key in Vault</Pill><span className="text-muted-foreground">Project API credential · active</span></div><p className="text-[10px] leading-4 text-amber-300">The Vault credential is not yet attached to an OpenAI plugin installation. The provider adapter must resolve it through the plugin connection before creation is enabled.</p></div>}
                </div>
              )}
              <div>
                <div className="mb-2 flex items-center justify-between gap-3">
                  <label className="text-xs font-medium">Event types</label>
                  <span className="text-[10px] text-muted-foreground">{selectedEvents.length} selected</span>
                </div>
                <div className="max-h-44 overflow-y-auto rounded-xl border border-border p-2">
                  <div className="grid gap-1 sm:grid-cols-2">
                    {events.map((event) => (
                      <label key={event} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-[10px] hover:bg-muted/40">
                        <input type="checkbox" checked={selectedEvents.includes(event)} onChange={() => toggleEvent(event)} className="size-3.5 accent-current" />
                        <span className="font-mono">{event}</span>
                      </label>
                    ))}
                  </div>
                </div>
                <p className="mt-1.5 text-[10px] text-muted-foreground">Event choices come from the provider adapter's advertised capabilities, not a universal hard-coded event list.</p>
              </div>
              <div className="rounded-xl border border-border bg-muted/15 p-3">
                <div className="flex items-center gap-2 text-xs font-medium"><ShieldCheck className="size-4 text-muted-foreground" /> Security and delivery policy</div>
                <div className="mt-2 grid gap-2 text-[11px] text-muted-foreground sm:grid-cols-2">
                  <div>• Verify provider signatures before accepting events</div>
                  <div>• Deduplicate provider event IDs</div>
                  <div>• Store signing secrets encrypted in Vault</div>
                  <div>• Persist delivery attempts and retry history</div>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <div className="rounded-xl border border-border p-4">
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">Configuration summary</div>
                <div className="mt-3 grid grid-cols-2 gap-4 text-xs">
                  <div><div className="text-[10px] text-muted-foreground">Direction</div><div className="mt-1 font-medium">{direction === "inbound" ? "Receive events" : "Send events"}</div></div>
                  <div><div className="text-[10px] text-muted-foreground">Provider</div><div className="mt-1 font-medium">{provider}</div></div>
                  <div><div className="text-[10px] text-muted-foreground">Name</div><div className="mt-1 font-medium">{name || "Untitled webhook"}</div></div>
                  <div><div className="text-[10px] text-muted-foreground">Event types</div><div className="mt-1 font-medium">{selectedEvents.length} selected</div></div>
                </div>
                {url && <div className="mt-3 break-all font-mono text-[10px] text-muted-foreground">{url}</div>}
              </div>
              <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-5 text-amber-200/90">
                This is a local design preview. No provider endpoint will be created and no production configuration will be changed until the shared webhook API is implemented.
              </div>
            </div>
          )}
        </div>
        <div className="flex items-center justify-between border-t border-border px-5 py-4">
          {review ? <button onClick={() => setReview(false)} className="rounded-lg border border-border px-3 py-2 text-xs hover:bg-muted">Back to setup</button> : <span className="text-[10px] text-muted-foreground">Secrets are never entered into this form.</span>}
          {review
            ? <button onClick={() => { onNotice("Preview saved locally in this design only. No webhook or provider API call was created."); onClose(); }} className="rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground">Finish preview</button>
            : <button disabled={!name.trim() || selectedEvents.length === 0 || (direction === "outbound" && !url.trim())} onClick={() => setReview(true)} className="rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground disabled:cursor-not-allowed disabled:opacity-40">Review setup <ArrowRight className="ml-1 inline size-3.5" /></button>}
        </div>
      </div>
    </div>
  );
}

export function OperationsControlPlanePage() {
  const [section, setSection] = useState<Section>("overview");
  const [search, setSearch] = useState("");
  const [providerFilter, setProviderFilter] = useState("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const selectedEndpoint = ENDPOINTS.find((endpoint) => endpoint.id === selectedId) || null;
  const filteredEndpoints = useMemo(() => ENDPOINTS.filter((endpoint) => {
    const matchesSearch = !search || [endpoint.name, endpoint.provider, endpoint.path, endpoint.id].join(" ").toLowerCase().includes(search.toLowerCase());
    const matchesProvider = providerFilter === "all" || endpoint.provider === providerFilter;
    return matchesSearch && matchesProvider;
  }), [search, providerFilter]);

  const received = ENDPOINTS.reduce((sum, endpoint) => sum + endpoint.received, 0);
  const processed = ENDPOINTS.reduce((sum, endpoint) => sum + endpoint.processed, 0);
  const needsAttention = ENDPOINTS.filter((endpoint) => endpoint.status === "attention").length;

  return (
    <main className="min-h-full bg-background text-foreground">
      <div className="mx-auto max-w-[1600px] px-5 py-6 lg:px-8">
        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="mb-2 flex items-center gap-2 text-[10px] text-muted-foreground"><span>Studio</span><ChevronRight className="size-3" /><span>Operations</span></div>
            <div className="flex items-center gap-3">
              <div className="grid size-10 place-items-center rounded-xl border border-border bg-card"><Activity className="size-5" /></div>
              <div>
                <h1 className="text-2xl font-semibold tracking-tight">Operations</h1>
                <p className="mt-1 text-xs text-muted-foreground">Event pipeline, webhook configuration, delivery reliability and access.</p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Pill tone="amber"><CircleDot className="size-3" /> Audit preview · not live telemetry</Pill>
            <button onClick={() => setNotice("This preview uses a read-only production snapshot. Live refresh will be connected after the canonical API is implemented.")} className="inline-flex items-center gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs hover:bg-muted"><RefreshCw className="size-3.5" /> Refresh</button>
            <button onClick={() => setCreateOpen(true)} className="inline-flex items-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-medium text-primary-foreground"><Plus className="size-3.5" /> Create webhook</button>
          </div>
        </header>

        <div className="mt-6 flex gap-1 overflow-x-auto border-b border-border pb-px">
          {NAV.map(({ id, label, icon: Icon }) => (
            <button key={id} onClick={() => setSection(id)} className={cx("inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-3 text-xs transition-colors", section === id ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
              <Icon className="size-3.5" /> {label}
            </button>
          ))}
        </div>

        {notice && (
          <div className="mt-4 flex items-start justify-between gap-3 rounded-lg border border-sky-500/20 bg-sky-500/5 px-3 py-2.5 text-xs text-sky-200">
            <span>{notice}</span><button onClick={() => setNotice(null)} aria-label="Dismiss notice"><X className="size-3.5" /></button>
          </div>
        )}

        {section === "overview" && (
          <div className="mt-5 space-y-5">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
              <MetricCard label="Endpoint definitions" value="9" detail="Legacy provider endpoint records" icon={Webhook} />
              <MetricCard label="Historical receipts" value={number(received)} detail="Lifetime counters stored on old endpoints" icon={ArrowDownLeft} />
              <MetricCard label="Historical processed" value={number(processed)} detail="Not independently traceable to event rows" icon={CheckCircle2} />
              <MetricCard label="Canonical event records" value="0" detail="agentsam_webhook_events is empty" icon={FileJson} tone="warning" />
              <MetricCard label="Delivery executions" value="0" detail="No webhook delivery-attempt history" icon={Send} tone="warning" />
            </div>

            <div className="rounded-xl border border-amber-500/20 bg-amber-500/5 p-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" />
                <div>
                  <div className="text-xs font-semibold text-amber-100">The existing counters are not proof of a working event pipeline</div>
                  <p className="mt-1 max-w-5xl text-xs leading-5 text-amber-100/75">
                    Production has 9 legacy endpoint definitions and 18 legacy subscriptions. The old endpoint counters report {number(received)} receipts, but the intended event ledger has zero rows and still carries legacy tenant_id ownership with nullable account_id. The generic delivery execution table has zero rows, and the current SDK runtime does not expose a provider-independent webhook API.
                  </p>
                </div>
              </div>
            </div>

            <div className="grid gap-4 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,0.85fr)]">
              <section className="rounded-xl border border-border bg-card/60">
                <div className="flex items-center justify-between border-b border-border px-4 py-3">
                  <div><h2 className="text-sm font-semibold">Endpoint activity</h2><p className="mt-0.5 text-[10px] text-muted-foreground">Historical provider counters · not a live time series</p></div>
                  <button onClick={() => setSection("webhooks")} className="text-[11px] text-muted-foreground hover:text-foreground">View endpoints <ArrowUpRight className="ml-1 inline size-3" /></button>
                </div>
                <div className="divide-y divide-border">
                  {ENDPOINTS.filter((endpoint) => endpoint.received > 0).map((endpoint) => (
                    <button key={endpoint.id} onClick={() => { setSelectedId(endpoint.id); setSection("webhooks"); }} className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/20">
                      <div className="min-w-0"><div className="text-xs font-medium">{endpoint.name}</div><div className="mt-1 text-[10px] text-muted-foreground">Last recorded event · {endpoint.lastReceived}</div></div>
                      <div className="shrink-0 text-right"><div className="font-mono text-sm tabular-nums">{number(endpoint.received)}</div><div className="text-[10px] text-muted-foreground">received</div></div>
                    </button>
                  ))}
                  <div className="px-4 py-3 text-[10px] text-muted-foreground">7 other configured endpoints have no recorded receipts.</div>
                </div>
              </section>

              <section className="rounded-xl border border-border bg-card/60">
                <div className="border-b border-border px-4 py-3"><h2 className="text-sm font-semibold">Needs investigation</h2><p className="mt-0.5 text-[10px] text-muted-foreground">Based on the current production snapshot</p></div>
                <div className="space-y-3 p-4">
                  <div className="flex gap-3"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" /><div><div className="text-xs font-medium">Supabase events not processed</div><p className="mt-1 text-[10px] leading-4 text-muted-foreground">102 received · 0 processed · last recorded May 24, 2026.</p></div></div>
                  <div className="flex gap-3"><AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-300" /><div><div className="text-xs font-medium">OpenAI endpoint is unverified</div><p className="mt-1 text-[10px] leading-4 text-muted-foreground">Legacy definition exists, but no OpenAI webhook receiver was found in this SDK checkout.</p></div></div>
                  <div className="flex gap-3"><Clock3 className="mt-0.5 size-4 shrink-0 text-sky-300" /><div><div className="text-xs font-medium">GitHub activity is historical</div><p className="mt-1 text-[10px] leading-4 text-muted-foreground">22,984 received and processed in old counters; last recorded May 4, 2026.</p></div></div>
                  <div className="flex gap-3"><ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-300" /><div><div className="text-xs font-medium">Legacy subscriptions have no fire history</div><p className="mt-1 text-[10px] leading-4 text-muted-foreground">18 configured rules · zero recorded fires · zero generic hook executions.</p></div></div>
                </div>
              </section>
            </div>

            <section className="rounded-xl border border-border bg-card/60 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div><h2 className="text-sm font-semibold">Canonical event lifecycle</h2><p className="mt-0.5 text-[10px] text-muted-foreground">The path every provider and transport should use</p></div>
                <Pill tone="amber">Target architecture · not yet wired end to end</Pill>
              </div>
              <div className="mt-4 grid gap-2 md:grid-cols-5">
                {LIFECYCLE_STEPS.map(([step, title, detail, StepIcon]) => (
                  <div key={step} className="rounded-lg border border-border bg-muted/15 p-3"><div className="flex items-center justify-between"><span className="font-mono text-[10px] text-muted-foreground">{step}</span><StepIcon className="size-4 text-muted-foreground" /></div><div className="mt-3 text-xs font-semibold">{title}</div><div className="mt-1 text-[10px] leading-4 text-muted-foreground">{detail}</div></div>
                ))}
              </div>
            </section>
          </div>
        )}

        {section === "webhooks" && (
          <div className="mt-5 space-y-4">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div><h2 className="text-lg font-semibold">Webhook endpoints</h2><p className="mt-1 text-xs text-muted-foreground">Inbound provider registrations and outbound customer destinations belong in one managed control plane, with direction made explicit.</p></div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative"><Search className="absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search endpoints" className="h-9 w-48 rounded-lg border border-border bg-card pl-9 pr-3 text-xs outline-none focus:border-primary" /></div>
                <select value={providerFilter} onChange={(event) => setProviderFilter(event.target.value)} className="h-9 rounded-lg border border-border bg-card px-3 text-xs"><option value="all">All providers</option>{[...new Set(ENDPOINTS.map((endpoint) => endpoint.provider))].map((provider) => <option key={provider}>{provider}</option>)}</select>
                <button onClick={() => setNotice("Provider test calls will be enabled after provider adapters and the shared webhook API are connected.")} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-xs hover:bg-muted"><Play className="size-3.5" /> Test selected</button>
              </div>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <MetricCard label="Configured" value="9" detail="All are legacy endpoint rows" icon={Webhook} />
              <MetricCard label="With historical traffic" value="2" detail="GitHub and Supabase only" icon={Activity} />
              <MetricCard label="Require attention" value={String(needsAttention + 1)} detail="Includes unverified OpenAI setup" icon={AlertTriangle} tone="warning" />
            </div>
            <EndpointTable rows={filteredEndpoints} onSelect={setSelectedId} selectedId={selectedId} />
            <div className="flex items-start gap-2 rounded-lg border border-border bg-muted/15 p-3 text-[10px] leading-4 text-muted-foreground">
              <Filter className="mt-0.5 size-3.5 shrink-0" /> These are the 9 rows from the legacy <span className="font-mono">webhook_endpoints</span> table. The new account-owned <span className="font-mono">agentsam_webhooks</span> registry currently has zero records.
            </div>
          </div>
        )}

        {section === "events" && (
          <div className="mt-5 space-y-4">
            <div><h2 className="text-lg font-semibold">Event explorer</h2><p className="mt-1 text-xs text-muted-foreground">Every accepted event should be searchable, deduplicated and traceable to its source.</p></div>
            <div className="flex flex-wrap gap-2"><Pill>All providers</Pill><Pill>All event types</Pill><Pill>All statuses</Pill><Pill>Last 30 days</Pill></div>
            <EmptyState icon={FileJson} title="No canonical webhook events recorded" detail="The production agentsam_webhook_events ledger currently contains zero rows. Its schema still requires legacy tenant_id while account_id is nullable. Old endpoint counters cannot reconstruct event payloads, signatures, headers or processing history. The explorer will populate after ingress writes to the normalized account-owned event ledger." />
          </div>
        )}

        {section === "deliveries" && (
          <div className="mt-5 space-y-4">
            <div><h2 className="text-lg font-semibold">Delivery attempts</h2><p className="mt-1 text-xs text-muted-foreground">Inspect each destination attempt, response, retry schedule and replay outcome.</p></div>
            <div className="grid gap-3 sm:grid-cols-3">
              <MetricCard label="Delivery records" value="0" detail="No generic webhook attempt ledger" icon={Send} tone="warning" />
              <MetricCard label="Legacy subscriptions" value="18" detail="All show zero recorded fires" icon={Workflow} />
              <MetricCard label="Legacy hook executions" value="0" detail="The old webhook execution table is empty" icon={Activity} tone="warning" />
            </div>
            <EmptyState icon={Send} title="No inspectable delivery attempts" detail="A delivery explorer needs one durable row per event × destination, plus an append-only attempt history with request time, response status, latency, error and next retry. The current endpoint counters are not enough to support replay." />
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3 text-xs leading-5 text-amber-100/80">
              Schema warning: legacy hook_executions declares a foreign key to webhook_events, but that table is absent from the production schema. agentsam_webhook_events exists separately. This should be repaired as part of the consolidation, not hidden by the UI.
            </div>
          </div>
        )}

        {section === "coverage" && (
          <div className="mt-5 space-y-4">
            <div><h2 className="text-lg font-semibold">Provider coverage</h2><p className="mt-1 text-xs text-muted-foreground">Configuration, authentication, event ingestion and execution are separate health dimensions.</p></div>
            <div className="overflow-hidden rounded-xl border border-border">
              <table className="w-full min-w-[720px] text-left text-xs">
                <thead className="bg-muted/30 text-[10px] uppercase tracking-wide text-muted-foreground"><tr><th className="px-4 py-3 font-medium">Provider</th><th className="px-4 py-3 font-medium">Current implementation evidence</th><th className="px-4 py-3 font-medium">Coverage</th></tr></thead>
                <tbody className="divide-y divide-border">{PROVIDER_STATUS.map((item) => <tr key={item.provider}><td className="px-4 py-3 font-medium">{item.provider}</td><td className="px-4 py-3 text-muted-foreground">{item.detail}</td><td className="px-4 py-3"><Pill tone={item.tone === "attention" ? "amber" : item.tone === "partial" ? "blue" : "muted"}>{item.state}</Pill></td></tr>)}</tbody>
              </table>
            </div>
            <div className="grid gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-border p-4"><div className="flex items-center gap-2 text-xs font-semibold"><Workflow className="size-4 text-muted-foreground" /> Internal workflow triggers</div><p className="mt-2 text-[11px] leading-5 text-muted-foreground">The workflow trigger catalog already includes generic webhook, GitHub push, API, scheduled and hook triggers. These should consume the canonical event envelope rather than create another provider-specific trigger engine.</p></div>
              <div className="rounded-xl border border-border p-4"><div className="flex items-center gap-2 text-xs font-semibold"><Code2 className="size-4 text-muted-foreground" /> AgentSam runtime hooks</div><p className="mt-2 text-[11px] leading-5 text-muted-foreground">The 88 agentsam_hook rows and 45 agentsam_hook_execution rows belong to a separate AgentSam system/browser/runtime hook registry; the 45 recorded executions are successful post_deploy receipts. Keep that runtime distinct from HTTP webhooks, and bridge its emitted events into the canonical event bus where appropriate.</p></div>
            </div>
          </div>
        )}

        {section === "access" && (
          <div className="mt-5 space-y-4">
            <div><h2 className="text-lg font-semibold">Access & signing secrets</h2><p className="mt-1 text-xs text-muted-foreground">Three credential domains, three different jobs. They must never be interchangeable.</p></div>
            <div className="grid gap-3 xl:grid-cols-3">
              <div className="rounded-xl border border-border bg-card/60 p-4">
                <div className="flex items-center justify-between"><div className="flex items-center gap-2 text-xs font-semibold"><KeyRound className="size-4" /> AGENTSAM_API_KEY</div><Pill tone="green">3 active</Pill></div>
                <div className="mt-2 font-mono text-xs text-muted-foreground">aak_••••••••••••</div>
                <p className="mt-3 text-[11px] leading-5 text-muted-foreground">Developer, CLI, CI and application access to AgentSam APIs. Existing keys are account-scoped and hashed in agentsam_api_credentials.</p>
                <div className="mt-3 text-[10px] text-muted-foreground">6 total on your account · 3 revoked</div>
                <div className="mt-3 flex flex-wrap gap-1.5">{["webhooks:read","webhooks:write","webhooks:test","webhooks:replay","webhooks:secrets:rotate","events:read","events:publish"].map((scope) => <span key={scope} className="rounded-md border border-border bg-muted/20 px-2 py-1 font-mono text-[9px]">{scope}</span>)}</div>
                <p className="mt-2 text-[10px] text-amber-300">Proposed scopes · not yet present on existing keys</p>
              </div>
              <div className="rounded-xl border border-border bg-card/60 p-4">
                <div className="flex items-center justify-between"><div className="flex items-center gap-2 text-xs font-semibold"><Server className="size-4" /> AGENTSAM_BRIDGE_KEY</div><Pill tone="amber">0 active</Pill></div>
                <div className="mt-2 font-mono text-xs text-muted-foreground">brk_••••••••••••</div>
                <p className="mt-3 text-[11px] leading-5 text-muted-foreground">Machine/runtime bootstrap authority. Use it to enroll a device, then exchange it for a connection-specific credential. Do not use it as a general public API key.</p>
                <div className="mt-3 rounded-lg border border-border bg-muted/20 p-2 text-[10px] leading-4 text-muted-foreground">Existing terminal_enrollment_tokens and terminal_connection_credentials provide the foundation for one-time enrollment and per-connection rotation.</div>
              </div>
              <div className="rounded-xl border border-border bg-card/60 p-4">
                <div className="flex items-center gap-2 text-xs font-semibold"><ShieldCheck className="size-4" /> Provider & webhook secrets</div>
                <div className="mt-3 space-y-3">
                  <div><div className="text-xs font-medium">OpenAI provider credential</div><div className="mt-1"><Pill tone="green">Vault record active</Pill></div><div className="mt-1 text-[10px] text-muted-foreground">No OpenAI plugin installation is registered yet.</div></div>
                  <div><div className="text-xs font-medium">Webhook signing secret</div><div className="mt-1 text-[10px] leading-4 text-muted-foreground">Unique per endpoint; encrypted in Vault; shown only at creation or rotation.</div></div>
                  <div><div className="text-xs font-medium">OpenAI admin key</div><div className="mt-1 text-[10px] leading-4 text-muted-foreground">Separate organization-admin authority. Not required for ordinary project webhook endpoint CRUD.</div></div>
                </div>
              </div>
            </div>
            <div className="rounded-xl border border-border p-4">
              <h3 className="text-xs font-semibold">Credential boundary</h3>
              <div className="mt-3 grid gap-2 text-[11px] md:grid-cols-3">
                <div className="rounded-lg bg-muted/20 p-3"><div className="font-mono font-semibold">aak_</div><div className="mt-1 text-muted-foreground">Calls AgentSam API</div></div>
                <div className="rounded-lg bg-muted/20 p-3"><div className="font-mono font-semibold">brk_ → tcc_</div><div className="mt-1 text-muted-foreground">Enrolls and authenticates a machine connection</div></div>
                <div className="rounded-lg bg-muted/20 p-3"><div className="font-mono font-semibold">whsec_ / provider secret</div><div className="mt-1 text-muted-foreground">Authenticates webhook payloads or signs outbound deliveries</div></div>
              </div>
            </div>
          </div>
        )}

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4 text-[10px] text-muted-foreground">
          <span>Operations control plane · local design preview</span>
          <span>Production D1 snapshot inspected Dec 5, 2026 · mutations disabled</span>
        </footer>
      </div>

      {selectedEndpoint && section === "webhooks" && <EndpointDetail endpoint={selectedEndpoint} onClose={() => setSelectedId(null)} onNotice={setNotice} />}
      {createOpen && <CreateWebhookDialog onClose={() => setCreateOpen(false)} onNotice={setNotice} />}
    </main>
  );
}
