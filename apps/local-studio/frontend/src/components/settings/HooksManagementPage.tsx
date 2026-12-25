import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import {
  Activity, AlertCircle, ArrowUpRight, Check, ChevronRight, Clock3,
  LoaderCircle, LockKeyhole, Pause, Play, Plus, RefreshCw, Search, Settings2,
  Trash2, Workflow, X, Zap,
} from "lucide-react";
import { toast } from "sonner";
import { studioHooksApi } from "./localStudioSettingsHost";

type HookRecord = {
  id: string; name: string; subtitle: string; description?: string;
  status: "healthy" | "attention" | "blocked" | "unknown";
  meta: string; enabled: boolean; readOnly: boolean; canToggle?: boolean; trigger: string;
  provider: string; handlerType: string; eventType: string | null;
  runCount: number; lastRunAt: string | null; lastStatus: string | null;
  lastDurationMs?: number | null; priority: number; workflowId: string | null;
  workflowName?: string | null;
};
type WorkflowOption = { id: string; name: string; workflowKey: string; revision: number; accountId: string; accountName: string };
type ExecutionRecord = {
  id: string; status: string; eventType: string | null; action: string | null;
  actor: string | null; targetType: string | null; targetId: string | null;
  workflowRunId: string | null; durationMs: number | null; ranAt: string | null;
};
type Draft = {
  id?: string; name: string; description: string; eventType: string;
  handlerType: "log_only" | "workflow"; workflowId: string;
  priority: number; enabled: boolean;
};

const EVENT_OPTIONS = [
  { value: "workflow.started", label: "When a workflow starts", detail: "Runs after a published workflow begins." },
  { value: "workflow.completed", label: "When a workflow completes", detail: "Runs after a workflow saves its successful output." },
  { value: "workflow.failed", label: "When a workflow fails", detail: "Runs after a workflow records a failed run." },
];
// The server supplies the supported event catalog; keep workflow options for older servers.
const EMPTY_DRAFT: Draft = {
  name: "", description: "", eventType: "workflow.completed",
  handlerType: "log_only", workflowId: "", priority: 100, enabled: true,
};
const cx = (...values: Array<string | false | null | undefined>) => values.filter(Boolean).join(" ");
function formatDate(value?: string | null) {
  if (!value) return "No executions yet";
  const date = new Date(value.includes("T") ? value : value.replace(" ", "T") + "Z");
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date);
}
function duration(value?: number | null) {
  if (value == null) return "—";
  return value < 1000 ? `${Math.round(value)} ms` : `${(value / 1000).toFixed(1)} s`;
}
function statusLabel(hook: HookRecord) {
  if (!hook.enabled) return "Paused";
  if (hook.status === "attention") return "Needs attention";
  if (hook.runCount === 0) return "Ready · no runs";
  return "Active";
}
function StatusPill({ hook }: { hook: HookRecord }) {
  const tone = !hook.enabled ? "border-border bg-muted/50 text-muted-foreground"
    : hook.status === "attention" ? "border-amber-500/25 bg-amber-500/10 text-amber-300"
      : "border-emerald-500/25 bg-emerald-500/10 text-emerald-300";
  return <span className={cx("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[10px] font-medium", tone)}>
    <span className={cx("size-1.5 rounded-full", !hook.enabled ? "bg-muted-foreground" : hook.status === "attention" ? "bg-amber-400" : "bg-emerald-400")} />
    {statusLabel(hook)}
  </span>;
}
function Metric({ label, value, detail, icon: Icon }: { label: string; value: number; detail: string; icon: typeof Zap }) {
  return <div className="rounded-xl border border-border/80 bg-card px-4 py-3.5">
    <div className="flex items-center justify-between gap-3">
      <span className="text-[11px] font-medium text-muted-foreground">{label}</span>
      <Icon className="size-4 text-muted-foreground" />
    </div>
    <div className="mt-2 flex items-baseline gap-2">
      <span className="text-[25px] font-semibold tracking-tight tabular-nums">{value}</span>
      <span className="text-[10px] text-muted-foreground">{detail}</span>
    </div>
  </div>;
}
function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return <label className="block space-y-1.5">
    <span className="block text-[11px] font-medium text-foreground">{label}</span>
    {children}
    {hint ? <span className="block text-[10px] leading-4 text-muted-foreground">{hint}</span> : null}
  </label>;
}
const inputClass = "h-10 w-full rounded-lg border border-border bg-background px-3 text-[12px] text-foreground outline-none transition placeholder:text-muted-foreground/70 focus:border-foreground/40 focus:ring-2 focus:ring-foreground/5";
const selectClass = `${inputClass} pr-8`;
const buttonClass = "inline-flex h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 text-[11px] font-medium text-foreground transition hover:bg-muted disabled:pointer-events-none disabled:opacity-45";

