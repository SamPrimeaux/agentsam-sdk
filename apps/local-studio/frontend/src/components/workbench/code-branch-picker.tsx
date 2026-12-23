import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, GitBranch, Plug, Plus, Search, X } from "lucide-react";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import { AgentsamdError, agentsamdExec, requestAgentsamdPairing } from "@/lib/work/agentsamd-client";
import { trustedLoopbackRuntimeOrigin } from "@/lib/work/workspace-origin";
import { useWorkStore } from "@/lib/work/store";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";

export function CodeBranchPicker({ project }: { project: Project }) {
  const [branches, setBranches] = useState<string[]>([]);
  const [current, setCurrent] = useState(project.git.branch || "");
  const [newBranch, setNewBranch] = useState("");
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [needsPairing, setNeedsPairing] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const canQuery = project.kind === "filesystem"
    && Boolean(project.workspaceRoot && project.runtimeBaseUrl && trustedLoopbackRuntimeOrigin(project.runtimeBaseUrl));
  const visibleBranches = branches.filter(branch => branch.toLowerCase().includes(search.trim().toLowerCase()));

  useEffect(() => setCurrent(project.git.branch || ""), [project.id, project.git.branch]);

  async function git(args: string[]) {
    if (!canQuery) throw Error("Connect an authorized local workspace first.");
    const result = await agentsamdExec("git", args, { cwd: project.workspaceRoot!, timeoutMs: 10000 });
    if (!result.ok || result.exit_code !== 0) throw Error(result.stderr.trim() || "Git command failed");
    return result.stdout.trim();
  }

  async function load() {
    if (!canQuery) {
      setBranches([]);
      setError("Connect an authorized local workspace to manage its Git branches.");
      return;
    }
    setBusy(true);
    setError("");
    setNeedsPairing(false);
    setBranches([]);
    try {
      const root = await git(["rev-parse", "--show-toplevel"]).catch((cause) => {
        if (cause instanceof AgentsamdError && cause.code === "agentsamd_pairing_required") throw cause;
        throw Error("This workspace folder is not inside a Git repository, so it has no branches. Pick a repository workspace (for example agentsam-sdk) to switch branches.");
      });
      const repositoryRoot = root.replace(/\/$/, "");
      const workspaceRoot = project.workspaceRoot!.replace(/\/$/, "");
      if (workspaceRoot !== repositoryRoot && !workspaceRoot.startsWith(repositoryRoot + "/")) {
        throw Error("The selected workspace is outside the detected repository root.");
      }
      const [active, refs] = await Promise.all([
        git(["branch", "--show-current"]),
        git(["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)", "refs/heads/"]),
      ]);
      setCurrent(active);
      setBranches([...new Set([active, ...refs.split("\n")].filter(Boolean))]);
    } catch (cause) {
      if (cause instanceof AgentsamdError && cause.code === "agentsamd_pairing_required") {
        setNeedsPairing(true);
        setError("This browser is not paired with this computer yet, so AgentSam cannot read Git branches in the selected workspace. Pairing is per browser — selecting a saved workspace does not pair it.");
      } else {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    } finally {
      setBusy(false);
    }
  }

  async function pairAndReload() {
    if (pairing) return;
    setPairing(true);
    try {
      const result = await requestAgentsamdPairing();
      if (!result.ok) {
        setError(result.message);
        return;
      }
      setNeedsPairing(false);
      await load();
    } finally {
      setPairing(false);
    }
  }

  async function choose(branch: string) {
    setError("");
    setBusy(true);
    try {
      if (!branches.includes(branch)) throw Error("Unknown branch.");
      if (useWorkStore.getState().streamingIds.length) throw Error("Finish active agent work before switching branches.");
      const dirty = await git(["status", "--porcelain"]);
      if (dirty) throw Error("Commit or stash your changes before switching branches.");
      await git(["switch", "--", branch]);
      const actual = await git(["branch", "--show-current"]);
      if (actual !== branch) throw Error("Branch switch could not be verified.");
      useWorkStore.getState().patchProject(project.id, currentProject => ({
        ...currentProject,
        git: { ...currentProject.git, branch: actual },
      }));
      setCurrent(actual);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  async function createBranch() {
    const name = newBranch.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/.test(name)
      || name.includes("..") || name.includes("//") || name.includes("@{")
      || name.endsWith("/") || name.endsWith(".") || name.endsWith(".lock")) {
      setError("Enter a valid branch name, such as feature/short-name.");
      return;
    }
    setError("");
    setBusy(true);
    try {
      if (useWorkStore.getState().streamingIds.length) throw Error("Finish active agent work before creating a branch.");
      await git(["check-ref-format", "--branch", name]);
      await git(["switch", "-c", name]);
      const actual = await git(["branch", "--show-current"]);
      if (actual !== name) throw Error("The new branch could not be verified.");
      useWorkStore.getState().patchProject(project.id, currentProject => ({
        ...currentProject,
        git: { ...currentProject.git, branch: actual },
      }));
      setCurrent(actual);
      setBranches(items => [actual, ...items.filter(item => item !== actual)]);
      setNewBranch("");
      setCreateOpen(false);
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <Popover
        open={open}
        onOpenChange={next => {
          setOpen(next);
          if (next) {
            setSearch("");
            void load();
          }
        }}
      >
        <PopoverTrigger asChild>
          <button type="button" className="code-workspace__context-chip code-workspace__branch" aria-label="Git branch">
            <GitBranch aria-hidden="true" />
            <span>{current || (canQuery ? "Choose branch" : "No local repository")}</span>
            <ChevronDown aria-hidden="true" />
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="start"
          side="bottom"
          className="code-workspace__branch-menu"
          onOpenAutoFocus={event => {
            event.preventDefault();
            searchRef.current?.focus();
          }}
        >
          <label className="agentsam-picker-search code-workspace__branch-search">
            <Search size={15} aria-hidden="true" />
            <input
              ref={searchRef}
              aria-label="Search branches"
              value={search}
              onChange={event => setSearch(event.target.value)}
              placeholder="Search branches"
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <div className="code-workspace__branch-list" aria-busy={busy} role="group" aria-label="Branches">
            {busy ? <p role="status" className="code-workspace__branch-empty">Checking repository…</p> : null}
            {error ? <p role="alert" className="code-workspace__branch-empty text-destructive">{error}</p> : null}
            {needsPairing ? (
              <button type="button" className="code-workspace__connect-workspace" onClick={() => void pairAndReload()} disabled={pairing}>
                <Plug size={15} aria-hidden="true" />
                {pairing ? "Waiting for approval on this computer…" : "Pair this browser with this computer"}
              </button>
            ) : null}
            {!busy && !error && visibleBranches.map(branch => (
              <button
                type="button"
                key={branch}
                disabled={busy}
                className="agentsam-menu-item code-workspace__branch-row"
                aria-pressed={branch === current}
                onClick={() => void choose(branch)}
              >
                <span className="agentsam-menu-indicator">{branch === current ? <Check size={14} /> : null}</span>
                <GitBranch size={14} aria-hidden="true" />
                <span>{branch}</span>
              </button>
            ))}
            {!busy && !error && !visibleBranches.length ? (
              <p className="code-workspace__branch-empty">{branches.length ? "No matching branches." : "No local branches found."}</p>
            ) : null}
          </div>
          {canQuery && !error ? (
            <>
              <div className="code-workspace__menu-separator" />
              <button type="button" className="agentsam-menu-item" onClick={() => { setOpen(false); setError(""); setCreateOpen(true); }}>
                <Plus size={15} aria-hidden="true" />
                Create and checkout new branch…
              </button>
            </>
          ) : null}
        </PopoverContent>
      </Popover>

      <Dialog open={createOpen} onOpenChange={setCreateOpen}>
        <DialogContent className="code-branch-create-dialog">
          <header className="flex items-start justify-between gap-4">
            <div>
              <DialogTitle>Create and checkout new branch</DialogTitle>
              <DialogDescription>Create a branch in this repository and switch the workspace to it.</DialogDescription>
            </div>
            <DialogClose asChild>
              <button type="button" className="work-workspace-gate__dialog-close" aria-label="Close branch dialog">
                <X size={17} aria-hidden="true" />
              </button>
            </DialogClose>
          </header>
          <form
            className="code-branch-create-form"
            onSubmit={event => {
              event.preventDefault();
              void createBranch();
            }}
          >
            <label className="work-workspace-gate__field">
              Branch name
              <Input
                autoFocus
                value={newBranch}
                onChange={event => setNewBranch(event.target.value)}
                placeholder="feature/short-name"
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            {error ? <p role="alert" className="work-workspace-gate__error">{error}</p> : null}
            <div className="code-branch-create-form__footer">
              <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)} disabled={busy}>Cancel</Button>
              <Button type="submit" disabled={busy || !newBranch.trim()}>
                {busy ? "Creating…" : "Create branch"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
