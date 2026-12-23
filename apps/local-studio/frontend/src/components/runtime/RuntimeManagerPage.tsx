import { useEffect, useMemo, useState } from "react";
import { Box, Cloud, Container, Cpu, Loader2, Monitor, RefreshCw } from "lucide-react";
import { TerminalIcon } from "@/lib/icons/terminal-icon";
import { Button } from "@/components/ui/button";
import { discoverRuntimeProvider, getRuntimeProviderEvidence, listLocalStudioConnections, type LocalStudioConnectionsResponse, type RuntimeProviderEvidence } from "@/lib/connections/client";
import { DockerConnectionPanel } from "./DockerConnectionPanel";
import { MachinesPanel } from "./MachinesPanel";
import { CloudflareRuntimePanel } from "./CloudflareRuntimePanel";
import { getTauriInvoke } from "@/lib/desktop/tauri";
import { isConnectedRuntimeSession, type RuntimeKind } from "./runtime-sessions";
import { isVerifiedMachine, selectRuntimeMachine } from "./runtime-machine-matching";
import { useTerminalSessionStore, type StudioTerminalSession } from "@/lib/work/terminal-sessions";
import { useWorkStore } from "@/lib/work/store";

type RuntimeState = "online" | "available" | "offline" | "setup_required" | "unknown";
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
  state: RuntimeState;
  capabilities: string[];
  missing?: string[];
  icon: typeof Monitor;
  activeSession?: StudioTerminalSession;
  machine?: NonNullable<LocalStudioConnectionsResponse["machines"]>["items"][number];
  duplicateCount?: number;
};

const BASE_RUNTIMES: RuntimeCard[] = [
  { id: "local", name: "My Computer", detail: "Native machine execution through agentsamd. Workspace files are provided by the local workspace service; Docker is not required.", adapter: "agentsamd", providerId: "agentsamd", transport: "loopback_http", location: "local", isolation: "none", lane: "local", state: "unknown", capabilities: ["exec", "pty", "process"], icon: Monitor },
  { id: "docker", name: "Docker (optional)", detail: "A local container provider. Select it only when container isolation is requested; it is not the local machine runtime.", adapter: "docker_engine", providerId: "docker_engine", transport: "local_socket", location: "local", isolation: "container", lane: "local", state: "unknown", capabilities: ["exec", "pty", "container filesystem"], icon: Container },
  { id: "gcp", name: "Google Cloud", detail: "Remote machine provider. Location is independent from isolation.", adapter: "agentsamd", providerId: "google_cloud", transport: "cloudflare_tunnel", location: "remote", isolation: "none", lane: "remote", state: "unknown", capabilities: ["exec", "pty"], icon: Cloud },
  { id: "cf-sandbox", name: "Cloudflare Sandbox", detail: "Cloudflare's sandbox adapter. Sandbox is an isolation profile; Cloudflare is one provider that can implement it.", adapter: "cloudflare_sandbox", providerId: "cloudflare_sandbox", transport: "service_binding", location: "remote", isolation: "sandbox", lane: "sandbox", state: "unknown", capabilities: ["exec", "pty"], icon: Box },
  { id: "cf-container", name: "Cloudflare Container", detail: "A provider-specific hosted container. It is not the generic sandbox selection.", adapter: "cloudflare_container", providerId: "cloudflare_container", transport: "service_binding", location: "remote", isolation: "container", lane: "sandbox", state: "unknown", capabilities: ["exec", "pty"], icon: Cpu },
];

