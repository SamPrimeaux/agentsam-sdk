import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Cloud, Container, Cpu, Loader2, Monitor, RefreshCw } from "lucide-react";
import { TerminalIcon } from "@/lib/icons/terminal-icon";
import { Button } from "@/components/ui/button";
import { discoverRuntimeProvider, getRuntimeProviderEvidence, listLocalStudioConnections, type LocalStudioConnectionsResponse, type RuntimeProviderEvidence } from "@/lib/connections/client";
import { verifyMachineRuntime } from "@/lib/machines/client";
import { DockerConnectionPanel } from "./DockerConnectionPanel";
import { AppleContainerPanel } from "./AppleContainerPanel";
import { ProviderCreatePanel } from "./ProviderCreatePanel";
import { MachinesPanel } from "./MachinesPanel";
import { CloudflareRuntimePanel } from "./CloudflareRuntimePanel";
import { MacBackgroundPanel } from "./MacBackgroundPanel";
import { getTauriInvoke } from "@/lib/desktop/tauri";
import { isConnectedRuntimeSession, type RuntimeKind } from "./runtime-sessions";
import { selectRuntimeMachine } from "./runtime-machine-matching";
import { providerRuntimeView, type ProbeState, type ProviderTable } from "./provider-runtime-view";
import { useTerminalSessionStore, type StudioTerminalSession } from "@/lib/work/terminal-sessions";
import { useWorkStore } from "@/lib/work/store";

type RuntimeCard = {
  id: RuntimeKind;
  name: string;
  detail: string;
  adapter: string;
  transport: string;
  providerId: string;
  location: "local" | "remote";
  isolation: "none" | "container" | "sandbox";
  lane: "local" | "remote" | "sandbox";
  capabilities: string[];
  icon: typeof Monitor;
  activeSession?: StudioTerminalSession;
  machine?: NonNullable<LocalStudioConnectionsResponse["machines"]>["items"][number];
  duplicateCount?: number;
};

const BASE_RUNTIMES: RuntimeCard[] = [
  { id: "local", name: "My Computer", detail: "Native machine execution through agentsamd. Workspace files are provided by the local workspace service; Docker is not required.", adapter: "agentsamd", providerId: "agentsamd", transport: "loopback_http", location: "local", isolation: "none", lane: "local", capabilities: ["exec", "pty", "process"], icon: Monitor },
  { id: "docker", name: "Sandbox on this computer", detail: "The sandbox isolation profile on Docker or Apple containers on your computer. Optional and never required for My Computer; runs on your own resources.", adapter: "docker_engine", providerId: "docker_engine", transport: "local_socket", location: "local", isolation: "container", lane: "local", capabilities: ["exec", "pty", "container filesystem"], icon: Container },
  { id: "gcp", name: "Google Cloud", detail: "Remote machine provider. Location is independent from isolation.", adapter: "agentsamd", providerId: "google_cloud", transport: "cloudflare_tunnel", location: "remote", isolation: "none", lane: "remote", capabilities: ["exec", "pty"], icon: Cloud },
  { id: "cf-sandbox", name: "Sandbox on Cloudflare", detail: "The same sandbox isolation profile, hosted on Cloudflare Containers. Bills per use and sleeps when idle.", adapter: "cloudflare_sandbox", providerId: "cloudflare_sandbox", transport: "service_binding", location: "remote", isolation: "sandbox", lane: "sandbox", capabilities: ["exec", "pty"], icon: Box },
  { id: "cf-container", name: "Cloudflare container applications", detail: "Raw Cloudflare container applications on the same host the sandbox profile uses; registered and visible, exec/PTY through the sandbox profile.", adapter: "cloudflare_container", providerId: "cloudflare_container", transport: "service_binding", location: "remote", isolation: "container", lane: "sandbox", capabilities: ["exec", "pty"], icon: Cpu },
];

