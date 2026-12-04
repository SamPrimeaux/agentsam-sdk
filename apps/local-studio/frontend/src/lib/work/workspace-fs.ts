/**
 * Workspace filesystem adapters for Local Studio.
 *
 * Runtime → authorized local PTY/FS HTTP (/v1/fs); browser state is never filesystem authority
 */

import { trustedLoopbackRuntimeOrigin } from "./workspace-origin.ts";
import type { WorkspaceGitDiff, WorkspaceGitStatus } from "@inneranimalmedia/agentsam-ide/workspace";

export const LOCAL_WORKSPACE_RUNTIME_SERVICE = "agentsam.local.runtime";
export const DEFAULT_LOCAL_WORKSPACE_PORT = 18766;
export const DEFAULT_LOCAL_WORKSPACE_URL = `http://127.0.0.1:${DEFAULT_LOCAL_WORKSPACE_PORT}`;
export const LEGACY_LOCAL_WORKSPACE_URL = "http://127.0.0.1:3099";

export function isLocalWorkspaceRuntimeHealth(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const health = value as { service?: unknown; service_legacy?: unknown; ok?: unknown; filesystem?: unknown; capability_required?: unknown };
  return health.ok === true
    && (health.service === LOCAL_WORKSPACE_RUNTIME_SERVICE || health.service_legacy === "agentsam-local-pty")
    && health.filesystem === true
    && health.capability_required === true;
}

export type WorkspaceKind = "filesystem";

export type WorkspaceFileEntry = {
  path: string;
  kind: "file" | "directory" | "symlink";
  size?: number;
  mtime?: number;
  content_hash?: string | null;
};

export type WorkspaceFileDocument = {
  path: string;
  content: string;
  version: string;
  mtime: number;
  content_hash: string;
  language?: string;
};

export type WorkspaceAdapterResult<T> =
  | ({ ok: true } & T)
  | { ok: false; error: string; code?: string; expected?: string | null; actual?: string | null };

export interface WorkspaceAdapter {
  kind: WorkspaceKind;
  list(path?: string): Promise<WorkspaceAdapterResult<{ entries: WorkspaceFileEntry[] }>>;
  read(path: string): Promise<WorkspaceAdapterResult<WorkspaceFileDocument>>;
  write(
    path: string,
    content: string,
    expectedVersion?: string | null,
    overwrite?: boolean,
  ): Promise<WorkspaceAdapterResult<{ version: string; mtime: number }>>;
  create(path: string, content?: string): Promise<WorkspaceAdapterResult<{ version: string }>>;
  rename(from: string, to: string): Promise<WorkspaceAdapterResult<{ from: string; to: string }>>;
  remove(path: string, expectedVersion?: string | null): Promise<WorkspaceAdapterResult<{ path: string }>>;
  mkdir(path: string): Promise<WorkspaceAdapterResult<{ path: string }>>;
  gitStatus?(): Promise<WorkspaceAdapterResult<WorkspaceGitStatus>>;
  gitDiff?(path: string): Promise<WorkspaceAdapterResult<WorkspaceGitDiff>>;
}

export class RuntimeFilesystemAdapter implements WorkspaceAdapter {
  kind: WorkspaceKind = "filesystem";
  private baseUrl: string;
  private capability?: string | null;
  constructor(baseUrl: string, capability?: string | null) {
    this.baseUrl = baseUrl;
    this.capability = capability;
  }

  private headers(json = false): HeadersInit {
    const h: Record<string, string> = {};
    if (json) h["Content-Type"] = "application/json";
    if (this.capability) {
      h["Authorization"] = `Bearer ${this.capability}`;
      h["x-agentsam-workspace-capability"] = this.capability;
    }
    return h;
  }

  private url(action: string, filePath?: string) {
    const u = new URL(this.baseUrl.replace(/\/$/, "") + "/v1/fs/" + action);
    if (filePath != null) u.searchParams.set("path", filePath);
    return u.toString();
  }

  private async getJson(action: string, filePath?: string) {
    const res = await fetch(this.url(action, filePath), { headers: this.headers() });
    return (await res.json()) as Record<string, unknown>;
  }

