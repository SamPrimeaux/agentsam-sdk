import { ArrowLeft, Command, Pause, Play, Search, Zap } from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import type { SettingsCatalogAccess, SettingsCatalogItem, SettingsHost } from "../contracts/index";

function cx(...values:Array<string|false|null|undefined>){return values.filter(Boolean).join(" ");}
function humanize(value?:string|null){return String(value||"").replace(/[_-]+/g," ").replace(/\b\w/g,letter=>letter.toUpperCase())||"—";}
function shortcutLabel(value?:string){
  if(!value)return "No shortcut";
  return value.split("+").map(part=>({mod:"⌘ / Ctrl",alt:"Alt",shift:"Shift",arrowleft:"←",arrowright:"→"}[part.toLowerCase()]||part.toUpperCase())).join(" + ");
}
function timeLabel(value?:string|number|null){
  if(value===null||value===undefined||value==="")return "Never recorded";
  const raw=String(value);
  const parsed=new Date(/^\d{4}-\d\d-\d\d \d\d:/.test(raw)?raw.replace(" ","T")+"Z":raw);
  return Number.isNaN(parsed.getTime())?raw:parsed.toLocaleString();
}
function Pill({children,quiet=false}:{children:ReactNode;quiet?:boolean}){
  return <span className={cx("inline-flex items-center rounded-full border px-2.5 py-1 text-[10px] font-medium",quiet?"border-border/70 text-muted-foreground":"border-border bg-muted/35 text-foreground")}>{children}</span>;
}
function PageHeader({title,description,back}:{title:string;description:string;back?:()=>void}){
  return <header className="flex items-start gap-3 border-b border-border/70 pb-5">
    {back?<button type="button" onClick={back} aria-label="Back to list" className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-muted hover:text-foreground"><ArrowLeft className="size-4"/></button>:null}
    <div className="min-w-0"><h2 className="text-[22px] font-semibold tracking-[-0.035em] text-foreground">{title}</h2><p className="mt-1 max-w-2xl text-[12px] leading-5 text-muted-foreground">{description}</p></div>
  </header>;
}

export function CommandRegistryView({
  items,
  host,
  onChanged,
}: {
  items: SettingsCatalogItem[];
  host: SettingsHost;
  onChanged: () => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [group, setGroup] = useState("All");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const groups = useMemo(
    () => ["All", ...Array.from(new Set(items.map((item) => item.group || "Other"))).sort()],
    [items],
  );
  const matching = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return items.filter((item) => {
      const matchesGroup = group === "All" || (item.group || "Other") === group;
      return matchesGroup && (!needle || [item.name, item.subtitle, item.group, item.shortcut]
        .join(" ")
        .toLowerCase()
        .includes(needle));
    });
  }, [items, group, query]);
  const eligibleCount = items.filter((item) => item.paletteEligible).length;
  const availableCount = items.filter((item) => item.paletteEligible && item.enabled !== false).length;
  const hiddenCount = Math.max(0, eligibleCount - availableCount);

  async function toggle(item: SettingsCatalogItem) {
    if (!host.setCommandVisibility || pendingId) return;
    setPendingId(item.id);
    setError("");
    try {
      await host.setCommandVisibility(item.id, item.enabled === false);
      await onChanged();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Unable to update command availability.");
    } finally {
      setPendingId(null);
    }
  }

  return (
    <section className="mx-auto w-full max-w-5xl space-y-5 pb-12">
      <PageHeader
        title="Commands"
        description="Choose which actions are available in your command palette, keyboard shortcuts and native menu. These preferences apply to your account only."
      />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border/70 bg-card px-4 py-3">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Available to you</p>
          <p className="mt-1 text-[22px] font-semibold tabular-nums">{availableCount}</p>
        </div>
        <div className="rounded-xl border border-border/70 bg-card px-4 py-3">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Hidden from palette</p>
          <p className="mt-1 text-[22px] font-semibold tabular-nums">{hiddenCount}</p>
        </div>
        <div className="rounded-xl border border-border/70 bg-card px-4 py-3">
          <p className="text-[10px] uppercase tracking-wide text-muted-foreground">Command groups</p>
          <p className="mt-1 text-[22px] font-semibold tabular-nums">{Math.max(0, groups.length - 1)}</p>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <label className="relative min-w-0 flex-1 sm:max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search commands"
            aria-label="Search commands"
            className="h-10 w-full rounded-xl border border-border bg-muted/15 pl-9 pr-3 text-[12px] outline-none focus-visible:border-foreground/40 focus-visible:ring-2 focus-visible:ring-ring/30"
          />
        </label>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter command group">
          {groups.map((value) => (
            <button
              key={value}
              type="button"
              onClick={() => setGroup(value)}
              aria-pressed={group === value}
              className={cx(
                "rounded-full border px-3 py-1.5 text-[11px] transition",
                group === value
                  ? "border-foreground/40 bg-muted text-foreground"
                  : "border-border/70 text-muted-foreground hover:bg-muted/50 hover:text-foreground",
              )}
            >
              {value}
            </button>
          ))}
        </div>
      </div>

      {error ? <p role="alert" className="rounded-lg border border-[var(--settings-danger-ink)]/25 px-3 py-2 text-[11px] text-[var(--settings-danger-ink)]">{error}</p> : null}

      <div className="grid gap-2 sm:grid-cols-2">
        {matching.map((item) => {
          const enabled = item.enabled !== false;
          const canToggle = Boolean(item.paletteEligible && host.setCommandVisibility);
          return (
            <article
              key={item.id}
              className="flex min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-card p-3 transition hover:border-foreground/20"
            >
              <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground">
                <Command className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium text-foreground">{item.name}</p>
                <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{item.subtitle}</p>
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <span className="text-[10px] text-muted-foreground">{item.group || "Other"}</span>
                  {item.shortcut ? <span className="rounded-md border border-border/70 bg-muted/25 px-1.5 py-0.5 text-[10px] text-foreground/80">{shortcutLabel(item.shortcut)}</span> : null}
                </div>
              </div>
              {canToggle ? (
                <button
                  type="button"
                  role="switch"
                  aria-checked={enabled}
                  aria-label={(enabled ? "Hide " : "Show ") + item.name + " in command palette"}
                  disabled={pendingId !== null}
                  onClick={() => void toggle(item)}
                  className={cx(
                    "inline-flex min-h-9 shrink-0 items-center gap-2 rounded-lg border px-2.5 text-[10px] font-medium transition disabled:opacity-50",
                    enabled
                      ? "border-border bg-muted/55 text-foreground hover:bg-muted"
                      : "border-border/70 text-muted-foreground hover:bg-muted/50 hover:text-foreground",
                  )}
                >
                  <span className={cx("relative h-[17px] w-[30px] rounded-full transition-colors", enabled ? "bg-foreground/80" : "bg-muted-foreground/35")}>
                    <span className={cx("absolute top-[2px] size-[13px] rounded-full bg-background transition-transform", enabled ? "translate-x-[15px]" : "translate-x-[2px]")} />
                  </span>
                  {pendingId === item.id ? "Saving" : enabled ? "Available" : "Hidden"}
                </button>
              ) : null}
            </article>
          );
        })}
      </div>
      {!matching.length ? (
        <div className="rounded-xl border border-dashed border-border p-8 text-center text-[12px] text-muted-foreground">
          No commands match this search.
        </div>
      ) : null}
      <p className="text-[11px] leading-5 text-muted-foreground">
        Availability is saved separately for each account. Hidden actions disappear from the command palette and their keyboard or native-menu shortcuts will not execute; the underlying built-in action remains managed by AgentSam.
      </p>
    </section>
  );
}