export function ProviderTables({ tables }: { tables: ProviderTable[] }) {
  return (
    <div className="mt-3 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3">
      {tables.map((table) => (
        <div key={table.title} className="min-w-0">
          <h3 className="text-xs font-semibold">{table.title}</h3>
          {table.rows.length ? (
            <div className="mt-2 min-w-0 overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[480px] table-fixed text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-muted/40">
                    {table.headers.map((header) => (
                      <th key={header} scope="col" className="px-3 py-2 font-medium [overflow-wrap:anywhere] text-muted-foreground">{header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.map((row, index) => (
                    <tr key={`${row[0]}-${index}`} className="border-b border-border last:border-b-0">
                      {row.map((cell, cellIndex) => (
                        <td key={cellIndex} className={`px-3 py-2 align-top ${cellIndex === 0 ? "font-medium" : "text-muted-foreground"} [overflow-wrap:anywhere]`}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="mt-1 text-xs text-muted-foreground">{table.empty}</p>
          )}
        </div>
      ))}
    </div>
  );
}

function EvidenceRow({ label, value }: { label: string; value: string }) {
  return <div className="min-w-0"><dt className="mb-1 font-medium">{label}</dt><dd className="[overflow-wrap:anywhere] leading-5 text-muted-foreground">{value}</dd></div>;
}

export function RuntimeManagerPage({ embedded = false, returnTo }: { embedded?: boolean; returnTo?: string } = {}) {
  const [loading, setLoading] = useState(true);
  const [section, setSection] = useState<"devices" | "providers" | "cloudflare">("devices");
  const [cloudflareVisited, setCloudflareVisited] = useState(false);
  const [nativeStatus, setNativeStatus] = useState<{ online: boolean } | null>(null);
  const [serviceStatus, setServiceStatus] = useState<{
    supported: boolean; plist_installed: boolean; loaded: boolean; running: boolean;
    pid: number | null; disabled: boolean; starts_at_login: boolean; label: string;
  } | null>(null);
  const [serviceBusy, setServiceBusy] = useState(false);
  // Advanced-only local daemon choice (desktop app). Go is the invisible
  // default; user123 never meets this picker on the main path.
  const [daemonChoice, setDaemonChoice] = useState<{
    preference: string; running_implementation: string | null;
    preference_matches_running: boolean; bundled_rust: boolean; message: string;
  } | null>(null);
  const [daemonBusy, setDaemonBusy] = useState(false);
  const sessions = useTerminalSessionStore((state) => state.sessions);
  const [machines, setMachines] = useState<LocalStudioConnectionsResponse["machines"]>();
  const [evidence, setEvidence] = useState<RuntimeProviderEvidence | null>(null);
  const [discoveryNotes, setDiscoveryNotes] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [expandedRuntime, setExpandedRuntime] = useState<string | null>(null);
  const [terminalTarget, setTerminalTarget] = useState<RuntimeKind | null>(null);
  const [terminalCwd, setTerminalCwd] = useState("");
  const [probes, setProbes] = useState<Record<string, ProbeState>>({});
  const [createNotice, setCreateNotice] = useState<RuntimeKind | null>(null);
  const [discovering, setDiscovering] = useState<string | null>(null);
  const autoProbedRef = useRef<Set<string>>(new Set());
  const activeProject = useWorkStore((state) => state.projects.find((item) => item.id === (state.activeCodeProjectId ?? state.activeProjectId)));
  const createSession = useTerminalSessionStore((state) => state.createSession);

  async function loadEvidence() {
    try { setEvidence(await getRuntimeProviderEvidence()); } catch { /* evidence axis stays unknown */ }
  }

  async function loadMachines() {
    try {
      const result = await listLocalStudioConnections();
      setMachines(result.machines);
      return result.machines;
    } catch {
      return undefined;
    }
  }

  async function refresh(discover = false) {
    setLoading(true);
    setMessage(null);
    if (discover) {
      // Refresh probes the connected provider grants and registers what
      // they can see (Cloudflare container apps, Google Cloud VMs).
      // Discovery is evidence, not execution: exec/PTY stay unavailable
      // until a runtime connection is actually attached.
      const results = await Promise.all([
        discoverRuntimeProvider("cloudflare"),
        discoverRuntimeProvider("google_cloud"),
      ]);
      setDiscoveryNotes(results.flatMap((result) => {
        if (result.ok) return [];
        const label = result.provider === "cloudflare" ? "Cloudflare" : "Google Cloud";
        return [`${label} discovery: ${result.error || "failed"}${result.remediation ? ` — ${result.remediation}` : ""}`];
      }));
    }
    void loadEvidence();
    const registry = loadMachines();
    const invoke = getTauriInvoke();
    if (invoke) {
      try {
        const daemon = await invoke("ensure_agentsamd", {}) as { ok?: boolean };
        setNativeStatus({ online: daemon.ok === true });
      } catch (error) {
        setNativeStatus(null);
        setMessage(error instanceof Error ? error.message : String(error));
      }
      try {
        setServiceStatus(await invoke("agentsamd_service_status", {}) as typeof serviceStatus);
      } catch {
        setServiceStatus(null);
      }
      try {
        setDaemonChoice(await invoke("agentsamd_daemon_preference", {}) as typeof daemonChoice);
      } catch {
        setDaemonChoice(null);
      }
    } else {
      setNativeStatus(null);
      setServiceStatus(null);
    }
    await registry;
    setLoading(false);
  }

  async function refreshDiscovery(provider: "cloudflare" | "google_cloud") {
    setDiscovering(provider);
    const result = await discoverRuntimeProvider(provider);
    const label = provider === "cloudflare" ? "Cloudflare" : "Google Cloud";
    setDiscoveryNotes(result.ok
      ? [`${label} discovery refreshed. Registered resources are listed below; discovery alone does not enable exec/PTY.`]
      : [`${label} discovery: ${result.error || "failed"}${result.remediation ? ` — ${result.remediation}` : ""}`]);
    await Promise.all([loadEvidence(), loadMachines()]);
    setDiscovering(null);
  }

  async function verifyMachine(runtime: RuntimeCard) {
    const connectionId = runtime.machine?.connection_id;
    if (!connectionId) return;
    setProbes((old) => ({ ...old, [runtime.id]: { state: "checking" } }));
    try {
      const result = await verifyMachineRuntime(
        connectionId,
        runtime.machine?.execution_lane || runtime.lane,
      );
      setProbes((old) => ({ ...old, [runtime.id]: { state: "verified", checkedAt: result.checkedAt } }));
      window.dispatchEvent(new Event("agentsam:runtime-health-changed"));
      await Promise.all([loadMachines(), loadEvidence()]);
    } catch (error) {
      setProbes((old) => ({
        ...old,
        [runtime.id]: { state: "failed", error: error instanceof Error ? error.message : String(error) },
      }));
      await loadMachines();
    }
  }

  async function setServiceEnabled(enabled: boolean) {
    const invoke = getTauriInvoke();
    if (!invoke) return;
    setServiceBusy(true);
    try {
      setServiceStatus(await invoke("agentsamd_service_set_enabled", { enabled }) as typeof serviceStatus);
      const daemon = await invoke("ensure_agentsamd", {}) as { ok?: boolean };
      setNativeStatus({ online: daemon.ok === true });
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setServiceBusy(false);
    }
  }

  async function setDaemonPreference(daemon: "go" | "rust") {
    const invoke = getTauriInvoke();
    if (!invoke) return;
    setDaemonBusy(true);
    try {
      setDaemonChoice(await invoke("agentsamd_set_daemon_preference", { daemon }) as typeof daemonChoice);
      const status = await invoke("ensure_agentsamd", {}) as { ok?: boolean };
      setNativeStatus({ online: status.ok === true });
      setDaemonChoice(await invoke("agentsamd_daemon_preference", {}) as typeof daemonChoice);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setDaemonBusy(false);
    }
  }

  useEffect(() => {
    // An existing Cloudflare authorization callback returns here. Reopen the
    // Cloudflare view rather than leaving the user on unrelated device rows.
    if (new URLSearchParams(window.location.search).get("connection") === "cloudflare" || window.location.hash === "#cloudflare-runtime") {
      setCloudflareVisited(true);
      setSection("cloudflare");
    }
    void refresh();
    const onRuntimeHealthChanged = () => { void loadMachines(); };
    window.addEventListener("agentsam:runtime-health-changed", onRuntimeHealthChanged);
    return () => window.removeEventListener("agentsam:runtime-health-changed", onRuntimeHealthChanged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Structured matching on adapter/provider/lane/substrate, ranked by the
  // server status vocabulary. Duplicates are surfaced, never silently
  // resolved by whichever row a regex happened to hit first.
  const runtimes = useMemo(() => BASE_RUNTIMES.map((item): RuntimeCard => {
    const { machine, duplicateCount } = selectRuntimeMachine(item.id, machines?.items);
    const activeSession = sessions.find((session) => isConnectedRuntimeSession(item.id, session));
    return {
      ...item,
      activeSession,
      machine,
      duplicateCount,
      adapter: machine?.runtime_adapter || item.adapter,
      transport: machine?.transport || item.transport,
      detail: activeSession
        ? [activeSession.runtimeLabel || item.name, activeSession.cwd].filter(Boolean).join(" · ")
        : machine
          ? `${machine.name} · ${machine.status?.label || "registered machine"}${duplicateCount ? ` · ${duplicateCount} more record${duplicateCount === 1 ? "" : "s"} for this runtime` : ""}`
          : item.detail,
    };
  }), [sessions, machines]);

  // Auto-probe: a registered My Computer / Google Cloud machine that is not
  // verified gets one runtime.verify per connection on load, so the card
  // leaves "Not verified" on evidence instead of waiting for a click that
  // the old usable-gate made unreachable. Failure is specific, not generic.
  useEffect(() => {
    if (loading) return;
    for (const runtime of runtimes) {
      if (runtime.id !== "local" && runtime.id !== "gcp") continue;
      const connectionId = runtime.machine?.connection_id;
      if (!connectionId || autoProbedRef.current.has(connectionId)) continue;
      const view = providerRuntimeView({
        kind: runtime.id, evidence, machine: runtime.machine,
        hasActiveSession: Boolean(runtime.activeSession), probe: probes[runtime.id],
      });
      if (!view.shouldAutoProbe) continue;
      autoProbedRef.current.add(connectionId);
      void verifyMachine(runtime);
    }
    // verifyMachine is stable enough for this one-shot probe; probes change
    // state but autoProbedRef prevents repeats.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, runtimes, evidence]);

  const local = runtimes.find((item) => item.id === "local");
  const localView = local ? providerRuntimeView({
    kind: "local", evidence, machine: local.machine,
    hasActiveSession: Boolean(local.activeSession), probe: probes.local,
    nativeOnline: nativeStatus?.online ?? null,
  }) : null;

  const openSection = (next: typeof section) => {
    if (next === "cloudflare") setCloudflareVisited(true);
    setSection(next);
  };

  return (
    <div className={embedded ? "grid w-full min-w-0 grid-cols-[minmax(0,1fr)] gap-5" : "mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-5 p-4 sm:p-6 lg:p-8"}>
      {!embedded ? <header className="flex min-w-0 flex-wrap items-start gap-4">
        <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card"><Cpu className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">Machines &amp; Runtimes</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">Manage execution environments separately from connected provider accounts. A detected CLI or authorized account is not a running container or terminal.</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void refresh(true)}>
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
        </Button>
      </header> : null}
      <nav aria-label="Machine and runtime views" className="flex min-w-0 flex-wrap gap-1 rounded-lg border border-border bg-card p-1">
        {([["devices", "Devices", Monitor], ["providers", "Execution providers", Cpu], ["cloudflare", "Cloudflare", Cloud]] as const).map(([id, label, Icon]) => (
          <button key={id} type="button" aria-pressed={id === section} aria-controls={`runtime-view-${id}`}
            className={`inline-flex min-h-10 min-w-0 items-center gap-2 rounded-md px-3 text-sm font-medium ${id === section ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/50"}`}
            onClick={() => openSection(id)}>
            <Icon className="size-4 shrink-0" aria-hidden="true" />{label}
          </button>
        ))}
      </nav>
      <div id="runtime-view-devices" hidden={section !== "devices"} className="min-w-0"><MachinesPanel /></div>
      {cloudflareVisited ? <div id="runtime-view-cloudflare" hidden={section !== "cloudflare"} className="min-w-0"><CloudflareRuntimePanel returnTo={returnTo} /></div> : null}
      <section id="runtime-view-providers" hidden={section !== "providers"} className="min-w-0">
      <header className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-[1_1_17rem]"><h2 className="text-base font-semibold">Execution providers</h2><p className="mt-1 text-sm text-muted-foreground">Inspect verified execution capabilities independently of provider grant and device registration.</p></div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void refresh(true)}>
            {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh discovery
          </Button>
          <a className="inline-flex min-h-9 items-center rounded-lg border border-border px-3 text-xs font-medium hover:bg-muted" href="/admin/settings/customize?view=plugins">Manage connected providers</a>
        </div>
      </header>
      {discoveryNotes.length ? <div className="mt-3 space-y-1 rounded-lg border border-border p-3">{discoveryNotes.map((note) => <p key={note} className="[overflow-wrap:anywhere] text-xs text-muted-foreground" role="status">{note}</p>)}</div> : null}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 pt-4">
        {runtimes.map((runtime) => {
          const Icon = runtime.icon;
          const view = providerRuntimeView({
            kind: runtime.id, evidence, machine: runtime.machine,
            hasActiveSession: Boolean(runtime.activeSession), probe: probes[runtime.id],
            nativeOnline: runtime.id === "local" ? nativeStatus?.online ?? null : null,
            localConnectionId: local?.machine?.connection_id || undefined,
          });
          const probe = probes[runtime.id];
          const discoveryProvider = runtime.id === "gcp" ? "google_cloud" as const
            : runtime.id.startsWith("cf-") ? "cloudflare" as const : null;
          return (
            <section key={runtime.id} aria-label={runtime.name} className="min-w-0 rounded-xl border border-border bg-card p-4">
              <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3 gap-y-4">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon className="size-4" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-medium">{runtime.name}</h2>
                    <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">
                      {runtime.activeSession ? "Runtime connected"
                        : view.attachable ? "Machine verified · PTY not attached"
                        : probe?.state === "checking" ? "Verifying…"
                        : view.grantPresent ? "Registered · exec/PTY not available"
                        : "Not verified"}
                    </span>
                  </div>
                  <p className="mt-1 [overflow-wrap:anywhere] text-xs text-muted-foreground">{runtime.detail}</p>
                  <p className="mt-2 [overflow-wrap:anywhere] text-xs leading-5 text-muted-foreground">{view.nextAction}</p>
                </div>
                {expandedRuntime === runtime.id ? <div className="col-span-2 min-w-0 rounded-lg border border-border bg-background p-3">
                  <h3 className="mb-3 text-sm font-medium">Runtime evidence</h3>
                  <dl className="grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-3 text-xs">
                    <EvidenceRow label="Grant" value={view.grant} />
                    <EvidenceRow label="Discovery" value={view.discovery} />
                    <EvidenceRow label="Exec/PTY" value={view.exec} />
                    {view.sandboxProfile ? <EvidenceRow label="Sandbox" value={`Profile on ${view.sandboxProfile.hosts.join(" / ")} · ${view.sandboxProfile.cost} ${view.sandboxProfile.lifecycle}`} /> : null}
                  </dl>
                  <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-3 pt-2 text-xs">
                    {runtime.id === "local" && daemonChoice ? (
                      <div className="pt-1">
                        <details>
                          <summary className="cursor-pointer text-xs text-muted-foreground">Advanced: local daemon</summary>
                          <div className="mt-2 flex flex-wrap items-center gap-2">
                            <label className="text-xs font-medium" htmlFor="local-daemon-choice">Daemon</label>
                            <select
                              id="local-daemon-choice"
                              className="min-h-9 rounded-md border border-border bg-background px-2 text-xs"
                              value={daemonChoice.preference}
                              disabled={daemonBusy}
                              onChange={(event) => void setDaemonPreference(event.target.value as "go" | "rust")}
                            >
                              <option value="go">Go (default)</option>
                              <option value="rust">Rust{daemonChoice.bundled_rust ? "" : " (not bundled; uses agentsam-machine on PATH)"}</option>
                            </select>
                            <span className="text-xs text-muted-foreground">
                              {daemonChoice.running_implementation
                                ? daemonChoice.preference_matches_running
                                  ? `Running: ${daemonChoice.running_implementation}. New terminal sessions record daemon_implementation='${daemonChoice.running_implementation}'.`
                                  : `Selected ${daemonChoice.preference}, but the ${daemonChoice.running_implementation} daemon is running (started outside this app, e.g. at login). It was not stopped; sessions keep recording '${daemonChoice.running_implementation}' until it exits.`
                                : "Daemon not running; the selected daemon starts with the app."}
                            </span>
                          </div>
                        </details>
                      </div>
                    ) : null}
                    {runtime.id === "local" && serviceStatus?.supported ? (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        <span className="font-medium">Mac service</span>
                        <p className="min-w-0 [overflow-wrap:anywhere] text-muted-foreground">
                          {serviceStatus.disabled
                            ? "Disabled in macOS Login Items — will not start at login"
                            : serviceStatus.starts_at_login
                              ? `Starts at login via launchd${serviceStatus.running ? ` · running${serviceStatus.pid ? ` (pid ${serviceStatus.pid})` : ""}` : serviceStatus.loaded ? " · loaded, not running" : " · not loaded yet"}`
                              : serviceStatus.plist_installed
                                ? "LaunchAgent installed but not set to start at login"
                                : "Not installed as a Mac background service — runs only while the app is open"}
                        </p>
                        <button type="button" disabled={serviceBusy} className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50" onClick={() => void setServiceEnabled(!serviceStatus.starts_at_login)}>
                          {serviceBusy ? "Working…" : serviceStatus.starts_at_login ? "Don't start at login" : "Start at login"}
                        </button>
                        <button type="button" className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" onClick={() => { const invoke = getTauriInvoke(); if (invoke) void invoke("agentsamd_open_login_items", {}); }}>
                          Open Login Items settings
                        </button>
                      </div>
                    ) : null}
                  </div>
                  {runtime.id === "local" ? <div className="mt-3 min-w-0"><MacBackgroundPanel /></div> : null}
                  {view.actions?.length ? (
                    <div className="mt-2 flex flex-wrap gap-1.5" aria-label="Apple container actions">
                      {view.actions.map((action) => (
                        <button key={action.id} type="button" disabled={!action.available}
                          title={action.available ? action.label : action.reason}
                          className="inline-flex min-h-8 items-center rounded-md border border-border px-2.5 text-xs hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
                          onClick={() => {
                            if (action.id === "create_sandbox") setCreateNotice(runtime.id);
                            else setExpandedRuntime(runtime.id);
                          }}>
                          {action.label}
                        </button>
                      ))}
                      {view.actions.some((action) => !action.available && action.reason) ? (
                        <p className="w-full text-xs text-muted-foreground">
                          {view.actions.find((action) => !action.available && action.reason)?.reason}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  {view.projects?.length ? (
                    <p className="mt-2 [overflow-wrap:anywhere] text-xs text-muted-foreground">Projects: {view.projects.join(", ")}</p>
                  ) : null}
                  <ProviderTables tables={view.tables} />
                </div> : null}
                <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2 border-t border-border pt-3">
                <button type="button" className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" aria-expanded={expandedRuntime === runtime.id} onClick={() => setExpandedRuntime(value => value === runtime.id ? null : runtime.id)}>
                  {expandedRuntime === runtime.id ? "Hide details" : "Details"}
                </button>
                {view.canRefreshDiscovery && discoveryProvider ? (
                  <button type="button" disabled={discovering !== null} className="inline-flex min-h-9 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50" onClick={() => void refreshDiscovery(discoveryProvider)}>
                    {discovering === discoveryProvider ? <Loader2 className="size-3 animate-spin" /> : <RefreshCw className="size-3" />} Refresh discovery
                  </button>
                ) : null}
                {view.canVerify ? (
                  <button type="button" disabled={probe?.state === "checking"} className="inline-flex min-h-9 items-center gap-1 rounded-md border border-border px-3 text-xs hover:bg-muted disabled:opacity-50" onClick={() => void verifyMachine(runtime)}>
                    {probe?.state === "checking" ? <Loader2 className="size-3 animate-spin" /> : null}
                    {view.attachable && !runtime.activeSession ? "Re-verify machine" : "Verify machine"}
                  </button>
                ) : null}
                {view.createAction ? (
                  <button type="button" aria-expanded={createNotice === runtime.id} className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" onClick={() => setCreateNotice(value => value === runtime.id ? null : runtime.id)}>
                    {view.createAction.label}
                  </button>
                ) : null}
                {view.attachable && runtime.capabilities.includes("pty") ? (
                  <Button type="button" size="sm" onClick={() => { setTerminalCwd(""); setTerminalTarget(runtime.id); }}>
                    <TerminalIcon className="size-4" /> {runtime.activeSession ? "New terminal" : "Connect terminal"}
                  </Button>
                ) : runtime.id.startsWith("cf-") ? (
                  <button type="button" className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" onClick={() => openSection("cloudflare")}>Open Cloudflare panel</button>
                ) : runtime.id === "gcp" && !view.grantPresent ? (
                  <a className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" href="/admin/settings/customize?view=plugins">Provider settings</a>
                ) : null}
                </div>
              </div>
              {createNotice === runtime.id && view.createAction ? (
                <ProviderCreatePanel
                  kind={runtime.id}
                  view={view}
                  evidence={evidence}
                  localConnectionId={local?.machine?.connection_id || undefined}
                  onChanged={() => { void Promise.all([loadEvidence(), loadMachines()]); }}
                />
              ) : null}
              {terminalTarget === runtime.id ? (
                <form className="mt-4 grid gap-3 border-t border-border pt-4" onSubmit={event => {
                  event.preventDefault();
                  const cwd = terminalCwd.trim();
                  createSession({
                    cwd: cwd || (runtime.location === "local" ? activeProject?.workspaceRoot : undefined) || undefined, cwdMode: "machine",
                    connectionId: runtime.machine?.connection_id || runtime.activeSession?.connectionId || "runtime-auto",
                    instanceId: runtime.machine?.id || runtime.activeSession?.instanceId,
                    lane: runtime.lane,
                    runtimeProviderId: runtime.providerId,
                    executionLocation: runtime.location,
                    isolationMode: runtime.isolation,
                    runtimeLabel: runtime.name,
                  });
                  setTerminalTarget(null);
                  useWorkStore.getState().setTerminalOpen(true);
                }}>
                  <label className="grid gap-1 text-sm font-medium">
                    Starting directory
                    <input className="min-h-11 w-full min-w-0 rounded-md border border-border bg-background px-3 text-sm font-normal" value={terminalCwd} onChange={event=>setTerminalCwd(event.target.value)} placeholder="Machine default directory" autoComplete="off" spellCheck={false}/>
                  </label>
                  <p className="text-xs text-muted-foreground">Enter a path on this machine, or leave blank for its default. Existing device and account restrictions still apply.</p>
                  <div className="flex flex-wrap gap-2">
                    {runtime.id === "local" && activeProject?.workspaceRoot ? <Button type="button" size="sm" variant="outline" onClick={()=>setTerminalCwd(activeProject.workspaceRoot || "")}>Use project folder</Button> : null}
                    {runtime.activeSession?.cwd ? <Button type="button" size="sm" variant="outline" onClick={()=>setTerminalCwd(runtime.activeSession?.cwd || "")}>Use current terminal folder</Button> : null}
                  </div>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Button type="button" size="sm" variant="ghost" onClick={()=>setTerminalTarget(null)}>Cancel</Button>
                    <Button type="submit" size="sm">Open terminal</Button>
                  </div>
                </form>
              ) : null}
              {expandedRuntime === runtime.id ? (
                <div className="mt-4 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,12rem),1fr))] gap-3 border-t border-border pt-4 text-xs [overflow-wrap:anywhere]">
                  <div><p className="text-muted-foreground">Provider</p><p className="mt-1 font-medium">{runtime.providerId}</p></div>
                  <div><p className="text-muted-foreground">Location · isolation</p><p className="mt-1 font-medium">{runtime.location} · {runtime.isolation}</p></div>
                  <div><p className="text-muted-foreground">Connection transport</p><p className="mt-1 font-medium">{runtime.transport.replaceAll("_", " ")}</p></div>
                  <div><p className="text-muted-foreground">Adapter</p><p className="mt-1 font-medium">{runtime.adapter}</p></div>
                  <div><p className="text-muted-foreground">Expected capabilities</p><p className="mt-1 font-medium">{runtime.capabilities.join(", ")} (adapter contract)</p></div>
                  <div><p className="text-muted-foreground">Workspace</p><p className="mt-1 font-medium">{activeProject?.workspaceRoot || "Machine default directory"}</p></div>
                  {runtime.activeSession ? <div className="col-span-full"><p className="text-muted-foreground">Verified session</p><p className="mt-1 break-all font-medium">{runtime.activeSession.connectionId} · {runtime.activeSession.cwd || "Default directory"}{runtime.activeSession.runtimeSessionId ? ` · PTY ${runtime.activeSession.runtimeSessionId}` : ""}{runtime.activeSession.daemonPid ? ` · pid ${runtime.activeSession.daemonPid}` : ""}</p></div> : <p className="text-muted-foreground col-span-full">No active PTY session in this Work view. {view.attachable ? "Use Connect terminal to attach one." : view.nextAction}</p>}
                </div>
              ) : null}
              {runtime.id === "docker" && expandedRuntime === "docker" ?
                <div className="mt-4 grid gap-4 border-t border-border pt-4">
                  <AppleContainerPanel
                    localConnectionId={local?.machine?.connection_id || undefined}
                    onChanged={() => { void Promise.all([loadEvidence(), loadMachines()]); }}
                  />
                  <DockerConnectionPanel />
                </div> : null}
            </section>
          );
        })}
      </div>
      {local?.activeSession ? <p className="text-xs text-muted-foreground">Your computer is available for terminal sessions.</p> : localView?.attachable ? <p className="text-xs text-muted-foreground">Your computer is verified. Connect a terminal from My Computer above.</p> : null}
      </section>
      {message ? <p className="[overflow-wrap:anywhere] text-sm text-destructive" role="alert">{message}</p> : null}
    </div>
  );
}
