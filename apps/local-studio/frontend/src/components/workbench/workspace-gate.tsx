import { useState } from "react";
import { FolderGit2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useWorkStore, type StudioApplication } from "@/lib/work/store";
import { isAuthorizedHostProject, projectNeedsConnection } from "@/lib/work/workspace-restore";
import { DEFAULT_LOCAL_WORKSPACE_URL } from "@/lib/work/workspace-fs";
import { requestAgentsamdPairing } from "@/lib/work/agentsamd-client";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";

type Props = {
  project: Project | null;
  force?: boolean;
  /** Explicit user gesture to open a Chromium web/PWA File System Access folder. */
  onOpenBrowserFolder?: () => Promise<void>;
  application?: StudioApplication;
  onProjectSelect?: (id: string) => void;
};

/** Connects the editor to a real, authorized filesystem. */
export function WorkspaceGate({ project, force = false, onOpenBrowserFolder, application = "agentsam", onProjectSelect }: Props) {
  const connectHost = useWorkStore((s) => s.createFilesystemProject);
  const projects = useWorkStore((s) => s.projects);
  const setActiveProject = useWorkStore((s) => s.setActiveProject);
  const [pairing, setPairing] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const needsGate = force || projectNeedsConnection(project) || !project;
  const hostNeedsReconnect = project?.kind === "filesystem" && !isAuthorizedHostProject(project);
  if (!needsGate && !hostNeedsReconnect) return null;

  const hosts = projects.filter((item) => isAuthorizedHostProject(item));

  async function connect() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const projectId = await connectHost({
        root: "",
        name: name.trim() || undefined,
        runtimeBaseUrl: DEFAULT_LOCAL_WORKSPACE_URL,
        application,
      });
      onProjectSelect?.(projectId);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function pairComputer() {
    if (pairing || busy) return;
    setPairing(true);
    setError(null);
    try {
      const result = await requestAgentsamdPairing();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      await connect();
    } finally {
      setPairing(false);
    }
  }

  return (
    <div className="work-workspace-gate" role="region" aria-label="Connect a real workspace">
      <div className="work-workspace-gate__card">
        <h2>{hostNeedsReconnect ? "Reconnect authorized host" : "Open a real project"}</h2>
        <p>
          {hostNeedsReconnect
            ? "This workspace remembers a host root, but its runtime connection is missing or stale. Reconnect the host to access its files and terminal."
            : "Connect a host workspace to work with its actual files, language services, and terminal."}
        </p>

        {hosts.length ? (
          <div className="work-workspace-gate__hosts">
            <p className="work-workspace-gate__label">Restore authorized workspace</p>
            {hosts.map((host) => (
              <Button
                key={host.id}
                type="button"
                variant={host.id === project?.id ? "default" : "outline"}
                size="sm"
                className="w-full justify-start"
                onClick={() => { if (onProjectSelect) onProjectSelect(host.id); else setActiveProject(host.id); }}
              >
                <FolderGit2 className="size-3.5" />
                <span className="truncate">{host.name}</span>
                <span className="ml-auto truncate text-[10px] opacity-70">{host.workspaceRoot}</span>
              </Button>
            ))}
          </div>
        ) : null}

        <label className="work-workspace-gate__field">
          Display name
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="agentsam-sdk" maxLength={80} />
        </label>
        {error ? <p role="alert" className="work-workspace-gate__error">{error}</p> : null}
        <div className="work-workspace-gate__actions">
          <Button type="button" onClick={() => void connect()} disabled={busy || pairing}>
            <RefreshCw className={"size-3.5" + (busy ? " animate-spin" : "")} />
            {busy ? "Connecting…" : hostNeedsReconnect ? "Reconnect computer" : "Open local files"}
          </Button>
          <Button type="button" variant="outline" onClick={() => void pairComputer()} disabled={busy || pairing}>
            <FolderGit2 className={"size-3.5" + (pairing ? " animate-pulse" : "")} />
            {pairing ? "Waiting for approval…" : "Pair this computer"}
          </Button>
          {onOpenBrowserFolder ? (
            <Button type="button" variant="outline" onClick={() => void onOpenBrowserFolder()}>
              <FolderGit2 className="size-3.5" /> Open browser folder
            </Button>
          ) : null}
        </div>
        <p className="work-workspace-gate__hint">
          Local files and terminals use the installed AgentSam machine runtime. It can access ordinary paths allowed to your computer user; opening a project does not register or restrict the daemon. Browser folder access remains available when using the web app.
        </p>
      </div>
    </div>
  );
}