export function HooksRegistryView({items,access,error:loadError,host,onChanged}:{items:SettingsCatalogItem[];access?:SettingsCatalogAccess;error?:string;host:SettingsHost;onChanged:()=>Promise<void>}){
  const [query,setQuery]=useState("");
  const [filter,setFilter]=useState<"all"|"active"|"paused">("all");
  const [selectedId,setSelectedId]=useState<string|null>(null);
  const [pendingToggle,setPendingToggle]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState("");
  const selected=items.find(item=>item.id===selectedId)||null;
  const activeCount=items.filter(item=>item.enabled).length;
  const matching=items.filter(item=>{
    const active=item.enabled===true;
    const stateMatches=filter==="all"||(filter==="active"?active:!active);
    const needle=query.trim().toLowerCase();
    return stateMatches&&(!needle||[item.name,item.subtitle,item.provider,item.eventType,item.trigger].join(" ").toLowerCase().includes(needle));
  });
  async function toggle(item:SettingsCatalogItem){
    if(!host.setCatalogItemEnabled||item.readOnly)return;
    setBusy(true);setError("");
    try{await host.setCatalogItemEnabled("hooks",item.id,item.enabled!==true);await onChanged();setPendingToggle(false);}
    catch(caught){setError(caught instanceof Error?caught.message:"hook_update_failed");}
    finally{setBusy(false);}
  }
  if(selected)return <section className="mx-auto w-full max-w-5xl space-y-6 pb-12">
    <PageHeader title={selected.name} description={selected.subtitle||"AgentSam lifecycle hook"} back={()=>{setSelectedId(null);setPendingToggle(false);setError("");}}/>
    <div className="flex flex-wrap items-center gap-2"><Pill>{selected.enabled?"Active":"Paused"}</Pill><Pill quiet>{humanize(selected.trigger)}</Pill><Pill quiet>{humanize(selected.handlerType)}</Pill>{selected.readOnly?<Pill quiet>Platform managed</Pill>:null}</div>
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
      <div className="rounded-xl border border-border/70 bg-card p-4"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Trigger</p><p className="mt-2 text-[13px] font-medium">{humanize(selected.trigger)}</p></div>
      <div className="rounded-xl border border-border/70 bg-card p-4"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Handler</p><p className="mt-2 text-[13px] font-medium">{humanize(selected.handlerType)}</p></div>
      <div className="rounded-xl border border-border/70 bg-card p-4"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Executions</p><p className="mt-2 text-[22px] font-semibold tabular-nums">{selected.runCount??0}</p></div>
      <div className="rounded-xl border border-border/70 bg-card p-4"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Last result</p><p className="mt-2 text-[13px] font-medium">{selected.lastStatus?humanize(selected.lastStatus):"No execution recorded"}</p></div>
    </div>
    <div className="rounded-xl border border-border/70 bg-card p-4">
      <h3 className="text-[13px] font-semibold">Hook details</h3>
      <dl className="mt-3 grid gap-3 sm:grid-cols-2">
        <div><dt className="text-[10px] text-muted-foreground">Connected service</dt><dd className="mt-1 text-[12px]">{humanize(selected.provider)}</dd></div>
        <div><dt className="text-[10px] text-muted-foreground">Event</dt><dd className="mt-1 text-[12px]">{humanize(selected.eventType)}</dd></div>
        <div><dt className="text-[10px] text-muted-foreground">What it does</dt><dd className="mt-1 text-[12px]">{humanize(selected.handlerType)}</dd></div>
        <div><dt className="text-[10px] text-muted-foreground">Last execution</dt><dd className="mt-1 text-[12px]">{timeLabel(selected.lastRunAt)}</dd></div>
      </dl>
    </div>
    <div className="rounded-xl border border-border/70 bg-muted/10 p-4 text-[11px] leading-5 text-muted-foreground">Private connection details stay protected. Platform-managed hooks can be inspected here; account-owned hooks can be paused or resumed when your account has permission.</div>
    {error?<p role="alert" className="rounded-lg border border-border p-3 text-[12px] text-[var(--settings-danger-ink)]">{error}</p>:null}
    {!selected.readOnly&&access?.toggle&&host.setCatalogItemEnabled?(
      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border/70 pt-4">
        <div><p className="text-[13px] font-medium">{selected.enabled?"Pause this hook":"Resume this hook"}</p><p className="mt-1 text-[11px] text-muted-foreground">{selected.enabled?"Future matching events will stop invoking this handler.":"Future matching events will invoke this handler again."}</p></div>
        {pendingToggle?<div className="flex items-center gap-2"><span className="text-[11px] text-muted-foreground">Confirm change?</span><button type="button" disabled={busy} onClick={()=>void toggle(selected)} className="h-9 rounded-lg bg-foreground px-3 text-[12px] font-medium text-background disabled:opacity-50">{busy?"Saving…":"Confirm"}</button><button type="button" onClick={()=>setPendingToggle(false)} className="h-9 rounded-lg border border-border px-3 text-[12px]">Cancel</button></div>:<button type="button" onClick={()=>setPendingToggle(true)} className="inline-flex h-9 items-center gap-2 rounded-lg border border-border px-3 text-[12px] hover:bg-muted">{selected.enabled?<Pause className="size-3.5"/>:<Play className="size-3.5"/>}{selected.enabled?"Pause hook":"Resume hook"}</button>}
      </div>
    ):null}
  </section>;
  return <section className="mx-auto w-full max-w-5xl space-y-5 pb-12">
    <PageHeader title="Hooks" description="Lifecycle handlers registered for your account. Inspect their triggers, recent execution state and ownership without exposing private handler configuration."/>
    <div className="grid gap-3 sm:grid-cols-3">
      <div className="rounded-xl border border-border/70 bg-card px-4 py-3"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Registered hooks</p><p className="mt-1 text-[22px] font-semibold tabular-nums">{items.length}</p></div>
      <div className="rounded-xl border border-border/70 bg-card px-4 py-3"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Active</p><p className="mt-1 text-[22px] font-semibold tabular-nums">{activeCount}</p></div>
      <div className="rounded-xl border border-border/70 bg-card px-4 py-3"><p className="text-[10px] uppercase tracking-wide text-muted-foreground">Paused</p><p className="mt-1 text-[22px] font-semibold tabular-nums">{items.length-activeCount}</p></div>
    </div>
    {loadError?<p role="alert" className="rounded-xl border border-border p-4 text-[12px] text-[var(--settings-danger-ink)]">{loadError}. The hook list was not treated as empty.</p>:null}
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
      <label className="relative min-w-0 flex-1 sm:max-w-sm"><Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"/><input value={query} onChange={event=>setQuery(event.target.value)} placeholder="Search hooks" aria-label="Search hooks" className="h-10 w-full rounded-xl border border-border bg-muted/15 pl-9 pr-3 text-[12px] outline-none focus-visible:border-foreground/40"/></label>
      <div className="flex gap-1.5" role="group" aria-label="Filter hooks">{(["all","active","paused"] as const).map(value=><button key={value} type="button" onClick={()=>setFilter(value)} className={cx("rounded-full border px-3 py-1.5 text-[11px] capitalize transition",filter===value?"border-foreground/40 bg-muted text-foreground":"border-border/70 text-muted-foreground hover:bg-muted/50")}>{value}</button>)}</div>
    </div>
    <div className="grid gap-2 sm:grid-cols-2">
      {matching.map(item=><button key={item.id} type="button" onClick={()=>{setSelectedId(item.id);setPendingToggle(false);setError("");}} className="group flex min-w-0 items-center gap-3 rounded-xl border border-border/70 bg-card p-3 text-left transition hover:border-foreground/25 hover:bg-muted/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-foreground/30">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-border bg-muted/30 text-muted-foreground"><Zap className="size-4"/></span>
        <span className="min-w-0 flex-1"><span className="block truncate text-[13px] font-medium text-foreground">{item.name}</span><span className="mt-0.5 block truncate text-[10px] text-muted-foreground">When: {humanize(item.trigger)} · {humanize(item.eventType)}</span><span className="mt-1 block truncate text-[10px] text-muted-foreground">{humanize(item.provider)} · {item.runCount??0} runs</span></span>
        <span className="shrink-0 text-right"><Pill quiet>{item.enabled?"Active":"Paused"}</Pill>{item.readOnly?<span className="mt-1 block text-[9px] text-muted-foreground">Managed</span>:null}</span>
      </button>)}
    </div>
    {!matching.length&&!loadError?<div className="rounded-xl border border-dashed border-border p-8 text-center text-[12px] text-muted-foreground">No hooks match this filter.</div>:null}
    <p className="text-[11px] leading-5 text-muted-foreground">Browser push subscriptions are managed under Notifications. This screen is for lifecycle automations and their account-level availability.</p>
  </section>;
}
