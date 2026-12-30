import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronRight, CircleAlert, Cpu, GitBranch, Loader2, RefreshCw, Search, ShieldCheck, SquareTerminal } from "lucide-react";
import type {
  SettingsExecutionTarget, SettingsExecutionTargets, SettingsHost, SettingsRecordedExecutionSession, SettingsSnapshot,
} from "../contracts";

const button = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-border px-3 text-xs font-medium hover:bg-muted disabled:pointer-events-none disabled:opacity-50";
const primary = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:pointer-events-none disabled:opacity-50";
const when = (n: number | null) => n !== null && n > 0 ? new Date(n * 1000).toLocaleString() : "Unavailable";
const laneLabel = (lane: string | null) => lane === "local" ? "Local" : lane === "remote" ? "Remote" : lane === "sandbox" ? "Sandbox" : "Unspecified";
const errorText = (error: unknown, fallback: string) => error instanceof Error ? error.message : fallback;
type Probe = { state: "checking" | "failed" | "verified"; checkedAt?: number | null; message?: string };
type Section<T> = { value: T | null; error: string | null; loading: boolean };
const blank = <T,>(): Section<T> => ({ value: null, error: null, loading: false });

function Notice({ children }: { children: React.ReactNode }) {
  return <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/20 p-3 text-xs leading-5 text-muted-foreground"><CircleAlert size={16} className="mt-0.5 shrink-0 text-foreground" /> <div className="min-w-0">{children}</div></div>;
}