  private async postJson(action: string, body: Record<string, unknown>) {
    const res = await fetch(this.url(action), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(body),
    });
    return (await res.json()) as Record<string, unknown>;
  }

  private gitUrl(action: string, filePath?: string) {
    const u = new URL(this.baseUrl.replace(/\/$/, "") + "/v1/git/" + action);
    if (filePath != null) u.searchParams.set("path", filePath);
    return u.toString();
  }

  async list(dir = ".", recursive = false) {
    const u = new URL(this.url("list", dir));
    if (recursive) u.searchParams.set("recursive", "1");
    const res = await fetch(u.toString(), { headers: this.headers() });
    const data = (await res.json()) as Record<string, unknown>;
    if (!data.ok) return { ok: false as const, error: String(data.error || "list_failed"), code: String(data.code || "") };
    return { ok: true as const, entries: (data.entries as WorkspaceFileEntry[]) || [] };
  }

  async preview(filePath: string) {
    const res = await fetch(this.url("preview", filePath), { headers: this.headers() });
    if (!res.ok) {
      const data = await res.json().catch(() => ({})) as Record<string, unknown>;
      return { ok: false as const, error: String(data.error || `preview_http_${res.status}`), code: String(data.code || "") };
    }
    return { ok: true as const, blob: await res.blob(), contentType: res.headers.get("content-type") || "application/octet-stream",
      version: res.headers.get("x-file-version") || "" };
  }

  async read(filePath: string) {
    const data = await this.getJson("read", filePath);
    if (!data.ok) {
      return {
        ok: false as const,
        error: String(data.error || "read_failed"),
        code: String(data.code || ""),
      };
    }
    return {
      ok: true as const,
      path: String(data.path),
      content: String(data.content ?? ""),
      version: String(data.version),
      mtime: Number(data.mtime) || 0,
      content_hash: String(data.content_hash || data.version),
    };
  }

  async write(filePath: string, content: string, expectedVersion?: string | null, overwrite = false) {
    const data = await this.postJson("write", {
      path: filePath,
      content,
      expectedVersion: expectedVersion ?? undefined,
      overwrite,
    });
    if (!data.ok) {
      return {
        ok: false as const,
        error: String(data.error || "write_failed"),
        code: String(data.code || ""),
        expected: (data.expected as string) ?? null,
        actual: (data.actual as string) ?? null,
      };
    }
    return {
      ok: true as const,
      version: String(data.version),
      mtime: Number(data.mtime) || Date.now(),
    };
  }

  async create(filePath: string, content = "") {
    const data = await this.postJson("create", { path: filePath, content });
    if (!data.ok) {
      return { ok: false as const, error: String(data.error || "create_failed"), code: String(data.code || "") };
    }
    return { ok: true as const, version: String(data.version || "") };
  }

  async rename(from: string, to: string) {
    const data = await this.postJson("rename", { from, to });
    if (!data.ok) {
      return { ok: false as const, error: String(data.error || "rename_failed"), code: String(data.code || "") };
    }
    return { ok: true as const, from: String(data.from), to: String(data.to) };
  }

  async remove(filePath: string, expectedVersion?: string | null) {
    const data = await this.postJson("remove", { path: filePath, expectedVersion: expectedVersion ?? undefined });
    if (!data.ok) {
      return { ok: false as const, error: String(data.error || "remove_failed"), code: String(data.code || "") };
    }
    return { ok: true as const, path: String(data.path || filePath) };
  }

  async mkdir(dirPath: string) {
    const data = await this.postJson("mkdir", { path: dirPath });
    if (!data.ok) {
      return { ok: false as const, error: String(data.error || "mkdir_failed"), code: String(data.code || "") };
    }
    return { ok: true as const, path: String(data.path || dirPath) };
  }

  async gitStatus(): Promise<WorkspaceAdapterResult<WorkspaceGitStatus>> {
    const res = await fetch(this.gitUrl("status"), { headers: this.headers() });
    const data = await res.json() as Record<string, unknown>;
    if (!res.ok || !data.ok) {
      return { ok: false, error: String(data.error || `git_status_http_${res.status}`), code: String(data.code || "git_status_failed") };
    }
    return {
      ok: true,
      scope: data.scope === 'branch_compare' ? 'branch_compare' : 'working_tree',
      branch: (data.branch as string | null) ?? null,
      base: (data.base as string | null) ?? null,
      upstream: (data.upstream as string | null) ?? null,
      ahead: Number(data.ahead) || 0,
      behind: Number(data.behind) || 0,
      stagedCount: Number(data.stagedCount) || 0,
      unstagedCount: Number(data.unstagedCount) || 0,
      untrackedCount: Number(data.untrackedCount) || 0,
      additions: Number(data.additions) || 0,
      deletions: Number(data.deletions) || 0,
      files: Array.isArray(data.files) ? data.files as WorkspaceGitStatus["files"] : [],
    };
  }

  async gitDiff(filePath: string): Promise<WorkspaceAdapterResult<WorkspaceGitDiff>> {
    const res = await fetch(this.gitUrl("diff", filePath), { headers: this.headers() });
    const data = await res.json() as Record<string, unknown>;
    if (!res.ok || !data.ok) {
      return { ok: false, error: String(data.error || `git_diff_http_${res.status}`), code: String(data.code || "git_diff_failed") };
    }
    return {
      ok: true,
      path: String(data.path || filePath),
      status: data.status as WorkspaceGitDiff["status"],
      previousPath: (data.previousPath as string | null) ?? null,
      staged: Boolean(data.staged),
      unstaged: Boolean(data.unstaged),
      additions: typeof data.additions === "number" ? data.additions : null,
      deletions: typeof data.deletions === "number" ? data.deletions : null,
      binary: Boolean(data.binary),
      truncated: Boolean(data.truncated),
      patch: typeof data.patch === "string" ? data.patch : null,
      originalText: typeof data.originalText === "string" ? data.originalText : null,
      modifiedText: typeof data.modifiedText === "string" ? data.modifiedText : null,
    };
  }
}