export function HooksManagementPage() {
  const [hooks, setHooks] = useState<HookRecord[]>([]);
  const [eventOptions, setEventOptions] = useState(EVENT_OPTIONS);
  const eventLabels = Object.fromEntries(eventOptions.map(item => [item.value, item.label.replace("When a ", "").replace("When ", "")]));
  const [workflows, setWorkflows] = useState<WorkflowOption[]>([]);
  const [executions, setExecutions] = useState<ExecutionRecord[]>([]);
  const [access, setAccess] = useState({ create: false, update: false, remove: false, toggle: false });
  const [selectedId, setSelectedId] = useState("");
  const [filter, setFilter] = useState<"all" | "active" | "paused" | "attention">("all");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [editor, setEditor] = useState<Draft | null>(null);
  const [confirmArchive, setConfirmArchive] = useState(false);

  const refresh = useCallback(async (quiet = false) => {
    if (quiet) setRefreshing(true); else setLoading(true);
    setError("");
    try {
      const [list, workflowList] = await Promise.all([studioHooksApi.list(), studioHooksApi.workflows()]);
      const next = (list.hooks || []) as HookRecord[];
      setHooks(next);
      setEventOptions(list.events?.length ? list.events : EVENT_OPTIONS);
      setAccess(list.access || { create: false, update: false, remove: false, toggle: false });
      setWorkflows((workflowList.workflows || []) as WorkflowOption[]);
      setSelectedId(current => next.some(item => item.id === current) ? current : next[0]?.id || "");
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "hooks_unavailable";
      setError(message);
      if (!quiet) toast.error("Couldn't load hooks", { description: message });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const selected = hooks.find(item => item.id === selectedId) || null;
  useEffect(() => {
    let cancelled = false;
    if (!selected) { setExecutions([]); return; }
    setExecutions([]);
    void studioHooksApi.executions(selected.id).then(result => {
      if (!cancelled) setExecutions((result.executions || []) as ExecutionRecord[]);
    }).catch(() => {
      if (!cancelled) setExecutions([]);
    });
    return () => { cancelled = true; };
  }, [selected?.id]);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return hooks.filter(hook => {
      if (filter === "active" && !hook.enabled) return false;
      if (filter === "paused" && hook.enabled) return false;
      if (filter === "attention" && hook.status !== "attention") return false;
      if (!needle) return true;
      return [hook.name, hook.description, hook.eventType, hook.provider, hook.handlerType, hook.workflowName]
        .some(value => String(value || "").toLowerCase().includes(needle));
    });
  }, [hooks, filter, search]);

  const activeCount = hooks.filter(item => item.enabled).length;
  const pausedCount = hooks.length - activeCount;
  const attentionCount = hooks.filter(item => item.status === "attention").length;

  const openCreate = () => { setConfirmArchive(false); setEditor({ ...EMPTY_DRAFT }); };
  const openEdit = (hook: HookRecord) => {
    setConfirmArchive(false);
    setEditor({ id: hook.id, name: hook.name, description: hook.description || "",
      eventType: hook.eventType || "workflow.completed",
      handlerType: hook.handlerType === "workflow" ? "workflow" : "log_only",
      workflowId: hook.workflowId || "", priority: hook.priority || 100, enabled: hook.enabled });
  };
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!editor) return;
    if (editor.handlerType === "workflow" && !editor.workflowId) {
      toast.error("Choose a published workflow to run."); return;
    }
    setSaving(true);
    try {
      const payload = { name: editor.name, description: editor.description, eventType: editor.eventType,
        handlerType: editor.handlerType, workflowId: editor.handlerType === "workflow" ? editor.workflowId : null,
        priority: editor.priority, enabled: editor.enabled };
      let savedId = editor.id;
      if (editor.id) await studioHooksApi.update(editor.id, payload);
      else savedId = (await studioHooksApi.create(payload)).id;
      toast.success(editor.id ? "Hook updated" : "Hook created", {
        description: editor.handlerType === "workflow" ? "The selected published workflow will run when this event occurs." : "This hook will record matching events in its execution history.",
      });
      setEditor(null);
      if (savedId) setSelectedId(savedId);
      await refresh(true);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "hook_save_failed";
      toast.error("Couldn't save hook", { description: message });
    } finally { setSaving(false); }
  };
  const toggle = async (hook: HookRecord) => {
    try {
      await studioHooksApi.toggle(hook.id, !hook.enabled);
      toast.success(hook.enabled ? "Hook paused" : "Hook enabled");
      await refresh(true);
    } catch (cause) { toast.error("Couldn't update hook", { description: cause instanceof Error ? cause.message : "hook_update_failed" }); }
  };
  const archive = async (hook: HookRecord) => {
    try {
      await studioHooksApi.archive(hook.id);
      toast.success("Hook removed", { description: "Its execution history remains preserved." });
      setConfirmArchive(false);
      await refresh(true);
    } catch (cause) { toast.error("Couldn't remove hook", { description: cause instanceof Error ? cause.message : "hook_remove_failed" }); }
  };

  return <div className="space-y-5 pb-10">
    <header className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div className="min-w-0">
        <div className="flex items-center gap-2.5">
          <span className="flex size-9 items-center justify-center rounded-xl border border-border bg-muted/50"><Zap className="size-4" /></span>
          <div>
            <h1 className="text-[19px] font-semibold tracking-tight">Hooks</h1>
            <p className="mt-0.5 text-[11px] text-muted-foreground">Connect supported platform events to reusable actions and workflow runs.</p>
          </div>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" className={buttonClass} onClick={() => void refresh(true)} disabled={refreshing}>
          <RefreshCw className={cx("size-3.5", refreshing && "animate-spin")} /> Refresh
        </button>
        <button type="button" onClick={openCreate} disabled={!access.create} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-foreground px-3.5 text-[11px] font-semibold text-background transition hover:opacity-90 disabled:opacity-45">
          <Plus className="size-3.5" /> Create hook
        </button>
      </div>
    </header>

    <div className="grid grid-cols-2 gap-2.5 xl:grid-cols-4">
      <Metric label="Registered hooks" value={hooks.length} detail="in this account" icon={Zap} />
      <Metric label="Enabled" value={activeCount} detail="listening for events" icon={Activity} />
      <Metric label="Paused" value={pausedCount} detail="not currently listening" icon={Pause} />
      <Metric label="Needs attention" value={attentionCount} detail="latest run failed" icon={AlertCircle} />
    </div>

    {error ? <div role="alert" className="flex items-center justify-between gap-3 rounded-xl border border-amber-500/25 bg-amber-500/5 px-4 py-3 text-[11px] text-amber-200">
      <span>{error}</span><button type="button" onClick={() => void refresh()} className="underline underline-offset-2">Retry</button>
    </div> : null}

    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="relative min-w-0 flex-1 sm:max-w-[440px]">
        <Search className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
        <input value={search} onChange={event => setSearch(event.target.value)} className={`${inputClass} pl-9`} placeholder="Search by hook, event, provider or workflow…" aria-label="Search hooks" />
      </div>
      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-border bg-muted/20 p-1">
        {(["all", "active", "paused", "attention"] as const).map(value => <button key={value} type="button" onClick={() => setFilter(value)}
          className={cx("rounded-md px-3 py-1.5 text-[10px] font-medium capitalize transition", filter === value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
          {value === "attention" ? "Needs attention" : value}
        </button>)}
      </div>
    </div>

    {loading ? <div className="flex min-h-[220px] items-center justify-center gap-2 text-[12px] text-muted-foreground"><LoaderCircle className="size-4 animate-spin" /> Loading your hooks…</div> :
      <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1.08fr)_minmax(340px,0.92fr)]">
        <section className="min-w-0 space-y-2" aria-label="Hook list">
          <div className="flex items-center justify-between px-1 pb-1">
            <p className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">Your hooks <span className="ml-1 tabular-nums">{filtered.length}</span></p>
            <span className="text-[10px] text-muted-foreground">Select one to inspect</span>
          </div>
          {filtered.length ? filtered.map(hook => <button key={hook.id} type="button" onClick={() => { setSelectedId(hook.id); setConfirmArchive(false); }}
            className={cx("group flex w-full min-w-0 items-start gap-3 rounded-xl border p-3.5 text-left transition", selectedId === hook.id ? "border-foreground/35 bg-muted/40 shadow-sm" : "border-border/80 bg-card hover:border-border hover:bg-muted/20")}>
            <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/50"><Zap className="size-4 text-muted-foreground" /></span>
            <span className="min-w-0 flex-1">
              <span className="flex flex-wrap items-center gap-2">
                <span className="truncate text-[12px] font-semibold text-foreground">{hook.name}</span>
                {hook.readOnly ? <span className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-[9px] text-muted-foreground"><LockKeyhole className="size-2.5" /> Managed</span> : null}
              </span>
              <span className="mt-1 block truncate text-[10px] text-muted-foreground">{eventLabels[hook.eventType || ""] || hook.eventType || hook.trigger} · {hook.handlerType === "workflow" ? "Run workflow" : hook.handlerType.replaceAll("_", " ")}</span>
              <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[9px] text-muted-foreground">
                <span>{hook.provider}</span><span>{hook.runCount} {hook.runCount === 1 ? "run" : "runs"}</span>
                {hook.workflowName ? <span className="inline-flex items-center gap-1"><Workflow className="size-3" /> {hook.workflowName}</span> : null}
              </span>
            </span>
            <span className="flex shrink-0 flex-col items-end gap-2">
              <StatusPill hook={hook} />
              <ChevronRight className={cx("size-3.5 transition", selectedId === hook.id ? "text-foreground" : "text-muted-foreground/50 group-hover:text-foreground")} />
            </span>
          </button>) : <div className="rounded-xl border border-dashed border-border px-5 py-12 text-center">
            <span className="mx-auto flex size-10 items-center justify-center rounded-xl border border-border bg-muted/30"><Zap className="size-4 text-muted-foreground" /></span>
            <h3 className="mt-3 text-[13px] font-semibold">{hooks.length ? "No hooks match this view" : "No hooks created yet"}</h3>
            <p className="mx-auto mt-1 max-w-xs text-[11px] leading-5 text-muted-foreground">{hooks.length ? "Try a different filter or search term." : "Create a hook to react to workflow events or start another published workflow."}</p>
            {!hooks.length && access.create ? <button type="button" onClick={openCreate} className="mt-4 inline-flex h-9 items-center gap-2 rounded-lg bg-foreground px-3 text-[11px] font-semibold text-background"><Plus className="size-3.5" /> Create your first hook</button> : null}
          </div>}
        </section>

        <aside className="min-w-0 rounded-xl border border-border/80 bg-card p-4 sm:p-5">
          {selected ? <>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Hook details</p>
                <h2 className="mt-1 break-words text-[15px] font-semibold">{selected.name}</h2>
                <p className="mt-1 text-[10px] text-muted-foreground">{selected.description || "No description provided."}</p>
              </div>
              <StatusPill hook={selected} />
            </div>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-border/70 bg-muted/15 p-3">
                <p className="text-[9px] text-muted-foreground">Event</p>
                <p className="mt-1 text-[11px] font-medium">{eventLabels[selected.eventType || ""] || selected.eventType || selected.trigger}</p>
              </div>
              <div className="rounded-lg border border-border/70 bg-muted/15 p-3">
                <p className="text-[9px] text-muted-foreground">Action</p>
                <p className="mt-1 text-[11px] font-medium">{selected.handlerType === "workflow" ? "Run workflow" : selected.handlerType.replaceAll("_", " ")}</p>
              </div>
              <div className="rounded-lg border border-border/70 bg-muted/15 p-3">
                <p className="text-[9px] text-muted-foreground">Priority</p>
                <p className="mt-1 text-[11px] font-medium tabular-nums">{selected.priority}</p>
              </div>
              <div className="rounded-lg border border-border/70 bg-muted/15 p-3">
                <p className="text-[9px] text-muted-foreground">Executions</p>
                <p className="mt-1 text-[11px] font-medium tabular-nums">{selected.runCount}</p>
              </div>
            </div>
            {selected.workflowName ? <div className="mt-3 flex items-center gap-2 rounded-lg border border-border/70 px-3 py-2.5">
              <Workflow className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 flex-1"><span className="block text-[9px] text-muted-foreground">Runs published workflow</span><span className="block truncate text-[11px] font-medium">{selected.workflowName}</span></span>
              <ArrowUpRight className="size-3 text-muted-foreground" />
            </div> : null}
            <div className="mt-4 flex flex-wrap gap-2">
              {(!selected.readOnly && (access.update || access.remove)) || (selected.canToggle !== false && access.toggle) ? <>
                {!selected.readOnly && access.update ? <button type="button" className={buttonClass} onClick={() => openEdit(selected)}><Settings2 className="size-3.5" /> Edit</button> : null}
                {selected.canToggle !== false && access.toggle ? <button type="button" className={buttonClass} onClick={() => void toggle(selected)}>{selected.enabled ? <Pause className="size-3.5" /> : <Play className="size-3.5" />}{selected.enabled ? "Pause" : "Enable"}</button> : null}
                {!selected.readOnly && access.remove ? <button type="button" className={cx(buttonClass, "text-[var(--settings-danger-ink)]")} onClick={() => setConfirmArchive(true)}><Trash2 className="size-3.5" /> Remove</button> : null}
                {selected.readOnly && selected.canToggle !== false ? <span className="inline-flex h-9 items-center gap-1.5 text-[9px] text-muted-foreground"><LockKeyhole className="size-3" /> Managed by {selected.provider}</span> : null}
              </> : <span className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-[10px] text-muted-foreground"><LockKeyhole className="size-3.5" /> {selected.readOnly ? `Managed by ${selected.provider}` : "Read only"}</span>}
            </div>
            {confirmArchive && !selected.readOnly ? <div className="mt-3 rounded-lg border border-amber-500/25 bg-amber-500/5 p-3">
              <p className="text-[11px] font-medium">Remove this hook?</p>
              <p className="mt-1 text-[10px] leading-4 text-muted-foreground">It will stop listening and disappear from this list. Existing execution history is preserved.</p>
              <div className="mt-3 flex justify-end gap-2"><button type="button" className={buttonClass} onClick={() => setConfirmArchive(false)}>Cancel</button><button type="button" onClick={() => void archive(selected)} className="h-9 rounded-lg bg-destructive px-3 text-[11px] font-semibold text-destructive-foreground">Remove hook</button></div>
            </div> : null}
            <div className="mt-5 border-t border-border/70 pt-4">
              <div className="flex items-center justify-between gap-3">
                <div><h3 className="text-[11px] font-semibold">Execution history</h3><p className="mt-0.5 text-[9px] text-muted-foreground">Recent receipts from the shared runtime</p></div>
                <span className="inline-flex items-center gap-1 text-[9px] text-muted-foreground"><Clock3 className="size-3" /> {selected.runCount} total</span>
              </div>
              {executions.length ? <div className="mt-3 space-y-2">
                {executions.map(item => <div key={item.id} className="flex items-center gap-2.5 rounded-lg border border-border/60 px-3 py-2.5">
                  <span className={cx("size-2 shrink-0 rounded-full", item.status === "success" ? "bg-emerald-400" : item.status === "timeout" ? "bg-amber-400" : "bg-red-400")} />
                  <span className="min-w-0 flex-1"><span className="block truncate text-[10px] font-medium capitalize">{item.status === "success" ? "Completed" : item.status}</span><span className="mt-0.5 block truncate text-[9px] text-muted-foreground">{formatDate(item.ranAt)}</span></span>
                  <span className="shrink-0 text-[9px] tabular-nums text-muted-foreground">{duration(item.durationMs)}</span>
                </div>)}
              </div> : <div className="mt-3 rounded-lg border border-dashed border-border px-3 py-6 text-center">
                <Activity className="mx-auto size-4 text-muted-foreground/70" />
                <p className="mt-2 text-[10px] font-medium">No execution receipts yet</p>
                <p className="mt-1 text-[9px] text-muted-foreground">A receipt appears here when the matching event runs this hook.</p>
              </div>}
            </div>
          </> : <div className="flex min-h-[340px] flex-col items-center justify-center text-center">
            <Zap className="size-5 text-muted-foreground" /><p className="mt-3 text-[12px] font-medium">Select a hook</p><p className="mt-1 max-w-[230px] text-[10px] leading-5 text-muted-foreground">Choose a hook from the list to inspect its configuration and execution history.</p>
          </div>}
        </aside>
      </div>}

    {editor ? <div className="fixed inset-0 z-[100] flex items-end justify-center bg-black/60 p-0 backdrop-blur-[2px] sm:items-center sm:p-5" role="presentation" onMouseDown={event => { if (event.target === event.currentTarget && !saving) setEditor(null); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="hook-editor-title" className="max-h-[92dvh] w-full max-w-[560px] overflow-y-auto rounded-t-2xl border border-border bg-card p-4 shadow-2xl sm:rounded-2xl sm:p-5">
        <header className="flex items-start justify-between gap-4">
          <div><p className="text-[9px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">Hook configuration</p><h2 id="hook-editor-title" className="mt-1 text-[16px] font-semibold">{editor.id ? "Edit hook" : "Create hook"}</h2><p className="mt-1 text-[10px] text-muted-foreground">Choose the event to listen for and what AgentSam should do.</p></div>
          <button type="button" onClick={() => setEditor(null)} disabled={saving} className="flex size-8 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-muted"><X className="size-4" /></button>
        </header>
        <form className="mt-5 space-y-4" onSubmit={save}>
          <Field label="Name" hint="Use a clear name that helps you recognize this hook.">
            <input autoFocus required minLength={2} maxLength={80} value={editor.name} onChange={event => setEditor(value => value ? { ...value, name: event.target.value } : value)} className={inputClass} placeholder="e.g. Notify project owner on completion" />
          </Field>
          <Field label="Description" hint="Optional. Explain why this hook exists.">
            <textarea rows={2} maxLength={500} value={editor.description} onChange={event => setEditor(value => value ? { ...value, description: event.target.value } : value)} className="w-full resize-y rounded-lg border border-border bg-background px-3 py-2.5 text-[12px] outline-none focus:border-foreground/40" placeholder="What should this automation help with?" />
          </Field>
          <Field label="When should it run?" hint={`${eventOptions.find(item => item.value === editor.eventType)?.detail || "Choose a supported event."} Only events with live server-side dispatchers are listed here.`}>
            <select value={editor.eventType} onChange={event => setEditor(value => value ? { ...value, eventType: event.target.value } : value)} className={selectClass}>
              {eventOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </Field>
          <Field label="What should happen?">
            <div className="grid grid-cols-2 gap-2">
              <button type="button" onClick={() => setEditor(value => value ? { ...value, handlerType: "log_only", workflowId: "" } : value)} className={cx("rounded-lg border p-3 text-left transition", editor.handlerType === "log_only" ? "border-foreground/45 bg-muted/50" : "border-border hover:bg-muted/30")}>
                <Activity className="size-4 text-muted-foreground" /><span className="mt-2 block text-[11px] font-semibold">Record event</span><span className="mt-1 block text-[9px] leading-4 text-muted-foreground">Save a durable execution receipt. No other action is taken.</span>
              </button>
              <button type="button" onClick={() => setEditor(value => value ? { ...value, handlerType: "workflow" } : value)} className={cx("rounded-lg border p-3 text-left transition", editor.handlerType === "workflow" ? "border-foreground/45 bg-muted/50" : "border-border hover:bg-muted/30")}>
                <Workflow className="size-4 text-muted-foreground" /><span className="mt-2 block text-[11px] font-semibold">Run a workflow</span><span className="mt-1 block text-[9px] leading-4 text-muted-foreground">Start a published workflow with the event envelope.</span>
              </button>
            </div>
          </Field>
          {editor.handlerType === "workflow" ? <Field label="Published workflow" hint="The workflow receives { event, payload, hook } as its input object.">
            <select required value={editor.workflowId} onChange={event => setEditor(value => value ? { ...value, workflowId: event.target.value } : value)} className={selectClass}>
              <option value="">Choose a published workflow…</option>
              {workflows.map(workflow => <option key={workflow.id} value={workflow.id}>{workflow.name} · {workflow.accountName}</option>)}
            </select>
            {!workflows.length ? <span className="block text-[10px] text-amber-300">No published workflows are available in your accounts yet.</span> : null}
          </Field> : null}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Priority" hint="Lower numbers run first.">
              <input type="number" min={1} max={1000} step={1} value={editor.priority} onChange={event => setEditor(value => value ? { ...value, priority: Number(event.target.value) } : value)} className={inputClass} />
            </Field>
            <div className="flex items-end pb-1">
              <label className="flex min-h-10 w-full items-center justify-between gap-3 rounded-lg border border-border px-3">
                <span><span className="block text-[11px] font-medium">Enabled</span><span className="block text-[9px] text-muted-foreground">Listen for this event</span></span>
                <input type="checkbox" checked={editor.enabled} onChange={event => setEditor(value => value ? { ...value, enabled: event.target.checked } : value)} className="size-4 accent-current" />
              </label>
            </div>
          </div>
          <div className="flex flex-col-reverse gap-2 border-t border-border/70 pt-4 sm:flex-row sm:justify-end">
            <button type="button" disabled={saving} onClick={() => setEditor(null)} className={buttonClass}>Cancel</button>
            <button type="submit" disabled={saving || (editor.handlerType === "workflow" && !workflows.length)} className="inline-flex h-9 items-center justify-center gap-2 rounded-lg bg-foreground px-4 text-[11px] font-semibold text-background disabled:opacity-50">
              {saving ? <LoaderCircle className="size-3.5 animate-spin" /> : <Check className="size-3.5" />}{saving ? "Saving…" : editor.id ? "Save changes" : "Create hook"}
            </button>
          </div>
        </form>
      </section>
    </div> : null}
  </div>;
}
