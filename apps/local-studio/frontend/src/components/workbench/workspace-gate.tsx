import { useState } from "react";
import { FolderGit2, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useWorkStore, type StudioApplication } from "@/lib/work/store";
import { isAuthorizedHostProject, projectNeedsConnection } from "@/lib/work/workspace-restore";
import { DEFAULT_LOCAL_WORKSPACE_URL } from "@/lib/work/workspace-fs";
import { requestAgentsamdPairing } from "@/lib/work/agentsamd-client";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";

type Props = {
  project: Project | null;
  force?: boolean;
  /** Render a standalone connection dialog instead of an inline gate. */
  presentation?: "inline" | "dialog";
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Explicit user gesture to open a Chromium web/PWA File System Access folder. */
  onOpenBrowserFolder?: () => Promise<void>;
  application?: StudioApplication;
  onProjectSelect?: (id: string) => void;
};

/** Connects the editor to a real, authorized filesystem. */
export function WorkspaceGate({
  project,
  force = false,
  presentation = "inline",
  open = false,
  onOpenChange,
  onOpenBrowserFolder,
  application = "agentsam",
  onProjectSelect,
}: Props) {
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
  if (presentation === "dialog" && !open) return null;

  const hosts = projects.filter((item) => isAuthorizedHostProject(item));
  const title = hostNeedsReconnect ? "Reconnect authorized host" : "Connect a local workspace";
  const description = hostNeedsReconnect
    ? "This workspace remembers a host root, but its runtime connection is missing or stale. Reconnect the host to access its files and terminal."
    : "Connect an AgentSam host to work with its actual files, language services, and terminal.";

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
      if (presentation === "dialog") onOpenChange?.(false);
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
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPairing(false);
    }
  }

  function selectHost(hostId: string) {
    if (onProjectSelect) onProjectSelect(hostId);
    else setActiveProject(hostId);
    if (presentation === "dialog") onOpenChange?.(false);
  }

  const body = (
    <>
      {hosts.length ? (
        <section className="work-workspace-gate__hosts" aria-label="Existing authorized workspaces">
          <p className="work-workspace-gate__label">Restore an existing workspace</p>
          {hosts.map((host) => (
            <Button
              key={host.id}
              type="button"
              variant="outline"
              size="sm"
              className="work-workspace-gate__host-option"
              data-selected={host.id === project?.id ? "true" : "false"}
              onClick={() => selectHost(host.id)}
            >
              <FolderGit2 className="size-3.5" />
              <span className="min-w-0 flex-1 truncate text-left">{host.name}</span>
              <span className="work-workspace-gate__host-path">{host.workspaceRoot}</span>
            </Button>
          ))}
        </section>
      ) : null}

      <label className="work-workspace-gate__field">
        Workspace name
        <Input value={name} onChange={(event) => setName(event.target.value)} placeholder="My workspace" maxLength={80} />
      </label>
      {error ? <p role="alert" className="work-workspace-gate__error">{error}</p> : null}
      <div className="work-workspace-gate__actions">
        <Button type="button" onClick={() => void connect()} disabled={busy || pairing}>
          <RefreshCw className={"size-3.5" + (busy ? " animate-spin" : "")} />
          {busy ? "Connecting…" : hostNeedsReconnect ? "Reconnect host" : "Connect host"}
        </Button>
        <Button type="button" variant="outline" onClick={() => void pairComputer()} disabled={busy || pairing}>
          <FolderGit2 className={"size-3.5" + (pairing ? " animate-pulse" : "")} />
          {pairing ? "Waiting for approval…" : "Pair this computer"}
        </Button>
        {onOpenBrowserFolder ? (
          <Button type="button" variant="ghost" onClick={() => void onOpenBrowserFolder()} disabled={busy || pairing}>
            Open browser folder
          </Button>
        ) : null}
      </div>
      <p className="work-workspace-gate__hint">
        Connects to the AgentSam host runtime. Browser folder access remains available separately.
      </p>
    </>
  );

  if (presentation === "dialog") {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="work-workspace-gate-dialog">
          <header className="work-workspace-gate__dialog-header">
            <div>
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>{description}</DialogDescription>
            </div>
            <DialogClose asChild>
              <button type="button" className="work-workspace-gate__dialog-close" aria-label="Close workspace connection">
                <X size={17} aria-hidden="true" />
              </button>
            </DialogClose>
          </header>
          <div className="work-workspace-gate__dialog-body">{body}</div>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <div className="work-workspace-gate" role="region" aria-label="Connect a real workspace">
      <div className="work-workspace-gate__card">
        <h2>{hostNeedsReconnect ? "Reconnect authorized host" : "Open a real project"}</h2>
        <p>{description}</p>
        {body}
      </div>
    </div>
  );
}
