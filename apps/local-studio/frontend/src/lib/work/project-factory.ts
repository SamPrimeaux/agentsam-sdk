import { uid } from "@/lib/utils";
import { emptyGit } from "@/lib/work/git";
import { DEFAULT_LOCAL_WORKSPACE_URL } from "@/lib/work/workspace-fs";
import type { DeployTarget, Project } from "@inneranimalmedia/agentsam-local-shared";

export function emptyDeploy(): DeployTarget {
  return {
    githubOwner: "",
    githubRepo: "",
    githubBranch: "main",
    cloudflareAccountId: "",
    cloudflareProject: "",
  };
}

export function slugify(name: string) {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "studio"
  );
}

/**
 * Empty project record — no synthetic files are injected.
 * Connect an authorized filesystem before opening files or running a terminal.
 */
export function newEmptyProject(name = "Untitled", projectId: string = uid()): Project {
  const now = Date.now();
  return {
    id: projectId,
    name,
    description: "Project · no filesystem attached",
    createdAt: now,
    updatedAt: now,
    kind: "scratch",
    workspaceRoot: null,
    runtimeBaseUrl: null,
    workspaceId: null,
    runtimeCapability: null,
    files: [],
    dirs: [],
    git: emptyGit(),
    deploy: emptyDeploy(),
    cwd: "/",
  };
}

/**
 * Filesystem workspace — no seed file injection. Contents live on the host
 * behind the local PTY/FS runtime (agentsam start-local).
 */
export function newFilesystemProject(opts: {
  name?: string;
  root: string;
  runtimeBaseUrl?: string;
  workspaceId?: string | null;
  runtimeCapability?: string | null;
}): Project {
  const now = Date.now();
  const root = opts.root.trim();
  const base = (opts.runtimeBaseUrl || DEFAULT_LOCAL_WORKSPACE_URL).replace(/\/$/, "");
  return {
    id: uid(),
    name: opts.name?.trim() || root.split(/[/\\]/).filter(Boolean).pop() || "Filesystem",
    description: `Filesystem · ${root}`,
    createdAt: now,
    updatedAt: now,
    kind: "filesystem",
    workspaceRoot: root,
    runtimeBaseUrl: base,
    workspaceId: opts.workspaceId ?? null,
    runtimeCapability: opts.runtimeCapability ?? null,
    files: [],
    dirs: [],
    git: emptyGit(),
    deploy: emptyDeploy(),
    cwd: "/",
  };
}
