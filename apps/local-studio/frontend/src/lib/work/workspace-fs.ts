/**
 * Local Studio adapter for the native agentsamd machine filesystem.
 *
 * agentsamd owns ordinary OS filesystem access. This adapter optionally scopes
 * one IDE view to a user-selected root; that scope is a consumer convenience,
 * never a daemon or PTY restriction. Authentication reuses the same machine
 * pairing token as terminal, Code and other native runtime consumers.
 */
import { AGENTSAMD_BASE, agentsamdFetch, ensureAgentsamdToken } from "./agentsamd-client";
import { trustedLoopbackRuntimeOrigin } from "./workspace-origin";
import type { WorkspaceGitDiff, WorkspaceGitStatus } from "@inneranimalmedia/agentsam-ide/workspace";

export const LOCAL_WORKSPACE_RUNTIME_SERVICE = "agentsamd";
export const DEFAULT_LOCAL_WORKSPACE_PORT = 18765;
export const DEFAULT_LOCAL_WORKSPACE_URL = AGENTSAMD_BASE;

export function isLocalWorkspaceRuntimeHealth(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const health = value as { ok?: unknown; implementation?: unknown; service?: unknown };
  return health.ok === true && (health.implementation === "agentsamd" || health.service === "agentsamd");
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
  list(path?: string, recursive?: boolean): Promise<WorkspaceAdapterResult<{ entries: WorkspaceFileEntry[] }>>;
  read(path: string): Promise<WorkspaceAdapterResult<WorkspaceFileDocument>>;
  write(path: string, content: string, expectedVersion?: string | null, overwrite?: boolean): Promise<WorkspaceAdapterResult<{ version: string; mtime: number }>>;
  create(path: string, content?: string): Promise<WorkspaceAdapterResult<{ version: string }>>;
  rename(from: string, to: string): Promise<WorkspaceAdapterResult<{ from: string; to: string }>>;
  remove(path: string, expectedVersion?: string | null): Promise<WorkspaceAdapterResult<{ path: string }>>;
  mkdir(path: string): Promise<WorkspaceAdapterResult<{ path: string }>>;
  gitStatus?(): Promise<WorkspaceAdapterResult<WorkspaceGitStatus>>;
  gitDiff?(path: string): Promise<WorkspaceAdapterResult<WorkspaceGitDiff>>;
}

type RuntimeJSON = Record<string, any>;

function errorResult<T>(data: RuntimeJSON, fallback: string, status?: number): WorkspaceAdapterResult<T> {
  const detail = data?.error && typeof data.error === "object" ? data.error as RuntimeJSON : {};
  return {
    ok: false,
    error: String(detail.message || data?.message || (typeof data?.error === "string" ? data.error : "") || fallback),
    code: String(detail.code || data?.code || `http_${status || 500}`),
  };
}