export async function probeLocalRuntime(baseUrl = DEFAULT_LOCAL_WORKSPACE_URL) {
  try {
    const root = trustedLoopbackRuntimeOrigin(baseUrl);
    if (!root) return { ok: false as const, error: "runtime_must_be_loopback_http" };
    const res = await fetch(`${root}/health`, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return { ok: false as const, error: `http_${res.status}` };
    const data = (await res.json()) as {
      ok?: boolean;
      filesystem?: boolean;
      cwd?: string;
      root?: string;
      workspace_id?: string;
      capability_required?: boolean;
      service?: string;
      service_legacy?: string;
      pty?: boolean;
      lsp?: boolean;
    };
    if (data.service !== LOCAL_WORKSPACE_RUNTIME_SERVICE && data.service_legacy !== "agentsam-local-pty") {
      return { ok: false as const, error: `wrong_runtime_service:${data.service || "unknown"}` };
    }
    if (!data.ok) return { ok: false as const, error: "unhealthy" };
    if (!data.filesystem) return { ok: false as const, error: "filesystem_unavailable" };
    if (data.capability_required !== true) return { ok: false as const, error: "workspace_capability_unavailable" };

    let capability: string | null = null;
    let workspace_id: string | null = data.workspace_id || null;
    if (data.capability_required) {
      const boot = await fetch(`${root}/v1/workspace/bootstrap`, { signal: AbortSignal.timeout(2000) });
      const claim = (await boot.json()) as {
        ok?: boolean;
        capability?: string;
        workspace_id?: string;
        root?: string;
        error?: string;
        code?: string;
      };
      if (!boot.ok || !claim.ok || !claim.capability) {
        return {
          ok: false as const,
          error: claim.code || claim.error || "bootstrap_failed",
        };
      }
      capability = claim.capability;
      workspace_id = claim.workspace_id || workspace_id;
    }

    return {
      ok: true as const,
      cwd: data.root || data.cwd || null,
      baseUrl: root,
      workspace_id,
      capability,
      service: data.service || LOCAL_WORKSPACE_RUNTIME_SERVICE,
      pty: data.pty === true,
      lsp: data.lsp === true,
    };
  } catch (err) {
    return {
      ok: false as const,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}


export async function discoverLocalRuntime(preferredBaseUrl?: string | null, expectedRoot?: string | null) {
  const candidates = [...new Set([preferredBaseUrl, DEFAULT_LOCAL_WORKSPACE_URL, LEGACY_LOCAL_WORKSPACE_URL]
    .filter((value): value is string => Boolean(value)))];
  let lastError = "local_workspace_unavailable";
  const normalizeRoot = (value?: string | null) => (value || "").replace(/\\/g, "/").replace(/\/$/, "");
  for (const candidate of candidates) {
    const result = await probeLocalRuntime(candidate);
    if (!result.ok) { lastError = result.error; continue; }
    if (expectedRoot && normalizeRoot(result.cwd) !== normalizeRoot(expectedRoot)) {
      lastError = "workspace_root_mismatch";
      continue;
    }
    return result;
  }
  return { ok: false as const, error: lastError };
}