function evidenceLine(kind: RuntimeKind, evidence: RuntimeProviderEvidence | null): string | null {
  if (!evidence) return null;
  const when = (value?: string | null) => value ? ` · verified ${new Date(value).toLocaleString()}` : "";
  if (kind === "cf-sandbox" || kind === "cf-container") {
    const cf = evidence.providers.cloudflare;
    const resources = cf.resources.filter((row) =>
      kind === "cf-sandbox" ? row.provider_product === "cloudflare_sandbox" : row.provider_product === "cloudflare_container");
    const grant = cf.grant.accounts[0];
    if (!grant) return "Cloudflare is not connected yet — use Connect Cloudflare in the Cloudflare panel above.";
    const names = resources.map((row) => `${row.name} (${row.classification || row.status})`).join(", ");
    return `Cloudflare grant recorded${grant.containers_scope ? " with containers scope" : " without containers scope — add it from the Cloudflare panel above"}`
      + ` · ${resources.length} application${resources.length === 1 ? "" : "s"} registered${names ? `: ${names}` : ""}`
      + `${when(cf.discovery.verified_at)} · exec/PTY not available until an AgentSam sandbox/container Worker is deployed and bound.`;
  }
  if (kind === "gcp") {
    const gcp = evidence.providers.google_cloud;
    const connection = gcp.grant.connections[0];
    if (!connection) return "Google Cloud grant: not connected. Connect Google Cloud in provider settings, then Refresh to discover projects and VMs.";
    const projects = connection.projects?.map((project) => project.project_id).join(", ");
    const names = gcp.resources.map((row) => `${row.name} (${row.project_id || ""}${row.zone ? `/${row.zone}` : ""}, ${row.status})`).join(", ");
    return `Google Cloud grant recorded${connection.read_scope ? " with read scope" : " without read scope"}`
      + `${projects ? ` · projects: ${projects}` : ""}${connection.project_selection_required ? " · project selection required" : ""}`
      + ` · ${gcp.resources.length} VM${gcp.resources.length === 1 ? "" : "s"} registered${names ? `: ${names}` : ""}`
      + `${when(gcp.discovery.verified_at)} · exec/PTY needs a verified agentsamd connection to the VM`
      + `${gcp.create.available ? "" : ` · creating VMs: ${gcp.create.reason || "unavailable"}`}.`;
  }
  if (kind === "docker") {
    const docker = evidence.providers.local_containers.docker;
    const apple = evidence.providers.local_containers.apple_container;
    const parts: string[] = [];
    if (docker.containers.length) parts.push(`Docker: ${docker.containers.length} container${docker.containers.length === 1 ? "" : "s"} registered${when(docker.verified_at)} (reported by your computer's bridge)`);
    if (apple.containers.length) parts.push(`Apple container: ${apple.containers.length} registered${when(apple.verified_at)}`);
    return parts.length ? `${parts.join(" · ")} · PTY not attached.` : null;
  }
  return null;
}