function safeRelativePath(value: string): string | null {
  const path = String(value || ".").replace(/\\/g, "/").trim();
  if (!path || path === ".") return ".";
  if (path.startsWith("/") || path.includes("\0") || path.split("/").some(part => part === "..")) return null;
  return path.replace(/^\.\//, "").replace(/\/+$/, "") || ".";
}

function relativeToRoot(root: string, absolute: string): string | null {
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = normalize(root);
  const full = normalize(absolute);
  if (full === base) return ".";
  const prefix = base.endsWith("/") ? base : base + "/";
  if (!full.startsWith(prefix)) return null;
  const relative = full.slice(prefix.length);
  if (!relative || relative.split("/").some(part => part === "..")) return null;
  return relative;
}

function parseMtime(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Date.parse(value) || 0;
  return 0;
}

export class RuntimeFilesystemAdapter implements WorkspaceAdapter {
  kind: WorkspaceKind = "filesystem";
  private baseUrl: string;
  private token: string | null;
  private root: string;

  constructor(baseUrl: string, token?: string | null, root = "") {
    this.baseUrl = baseUrl;
    this.token = token || null;
    this.root = root;
  }

  private scopedPath(value = "."): string {
    const path = safeRelativePath(value);
    if (!path) throw new Error("filesystem_path_outside_selected_root");
    return path;
  }

  private url(action: string, filePath = ".", extra: Record<string, string> = {}) {
    const u = new URL(this.baseUrl.replace(/\/+$/, "") + "/v1/fs/" + action);
    u.searchParams.set("path", this.scopedPath(filePath));
    if (this.root) u.searchParams.set("base", this.root);
    for (const [key, value] of Object.entries(extra)) u.searchParams.set(key, value);
    return u.toString();
  }

  private async requestJson(action: string, method: string, body?: Record<string, unknown>, filePath = ".", extra: Record<string, string> = {}) {
    const response = await agentsamdFetch(this.url(action, filePath, extra).replace(this.baseUrl.replace(/\/+$/, ""), ""), {
      method,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    }, { baseUrl: this.baseUrl, token: this.token });
    const data = await response.json().catch(() => ({})) as RuntimeJSON;
    return { response, data };
  }

  async list(dir = ".", recursive = false): Promise<WorkspaceAdapterResult<{ entries: WorkspaceFileEntry[] }>> {
    try {
      const depth = recursive ? "10" : "1";
      const { response, data } = await this.requestJson("list", "GET", undefined, dir, {
        depth, limit: recursive ? "5000" : "500",
        ...(recursive ? { hash: "1" } : {}),
      });
      if (!response.ok || data.ok !== true) return errorResult(data, "list_failed", response.status);
      if (recursive && data.truncated === true) return { ok: false as const, error: "Filesystem listing reached its result limit. Narrow the folder before searching or snapshotting.", code: "filesystem_listing_truncated" };
      const entries = Array.isArray(data.entries) ? data.entries : [];
      const mapped: WorkspaceFileEntry[] = [];
      for (const item of entries) {
        const path = relativeToRoot(this.root || String(data.root || ""), String(item.path || ""));
        if (path === null || path === ".") continue;
        mapped.push({
          path,
          kind: item.kind === "directory" ? "directory" : item.kind === "symlink" ? "symlink" : "file",
          size: Number(item.bytes) || 0,
          mtime: parseMtime(item.modified_at),
          content_hash: typeof item.content_hash === "string" ? item.content_hash : null,
        });
      }
      return { ok: true, entries: mapped };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async preview(filePath: string) {
    try {
      const previewUrl = new URL(this.url("preview", filePath));
      const response = await agentsamdFetch(previewUrl.pathname + previewUrl.search, {}, { baseUrl: this.baseUrl, token: this.token });
      if (!response.ok) {
        const data = await response.json().catch(() => ({})) as RuntimeJSON;
        return errorResult<{ blob: Blob; contentType: string; version: string }>(data, `preview_http_${response.status}`, response.status);
      }
      return {
        ok: true as const,
        blob: await response.blob(),
        contentType: response.headers.get("content-type") || "application/octet-stream",
        version: response.headers.get("x-file-version") || "",
      };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async read(filePath: string): Promise<WorkspaceAdapterResult<WorkspaceFileDocument>> {
    try {
      const { response, data } = await this.requestJson("read", "GET", undefined, filePath);
      if (!response.ok || data.ok !== true) return errorResult(data, "read_failed", response.status);
      const version = String(data.sha256 || data.version || "");
      return {
        ok: true,
        path: this.scopedPath(filePath),
        content: String(data.content ?? ""),
        version,
        mtime: Number(data.mtime) || 0,
        content_hash: version,
      };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async write(filePath: string, content: string, expectedVersion?: string | null, overwrite = false) {
    try {
      const response = await agentsamdFetch("/v1/fs/write", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: this.scopedPath(filePath), base: this.root || undefined, content,
          expected_sha256: expectedVersion || undefined, overwrite,
        }),
      }, { baseUrl: this.baseUrl, token: this.token });
      const data = await response.json().catch(() => ({})) as RuntimeJSON;
      if (!response.ok || data.ok !== true) return errorResult<{ version: string; mtime: number }>(data, "write_failed", response.status);
      return { ok: true as const, version: String(data.sha256 || ""), mtime: Date.now() };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async create(filePath: string, content = "") {
    try {
      const { response, data } = await this.requestJson("create", "POST", {
        path: this.scopedPath(filePath), base: this.root || undefined, content,
      });
      if (!response.ok || data.ok !== true) return errorResult<{ version: string }>(data, "create_failed", response.status);
      return { ok: true as const, version: String(data.sha256 || "") };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async rename(from: string, to: string) {
    try {
      const { response, data } = await this.requestJson("rename", "POST", {
        path: this.scopedPath(from), new_path: this.scopedPath(to), base: this.root || undefined,
      });
      if (!response.ok || data.ok !== true) return errorResult<{ from: string; to: string }>(data, "rename_failed", response.status);
      return { ok: true as const, from: this.scopedPath(from), to: this.scopedPath(to) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async remove(filePath: string, expectedVersion?: string | null) {
    try {
      const response = await agentsamdFetch("/v1/fs/remove", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          path: this.scopedPath(filePath), base: this.root || undefined,
          expected_sha256: expectedVersion || undefined,
        }),
      }, { baseUrl: this.baseUrl, token: this.token });
      const data = await response.json().catch(() => ({})) as RuntimeJSON;
      if (!response.ok || data.ok !== true) return errorResult<{ path: string }>(data, "remove_failed", response.status);
      return { ok: true as const, path: this.scopedPath(filePath) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async mkdir(dirPath: string) {
    try {
      const { response, data } = await this.requestJson("mkdir", "POST", {
        path: this.scopedPath(dirPath), base: this.root || undefined, recursive: false,
      });
      if (!response.ok || data.ok !== true) return errorResult<{ path: string }>(data, "mkdir_failed", response.status);
      return { ok: true as const, path: this.scopedPath(dirPath) };
    } catch (error) {
      return { ok: false as const, error: error instanceof Error ? error.message : String(error), code: "agentsamd_filesystem_unavailable" };
    }
  }

  async gitStatus(): Promise<WorkspaceAdapterResult<WorkspaceGitStatus>> {
    try {
      const response = await agentsamdFetch("/v1/git/status" + (this.root ? "?cwd=" + encodeURIComponent(this.root) : ""), {}, {
        baseUrl: this.baseUrl, token: this.token,
      });
      const data = await response.json().catch(() => ({})) as RuntimeJSON;
      if (!response.ok || data.ok !== true) return errorResult<WorkspaceGitStatus>(data, "git_status_failed", response.status);
      return { ok: true, ...data.status as WorkspaceGitStatus };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: "git_status_failed" };
    }
  }

  async gitDiff(filePath: string): Promise<WorkspaceAdapterResult<WorkspaceGitDiff>> {
    try {
      const query = new URLSearchParams({ path: this.scopedPath(filePath), ...(this.root ? { cwd: this.root } : {}) });
      const response = await agentsamdFetch("/v1/git/diff?" + query.toString(), {}, { baseUrl: this.baseUrl, token: this.token });
      const data = await response.json().catch(() => ({})) as RuntimeJSON;
      if (!response.ok || data.ok !== true) return errorResult<WorkspaceGitDiff>(data, "git_diff_failed", response.status);
      return { ok: true, ...data.diff as WorkspaceGitDiff };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error), code: "git_diff_failed" };
    }
  }
}

export async function probeLocalRuntime(baseUrl = DEFAULT_LOCAL_WORKSPACE_URL, expectedRoot?: string | null) {
  try {
    const root = trustedLoopbackRuntimeOrigin(baseUrl);
    if (!root) return { ok: false as const, error: "runtime_must_be_loopback_http" };
    const healthResponse = await fetch(`${root}/health`, { signal: AbortSignal.timeout(1500) });
    if (!healthResponse.ok) return { ok: false as const, error: `http_${healthResponse.status}` };
    const health = await healthResponse.json() as Record<string, unknown>;
    if (!isLocalWorkspaceRuntimeHealth(health)) return { ok: false as const, error: "wrong_runtime_service" };

    const token = await ensureAgentsamdToken();
    if (!token) return { ok: false as const, error: "agentsamd_pairing_required" };
    const capsResponse = await agentsamdFetch("/v1/capabilities", {}, { baseUrl: root, token });
    const capsBody = await capsResponse.json().catch(() => ({})) as RuntimeJSON;
    if (!capsResponse.ok) return errorResult<{ capabilities: RuntimeJSON }>(capsBody, "runtime_capabilities_unavailable", capsResponse.status) as any;
    const capabilities = (capsBody.capabilities || {}) as RuntimeJSON;
    if (capabilities.filesystem !== true) return { ok: false as const, error: "filesystem_unavailable" };

    const params = new URLSearchParams({ path: expectedRoot || "", depth: "0", limit: "1" });
    const rootResponse = await agentsamdFetch("/v1/fs/list?" + params.toString(), {}, { baseUrl: root, token });
    const rootBody = await rootResponse.json().catch(() => ({})) as RuntimeJSON;
    if (!rootResponse.ok || rootBody.ok !== true) {
      const detail = rootBody.error && typeof rootBody.error === "object" ? rootBody.error as RuntimeJSON : {};
      return { ok: false as const, error: String(detail.code || detail.message || "filesystem_root_unavailable") };
    }
    return {
      ok: true as const,
      cwd: String(rootBody.root || ""),
      baseUrl: root,
      workspace_id: null,
      capability: token,
      service: "agentsamd",
      pty: capabilities.pty === true,
      lsp: false,
    };
  } catch (error) {
    return { ok: false as const, error: error instanceof Error ? error.message : String(error) };
  }
}

export async function discoverLocalRuntime(preferredBaseUrl?: string | null, expectedRoot?: string | null) {
  const candidates = [...new Set([preferredBaseUrl, DEFAULT_LOCAL_WORKSPACE_URL]
    .filter((value): value is string => Boolean(value)))];
  let lastError = "agentsamd_unavailable";
  for (const candidate of candidates) {
    const result = await probeLocalRuntime(candidate, expectedRoot);
    if (result.ok) return result;
    lastError = result.error;
  }
  return { ok: false as const, error: lastError };
}
