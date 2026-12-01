import { useEffect, useState } from "react";
import { Check, ChevronDown, GitBranch, Plus } from "lucide-react";
import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import { agentsamdExec } from "@/lib/work/agentsamd-client";
import { trustedLoopbackRuntimeOrigin } from "@/lib/work/workspace-origin";
import { useWorkStore } from "@/lib/work/store";
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel } from "@/components/ui/dropdown-menu";

export function CodeBranchPicker({ project }: { project: Project }) {
  const [branches, setBranches] = useState<string[]>([]);
  const [current, setCurrent] = useState(project.git.branch || "");
  const [newBranch, setNewBranch] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const canQuery = project.kind === "filesystem"
    && Boolean(project.workspaceRoot && project.runtimeBaseUrl && trustedLoopbackRuntimeOrigin(project.runtimeBaseUrl));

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
    setBranches([]);
    try {
      const root = await git(["rev-parse", "--show-toplevel"]);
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
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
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
      setOpen(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return <DropdownMenu open={open} onOpenChange={next => { setOpen(next); if (next) void load(); }}>
    <DropdownMenuTrigger asChild>
      <button type="button" className="code-workspace__context-chip code-workspace__branch" aria-label="Git branch">
        <GitBranch aria-hidden="true" />
        <span>{current || (canQuery ? "Choose branch" : "No local repository")}</span>
        <ChevronDown aria-hidden="true" />
      </button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="start" side="bottom" className="code-workspace__branch-menu">
      <DropdownMenuLabel>Branches</DropdownMenuLabel>
      {busy && <p role="status" className="px-2 py-2 text-xs text-muted-foreground">Checking repository…</p>}
      {error && <p role="alert" className="px-2 py-2 text-xs text-destructive">{error}</p>}
      {branches.map(branch => <DropdownMenuItem key={branch} disabled={busy} onSelect={event => { event.preventDefault(); void choose(branch); }}>
        <span className="w-4 shrink-0">{branch === current ? <Check size={15} /> : null}</span>
        <GitBranch size={14} />
        <span className="min-w-0 break-all">{branch}</span>
      </DropdownMenuItem>)}
      {!busy && !branches.length && !error ? <p className="px-2 py-2 text-xs text-muted-foreground">No local branches found.</p> : null}
      {canQuery ? <div className="code-workspace__branch-create">
        <label htmlFor="code-new-branch">Create branch</label>
        <div>
          <input id="code-new-branch" value={newBranch} onChange={event => setNewBranch(event.target.value)}
            placeholder="feature/short-name" autoComplete="off" spellCheck={false}
            onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); void createBranch(); } }} />
          <button type="button" disabled={busy || !newBranch.trim()} aria-label="Create branch" onClick={() => void createBranch()}>
            <Plus size={15} />
          </button>
        </div>
      </div> : null}
    </DropdownMenuContent>
  </DropdownMenu>;
}