export function SettingsExecutionEnvironmentsPanel({ snapshot, host }: { snapshot: SettingsSnapshot; host: SettingsHost }) {
  const execution = host.executionEnvironments;
  const [targets, setTargets] = useState<Section<SettingsExecutionTargets>>(blank);
  const [sessions, setSessions] = useState<Section<SettingsRecordedExecutionSession[]>>(blank);
  const [query, setQuery] = useState("");
  const [lane, setLane] = useState("all");
  const [sessionStatus, setSessionStatus] = useState("active");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [probes, setProbes] = useState<Record<string, Probe>>({});
  const [stopping, setStopping] = useState<string | null>(null);
  const [confirmStop, setConfirmStop] = useState<SettingsRecordedExecutionSession | null>(null);
  const [activity, setActivity] = useState<string>("");
  const [activityError, setActivityError] = useState<string>("");
  const targetRequest = useRef(0);
  const sessionRequest = useRef(0);
  const confirmRef = useRef<HTMLDialogElement>(null);
  const verifyInFlight = useRef(new Set<string>());
  const stopInFlight = useRef(false);

  const loadTargets = useCallback(async () => {
    if (!execution) return;
    const generation = ++targetRequest.current;
    setTargets(old => ({ ...old, loading: true, error: null }));
    try {
      const value = await execution.listTargets();
      if (generation !== targetRequest.current) return;
      setTargets({ value, error: null, loading: false });
      setSelectedId(old => old && value.targets.some(item => item.id === old) ? old : null);
    } catch (error) {
      if (generation === targetRequest.current) setTargets({ value: null, error: errorText(error, "Runtime inventory is unavailable."), loading: false });
    }
  }, [execution]);

  const loadSessions = useCallback(async () => {
    if (!execution) return;
    const generation = ++sessionRequest.current;
    setSessions(old => ({ ...old, loading: true, error: null }));
    try {
      const value = await execution.listSessions();
      if (generation === sessionRequest.current) setSessions({ value, error: null, loading: false });
    } catch (error) {
      if (generation === sessionRequest.current) setSessions({ value: null, error: errorText(error, "Session inventory is unavailable."), loading: false });
    }
  }, [execution]);

  useEffect(() => {
    void loadTargets(); void loadSessions();
    return () => { ++targetRequest.current; ++sessionRequest.current; };
  }, [loadTargets, loadSessions]);

  useEffect(() => {
    const dialog = confirmRef.current;
    if (confirmStop && dialog && !dialog.open) dialog.showModal();
    if (!confirmStop && dialog?.open) dialog.close();
  }, [confirmStop]);

  const inventory = targets.value?.targets || [];
  const filtered = useMemo(() => inventory.filter(target =>
    (lane === "all" || target.lane === lane) &&
    (!query.trim() || [target.name, target.machineName, target.provider, target.adapter, target.id]
      .some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))), [inventory, lane, query]);
  const selected = inventory.find(item => item.id === selectedId);
  const records = sessions.value?.filter(session => (!selectedId || session.connectionId === selectedId) &&
    (sessionStatus === "all" || (sessionStatus === "active" ? ["active", "idle"].includes(session.status) : session.status === sessionStatus))) || [];
  const repositories = snapshot.integrationStatus;
  const policy = snapshot.agentPolicy;

  const verify = async (target: SettingsExecutionTarget) => {
    if (!execution?.verifyTarget || !target.canVerify || targets.loading || verifyInFlight.current.has(target.id)) return;
    verifyInFlight.current.add(target.id);
    setProbes(old => ({ ...old, [target.id]: { state: "checking" } }));
    try {
      const result = await execution.verifyTarget(target);
      if (result.connectionId !== target.id) throw Error("Verification answered for a different runtime.");
      setProbes(old => ({ ...old, [target.id]: { state: "verified", checkedAt: result.checkedAt } }));
      await loadTargets();
    } catch (error) {
      setProbes(old => ({ ...old, [target.id]: { state: "failed", message: errorText(error, "Execution verification failed.") } }));
    } finally {
      verifyInFlight.current.delete(target.id);
    }
  };

  const stop = async () => {
    if (!confirmStop || !execution?.stopSession || stopInFlight.current) return;
    const session = confirmStop;
    stopInFlight.current = true;
    setStopping(session.id); setActivity(""); setActivityError("");
    try {
      await execution.stopSession(session);
      setConfirmStop(null);
      setActivity("Session ended; release confirmed by its owning runtime.");
      await loadSessions();
    } catch (error) {
      setConfirmStop(null);
      setActivityError(errorText(error, "Session termination could not be verified. Refresh and retry."));
      await loadSessions();
    } finally {
      stopInFlight.current = false;
      setStopping(null);
    }
  };

  return <div className="space-y-6">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><h2 className="text-base font-semibold">Execution environments</h2><p className="mt-1 max-w-2xl text-xs leading-5 text-muted-foreground">Inspect account-owned runtime targets and recorded sessions independently of model providers and saved agents.</p></div>
      <div className="flex flex-wrap gap-2">
        {host.openSettingsUnit && <button className={primary} type="button" onClick={() => host.openSettingsUnit?.("runtime")}><Cpu size={15} /> Manage runtimes</button>}
        {execution && <button className={button} type="button" disabled={targets.loading || sessions.loading} onClick={() => { void loadTargets(); void loadSessions(); }}><RefreshCw size={14} className={targets.loading || sessions.loading ? "animate-spin" : ""} /> Refresh</button>}
      </div>
    </header>

    {!execution ? <Notice>This host has not connected execution inventory. No target or session status can be verified.</Notice> : <>
      <Notice><strong className="font-medium text-foreground">Reusable configurations are not yet supported.</strong>{" "}The current backend stores machines, runtime connections and terminal sessions, not environment definitions with enforced repository, network, secret or workload restrictions. Creation and launch remain unavailable until those restrictions can be persisted and enforced.</Notice>

      <section className="space-y-3" aria-label="Runtime targets">
        <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">Runtime targets</h3><span className="text-xs text-muted-foreground">{targets.value ? inventory.length + " registered" : "Not checked"}</span></div>
        <div className="flex flex-wrap gap-2">
          <label className="relative min-w-0 flex-1"><Search size={15} className="pointer-events-none absolute left-3 top-3 text-muted-foreground" /><input aria-label="Find runtime targets" className="min-h-10 w-full rounded-lg border border-border bg-background pl-9 pr-3 text-xs" placeholder="Search by target or provider" value={query} onChange={event => setQuery(event.target.value)} /></label>
          <select aria-label="Execution lane" className="min-h-10 rounded-lg border border-border bg-background px-3 text-xs" value={lane} onChange={event => setLane(event.target.value)}><option value="all">All lanes</option><option value="local">Local</option><option value="remote">Remote</option><option value="sandbox">Sandbox</option></select>
        </div>
        {targets.error && <div role="alert"><Notice>{targets.error} <button className="underline" type="button" onClick={() => void loadTargets()}>Retry inventory</button></Notice></div>}
        {targets.value?.capabilityError && <Notice>{targets.value.capabilityError} Registered targets are shown, but capability discovery is unavailable.</Notice>}
        {targets.loading && <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground"><Loader2 size={14} className="animate-spin" /> Checking runtime inventory…</div>}
        {targets.value && <div className="overflow-hidden rounded-xl border border-border">
          <div className="hidden grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto] gap-3 border-b border-border bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground sm:grid"><span>Target</span><span>Provider</span><span>Lane</span><span>Connection status</span><span>Check</span></div>
          {filtered.map(target => {
            const probe = probes[target.id];
            return <div key={target.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-2 border-b border-border px-3 py-3 last:border-b-0 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)_minmax(0,1.2fr)_auto]">
              <button type="button" aria-expanded={selectedId === target.id} onClick={() => setSelectedId(current => current === target.id ? null : target.id)} className="flex min-w-0 items-center gap-2 text-left"><Cpu size={17} className="shrink-0 text-muted-foreground" /><span className="min-w-0"><strong className="block break-words text-xs font-semibold">{target.name}</strong><span className="block break-words text-[11px] text-muted-foreground">{target.machineName} · {target.substrate || "Substrate unknown"}</span></span><ChevronRight size={13} className={"ml-auto shrink-0 text-muted-foreground " + (selectedId === target.id ? "rotate-90" : "")} /></button>
              <span className="hidden break-words text-xs text-muted-foreground sm:block">{target.provider || "Unknown"}</span>
              <span className="hidden text-xs text-muted-foreground sm:block">{laneLabel(target.lane)}</span>
              <span className="row-start-2 col-span-2 text-xs text-muted-foreground sm:col-span-1 sm:row-start-auto">{target.status}<span className="sm:hidden"> · {laneLabel(target.lane)} · {target.provider || "Unknown provider"}</span><span className="block text-[10px]">{probe?.state === "verified" ? "Execution probe passed" : probe?.state === "failed" ? "Execution probe failed" : "Recorded connection state"}</span></span>
              <button className={button + " col-start-2 row-start-1 sm:col-start-auto sm:row-start-auto"} type="button" disabled={!execution.verifyTarget || !target.canVerify || targets.loading || probe?.state === "checking"} onClick={() => void verify(target)}>{probe?.state === "checking" ? <Loader2 size={13} className="animate-spin" /> : probe?.state === "verified" ? <CheckCircle2 size={13} /> : null} Verify</button>
              {probe?.state === "failed" && <p role="alert" className="col-span-full text-xs text-[var(--settings-danger-ink)]">{probe.message}</p>}
            </div>;
          })}
          {filtered.length === 0 && <p className="p-4 text-xs text-muted-foreground">{inventory.length ? "No target matches the selected filters." : "No runtime targets are registered. Connect a machine or authorize a supported execution provider in Machines & Runtimes."}</p>}
        </div>}
        {selected && <div className="rounded-xl border border-border bg-muted/10 p-3" aria-label="Selected runtime details">
          <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-xs font-semibold">{selected.name} details</h4><button className={button} type="button" onClick={() => setSelectedId(null)}>Show all sessions</button></div>
          <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2">
            <div><dt className="font-medium">Connection ID</dt><dd className="break-all text-muted-foreground">{selected.id}</dd></div>
            <div><dt className="font-medium">Adapter</dt><dd className="text-muted-foreground">{selected.adapter}</dd></div>
            <div><dt className="font-medium">Recorded check</dt><dd className="text-muted-foreground">{when(selected.healthCheckedAt)}</dd></div>
            <div><dt className="font-medium">Execution probe this visit</dt><dd className="text-muted-foreground">{probes[selected.id]?.state === "verified" ? when(probes[selected.id].checkedAt ?? null) : "Not verified"}</dd></div>
          </dl>
          <p className="mt-3 text-xs font-medium">Discovered operations</p>
          <p className="mt-1 break-words text-[11px] leading-5 text-muted-foreground">{selected.operations === null ? "Unavailable" : selected.operations.length ? selected.operations.join(" · ") : "None reported. This does not grant workload access."}</p>
          {!selected.canVerify && <p className="mt-2 text-xs text-muted-foreground">An explicit verification probe is unavailable for this connection. Manage or pair the target first.</p>}
        </div>}
      </section>

      <section className="space-y-3" aria-label="Recorded terminal sessions">
        <div className="flex flex-wrap items-center justify-between gap-3"><div><h3 className="text-sm font-semibold">Recorded terminal sessions</h3><p className="mt-1 text-xs text-muted-foreground">{selected ? "Filtered to " + selected.name : "Most recent 100 account records"} · ledger state, not a live-process count</p></div><select aria-label="Session status" className="min-h-10 rounded-lg border border-border bg-background px-3 text-xs" value={sessionStatus} onChange={event => setSessionStatus(event.target.value)}><option value="active">Active / idle records</option><option value="closed">Closed</option><option value="expired">Expired</option><option value="all">All records</option></select></div>
        {sessions.error && <div role="alert"><Notice>{sessions.error} <button type="button" className="underline" onClick={() => void loadSessions()}>Retry sessions</button></Notice></div>}
        {sessions.loading && <p role="status" className="text-xs text-muted-foreground">Refreshing session records…</p>}
        {activity && <p role="status" className="text-xs font-medium">{activity}</p>}
        {activityError && <p role="alert" className="text-xs text-[var(--settings-danger-ink)]">{activityError}</p>}
        {sessions.value && <div className="overflow-hidden rounded-xl border border-border">
          {records.map(session => <div key={session.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-border p-3 last:border-b-0"><div className="flex min-w-0 flex-1 items-start gap-2"><SquareTerminal size={16} className="mt-0.5 shrink-0 text-muted-foreground" /><div className="min-w-0"><p className="break-all text-xs font-medium">{session.cwd || session.id}</p><p className="mt-0.5 break-words text-[11px] text-muted-foreground">{inventory.find(item => item.id === session.connectionId)?.name || session.connectionId} · {session.surface || "Unknown surface"} · {session.spawnLevel || "Unknown spawn level"} · {session.status}</p><p className="mt-0.5 text-[10px] text-muted-foreground">Updated {when(session.updatedAt)}</p></div></div>{execution.stopSession && ["active", "idle"].includes(session.status) && <button className={button} disabled={sessions.loading || stopping !== null} type="button" onClick={() => setConfirmStop(session)}>Stop session</button>}</div>)}
          {records.length === 0 && <p className="p-4 text-xs text-muted-foreground">No matching terminal session records.</p>}
        </div>}
      </section>

      <section className="space-y-3" aria-label="Repository and policy prerequisites">
        <h3 className="text-sm font-semibold">Execution prerequisites</h3>
        <div className="grid gap-3 rounded-xl border border-border p-3 sm:grid-cols-2">
          <div className="min-w-0 space-y-2"><div className="flex items-center gap-2 text-xs font-semibold"><GitBranch size={15} /> Repository inventory</div><p className="text-xs text-muted-foreground">{repositories?.repositoriesAvailable === true ? repositories.repositories.length + " registered repositories (not checkout authorization)." : "Repository inventory unavailable."}</p>{repositories?.repositoriesAvailable && repositories.repositories.length > 0 && <ul className="max-h-36 overflow-auto space-y-1 text-xs text-muted-foreground">{repositories.repositories.map(repo => <li className="break-words" key={repo.id}>{repo.fullName || repo.name} {repo.defaultBranch ? "· " + repo.defaultBranch : ""}</li>)}</ul>}{host.openSettingsUnit && <button type="button" className={button} onClick={() => host.openSettingsUnit?.("git-prs")}>Manage repository access</button>}</div>
          <div className="min-w-0 space-y-2"><div className="flex items-center gap-2 text-xs font-semibold"><ShieldCheck size={15} /> Account policy</div><dl className="grid grid-cols-2 gap-1 text-xs"><dt className="text-muted-foreground">Terminal access</dt><dd>{policy?.canRunPty === true ? "Allowed by account" : policy?.canRunPty === false ? "Denied" : "Unavailable"}</dd><dt className="text-muted-foreground">Network tools</dt><dd>{policy?.networkEnabled === true ? "Allowed by account" : policy?.networkEnabled === false ? "Denied" : "Unavailable"}</dd><dt className="text-muted-foreground">Approval</dt><dd>{policy?.approvalMode || "Unavailable"}</dd><dt className="text-muted-foreground">Environment secret grants</dt><dd>Not supported</dd></dl><p className="text-[11px] leading-5 text-muted-foreground">Account policy is not proof of network isolation, secret release, or a workload grant.</p>{host.openSettingsUnit && <button type="button" className={button} onClick={() => host.openSettingsUnit?.("keys")}>Manage Vault access</button>}</div>
        </div>
      </section>
      <dialog ref={confirmRef} onCancel={event => { event.preventDefault(); if (!stopping) setConfirmStop(null); }} className="w-[min(92vw,420px)] rounded-xl border border-border bg-background p-4 text-foreground backdrop:bg-black/30">
        {confirmStop && <><h3 className="text-sm font-semibold">Stop terminal session?</h3><p className="mt-2 break-words text-xs leading-5 text-muted-foreground">This ends the shell and its running work. The record stays active unless termination is confirmed. Target: {confirmStop.connectionId}.</p><div className="mt-4 flex flex-wrap justify-end gap-2"><button className={button} type="button" disabled={stopping !== null} onClick={() => setConfirmStop(null)}>Cancel</button><button className={primary} type="button" disabled={stopping !== null} onClick={() => void stop()}>{stopping && <Loader2 size={14} className="animate-spin" />} Stop session</button></div></>}
      </dialog>
    </>}
  </div>;
}