export function RuntimeManagerPage({ embedded = false }: { embedded?: boolean } = {}) {
  const [loading, setLoading] = useState(true);
  const [nativeStatus, setNativeStatus] = useState<{ online: boolean } | null>(null);
  const sessions = useTerminalSessionStore((state) => state.sessions);
  const [machines, setMachines] = useState<LocalStudioConnectionsResponse["machines"]>();
  const [evidence, setEvidence] = useState<RuntimeProviderEvidence | null>(null);
  const [discoveryNotes, setDiscoveryNotes] = useState<string[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [expandedRuntime, setExpandedRuntime] = useState<string | null>(null);
  const [terminalTarget, setTerminalTarget] = useState<RuntimeKind | null>(null);
  const [terminalCwd, setTerminalCwd] = useState("");
  const activeProject = useWorkStore((state) => state.projects.find((item) => item.id === (state.activeCodeProjectId ?? state.activeProjectId)));
  const createSession = useTerminalSessionStore((state) => state.createSession);

  async function loadEvidence() {
    try { setEvidence(await getRuntimeProviderEvidence()); } catch { /* evidence axis stays unknown */ }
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
    const registry = listLocalStudioConnections().then(result => result.machines, () => undefined);
    const invoke = getTauriInvoke();
    if (invoke) {
      try {
        const daemon = await invoke("ensure_agentsamd", {}) as { ok?: boolean };
        setNativeStatus({ online: daemon.ok === true });
      } catch (error) {
        setNativeStatus(null);
        setMessage(error instanceof Error ? error.message : String(error));
      }
    } else {
      // The hosted browser discovers connected PTYs from the live terminal store;
      // Tauri-specific probes are not evidence that a hosted lane is unavailable.
      setNativeStatus(null);
    }
    setMachines(await registry);
    setLoading(false);
  }

  useEffect(() => {
    void refresh();
    const onRuntimeHealthChanged = () => {
      void listLocalStudioConnections().then(result => setMachines(result.machines)).catch(() => undefined);
    };
    window.addEventListener("agentsam:runtime-health-changed", onRuntimeHealthChanged);
    return () => window.removeEventListener("agentsam:runtime-health-changed", onRuntimeHealthChanged);
  }, []);
  // Machine-registry evidence is distinct from an attached PTY session. A
  // recently healthy, account-scoped machine may be selected for connection;
  // only the actual terminal handshake can mark it connected.
  // Structured matching on adapter/provider/lane/substrate, ranked by the
  // server status vocabulary. Duplicates are surfaced, never silently
  // resolved by whichever row a regex happened to hit first.
  const registeredMachine = (kind: RuntimeKind) => selectRuntimeMachine(kind, machines?.items);
  const healthyMachine = isVerifiedMachine;
  const runtimes = useMemo(() => BASE_RUNTIMES.map((item): RuntimeCard => {
    const { machine, duplicateCount } = registeredMachine(item.id);
    const activeSession = sessions.find((session) => isConnectedRuntimeSession(item.id, session));
    const state: RuntimeState = activeSession ? "online"
      : healthyMachine(machine) ? "available"
      : item.id === "local" && nativeStatus ? (nativeStatus.online ? "available" : "offline")
      : "unknown";
    return {
      ...item,
      state,
      activeSession,
      machine,
      duplicateCount,
      adapter: machine?.runtime_adapter || item.adapter,
      transport: machine?.transport || item.transport,
      detail: activeSession ? [activeSession.runtimeLabel || item.name, activeSession.cwd].filter(Boolean).join(" · ")
        : machine
          ? `${machine.name} · ${machine.status?.label || (healthyMachine(machine) ? "verified machine" : "registered machine, connection not verified")}${duplicateCount ? ` · ${duplicateCount} more record${duplicateCount === 1 ? "" : "s"} for this runtime` : ""} · PTY not attached`
          : item.detail,
    };
  }), [sessions, nativeStatus, machines]);
  const local = runtimes.find((item) => item.id === "local");

  return (
    <div className={embedded ? "space-y-6" : "mx-auto flex w-full max-w-4xl flex-col gap-6 p-4 sm:p-6 lg:p-8"}>
      {!embedded ? <header className="flex items-start gap-4">
        <div className="flex size-11 items-center justify-center rounded-xl border border-border bg-card"><Cpu className="size-5" /></div>
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold tracking-tight">Machines &amp; Runtimes</h1>
          <p className="mt-1 max-w-2xl text-sm leading-6 text-muted-foreground">Manage execution environments separately from connected provider accounts. A detected CLI or authorized account is not a running container or terminal.</p>
        </div>
        <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void refresh(true)}>
          {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
        </Button>
      </header> : null}
      {discoveryNotes.length ? <div className="mx-auto w-full max-w-3xl space-y-1">{discoveryNotes.map((note) => <p key={note} className="text-xs text-muted-foreground" role="status">{note}</p>)}</div> : null}
      <MachinesPanel />
      <CloudflareRuntimePanel />
      <details className="mx-auto w-full max-w-3xl rounded-xl border border-border p-4">
      <summary className="cursor-pointer text-sm font-medium">Advanced runtime settings</summary>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3">
        <div><h2 className="text-sm font-semibold">Execution providers</h2><p className="mt-1 max-w-3xl text-xs text-muted-foreground">Location, isolation and provider are independent. Local execution uses agentsamd directly; Docker is optional. Sandbox is an isolation mode, not a Cloudflare product.</p></div>
        <div className="flex items-center gap-2">
          {embedded ? <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void refresh(true)}>
            {loading ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Refresh
          </Button> : null}
          <a className="inline-flex min-h-9 items-center rounded-lg border border-border px-3 text-xs font-medium hover:bg-muted" href="/admin/settings/customize?view=plugins">Manage connected providers</a>
        </div>
      </div>
      <div className="grid gap-3">
        {runtimes.map((runtime) => {
          const Icon = runtime.icon;
          const usable = runtime.state === "online" || ((runtime.id === "local" || runtime.id === "gcp" || runtime.id === "docker") && runtime.state === "available");
          return (
            <section key={runtime.id} className="rounded-xl border border-border bg-card p-4">
              <div className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-3 sm:flex sm:items-start">
                <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted"><Icon className="size-4" /></div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-medium">{runtime.name}</h2>
                    <span className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground">{runtime.state === "online" ? "Runtime connected" : runtime.state === "available" ? (runtime.machine || runtime.id === "local" ? "Machine available · PTY not attached" : "Tool detected · not attached") : runtime.state === "setup_required" ? "Setup needed" : runtime.state === "offline" ? "Offline" : "Not verified"}</span>
                  </div>
                  <p className="mt-1 break-words text-xs text-muted-foreground">{runtime.detail}</p>
                  {evidenceLine(runtime.id, evidence) ? <p className="mt-1 break-words text-xs text-muted-foreground">{evidenceLine(runtime.id, evidence)}</p> : null}
                  {runtime.missing?.length ? <p className="mt-2 text-xs text-muted-foreground">{runtime.missing.join(", ")}</p> : null}
                  {runtime.id === "docker" ? <p className="mt-2 text-xs text-muted-foreground">Open Details to verify an engine through the Docker integration.</p> : null}
                  {runtime.id !== "local" && runtime.state === "unknown" && !evidenceLine(runtime.id, evidence) ? <p className="mt-2 text-xs text-muted-foreground">Connect the provider and attach an authorized runtime before a terminal can start.</p> : null}
                </div>
                <div className="col-span-2 flex min-w-0 flex-wrap items-center gap-2 sm:shrink-0">
                <button type="button" className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" aria-expanded={expandedRuntime === runtime.id} onClick={() => setExpandedRuntime(value => value === runtime.id ? null : runtime.id)}>
                  {expandedRuntime === runtime.id ? "Hide details" : "Details"}
                </button>
                {usable && runtime.capabilities.includes("pty") ? (
                  <Button type="button" size="sm" onClick={() => { setTerminalCwd(""); setTerminalTarget(runtime.id); }}>
                    <TerminalIcon className="size-4" /> {runtime.activeSession ? "New terminal" : "Connect terminal"}
                  </Button>
                ) : runtime.id.startsWith("cf-") ? (
                  <button type="button" className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" onClick={() => document.getElementById("cloudflare-runtime")?.scrollIntoView({ behavior: "smooth", block: "start" })}>Open Cloudflare panel</button>
                ) : runtime.id === "gcp" ? (
                  <a className="inline-flex min-h-9 items-center rounded-md border border-border px-3 text-xs hover:bg-muted" href="/admin/settings/customize?view=plugins">Provider settings</a>
                ) : null}
                </div>
              </div>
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
                <div className="mt-4 grid gap-3 border-t border-border pt-4 text-xs sm:grid-cols-3">
                  <div><p className="text-muted-foreground">Provider</p><p className="mt-1 font-medium">{runtime.providerId}</p></div>
                  <div><p className="text-muted-foreground">Location · isolation</p><p className="mt-1 font-medium">{runtime.location} · {runtime.isolation}</p></div>
                  <div><p className="text-muted-foreground">Connection transport</p><p className="mt-1 font-medium">{runtime.transport.replaceAll("_", " ")}</p></div>
                  <div><p className="text-muted-foreground">Expected capabilities</p><p className="mt-1 font-medium">{runtime.capabilities.join(", ")} (adapter contract)</p></div>
                  {runtime.activeSession ? <div className="sm:col-span-3"><p className="text-muted-foreground">Verified session</p><p className="mt-1 break-all font-medium">{runtime.activeSession.connectionId} · {runtime.activeSession.cwd || "Default directory"}</p></div> : <p className="text-muted-foreground sm:col-span-3">No active PTY session in this Work view. Use Connect terminal to request a live session; registered-machine health alone is not a terminal grant.</p>}
                </div>
              ) : null}
              {runtime.id === "docker" && expandedRuntime === "docker" ?
                <div className="mt-4 border-t border-border pt-4"><DockerConnectionPanel /></div> : null}
            </section>
          );
        })}
      </div>
      </details>
      {local?.state === "online" ? <p className="text-xs text-muted-foreground">Your computer is available for terminal sessions.</p> : null}
      {message ? <p className="text-sm text-destructive" role="alert">{message}</p> : null}
    </div>
  );
}
