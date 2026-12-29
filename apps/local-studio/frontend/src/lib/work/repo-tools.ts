import type { UiToolCall } from "./ui-tools";
import { discoverIDESources, listIDEGithubRepos } from "./remote-ide-workspace";

/** A GitHub repository selected as the Code workspace. */
export type CloudRepo = { account: string; fullName: string; defaultBranch: string };
type Result = { ok: boolean; [key: string]: unknown };

const PAGE_CHARS = 5500;

/** One work branch per conversation; the base branch is never written. */
export function workBranch(chatId: string): string {
  return "agentsam/" + (chatId.replace(/[^A-Za-z0-9]+/g, "").slice(-12) || "session");
}

async function api(path: string, init?: RequestInit): Promise<Result> {
  const res = await fetch("/api/work/ide/github/" + path, { credentials: "same-origin", ...init });
  const body = (await res.json().catch(() => null)) as Result | null;
  return body ?? { ok: false, error: "github_request_failed_" + res.status };
}

export function createRepoToolRuntime(repo: CloudRepo, chatId: string, signal?: AbortSignal) {
  const branch = workBranch(chatId);
  const base = repo.defaultBranch;
  let branchReady = false;
  const query = (ref: string, extra: Record<string, string> = {}) =>
    "?" + new URLSearchParams({ account: repo.account, repo: repo.fullName, branch: ref, ...extra });
  const send = (path: string, method: string, body: unknown) =>
    api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal });
  // Reads follow the work branch once it exists, so the model sees its own edits.
  async function readRef(): Promise<string> {
    if (branchReady) return branch;
    const probe = await api("tree" + query(branch), { signal });
    if (probe.ok) branchReady = true;
    return branchReady ? branch : base;
  }
  async function ensureBranch(): Promise<Result> {
    if (branchReady) return { ok: true };
    const made = await send("branches" + query(base), "POST", { from: base, name: branch });
    branchReady = made.ok;
    return made;
  }
  const readFile = async (ref: string, path: string) => api("file" + query(ref, { path }), { signal });
  async function commit(path: string, content: string, sha: string | null): Promise<Result> {
    const saved = await send("file" + query(branch, { path }), "PUT", { path, branch, content, expectedSha: sha });
    return saved.ok ? { ok: true, path, branch } : saved;
  }

  return {
    branch,
    async execute(call: UiToolCall): Promise<Result> {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(call.arguments || "{}"); } catch { return { ok: false, error: "invalid_arguments" }; }
      const path = String(args.path ?? "").replace(/^\/+|\/+$/g, "");
      if (call.name === "repo_list_dir") {
        const listed = await api("tree" + query(await readRef(), path ? { path } : {}), { signal });
        if (!listed.ok) return listed;
        const entries = (listed.entries as { id: string; kind: string }[]).map(e => e.kind === "folder" ? e.id + "/" : e.id);
        return { ok: true, entries: entries.slice(0, 200), total: entries.length };
      }
      if (call.name === "repo_search") return api("search" + query(await readRef(), { q: String(args.q ?? "") }), { signal });
      if (call.name === "repo_open_pr") {
        if (!branchReady && (await readRef()) !== branch) return { ok: false, error: "no_changes_to_open" };
        return send("pulls" + query(branch), "POST", { base, head: branch, title: args.title, body: args.body });
      }
      if (!path) return { ok: false, error: "path_required" };
      if (call.name === "repo_read") {
        const found = await readFile(await readRef(), path);
        if (!found.ok) return found;
        const lines = String((found.file as { content: string }).content).split("\n");
        const start = Math.max(1, Math.trunc(Number(args.start_line)) || 1);
        let text = "";
        let index = start - 1;
        for (; index < lines.length; index += 1) {
          const next = (index > start - 1 ? "\n" : "") + lines[index];
          if (text && text.length + next.length > PAGE_CHARS) break;
          text += next;
        }
        return { ok: true, path, content: text.slice(0, PAGE_CHARS), start_line: start, total_lines: lines.length,
          ...(index < lines.length ? { next_line: index + 1 } : {}) };
      }
      const ready = await ensureBranch();
      if (!ready.ok) return ready;
      const current = await readFile(branch, path);
      const file = current.ok ? (current.file as { content: string; version: string }) : null;
      if (call.name === "repo_write") {
        if (!file && current.error !== "github_resource_not_found") return current;
        return commit(path, String(args.content ?? ""), file?.version ?? null);
      }
      if (call.name === "repo_edit") {
        if (!file) return current;
        const from = String(args.old_text ?? "");
        const parts = from ? file.content.split(from) : [];
        if (parts.length !== 2) return { ok: false, error: parts.length > 2 ? "old_text_not_unique" : "old_text_not_found" };
        return commit(path, parts[0] + String(args.new_text ?? "") + parts[1], file.version);
      }
      return { ok: false, error: "unknown_tool" };
    },
  };
}

export async function listWritableRepos(): Promise<CloudRepo[]> {
  const found: CloudRepo[] = [];
  // One GitHub login can hold several grants (e.g. a disabled older install); list it once.
  const accounts = new Set((await discoverIDESources()).github.map(source => source.account));
  for (const account of accounts) {
    let page: number | null = 1;
    while (page && page <= 10) {
      const listed: Awaited<ReturnType<typeof listIDEGithubRepos>> = await listIDEGithubRepos(account, page);
      found.push(...listed.repositories.filter(r => r.canPush).map(r => ({ account, fullName: r.fullName, defaultBranch: r.defaultBranch })));
      page = listed.nextPage ?? null;
    }
  }
  return found;
}

/** Repo tools for "@github": each call names its repository. */
export function createGithubToolRuntime(chatId: string, signal?: AbortSignal, list = listWritableRepos) {
  let repos: Promise<CloudRepo[]> | null = null;
  const runtimes = new Map<string, ReturnType<typeof createRepoToolRuntime>>();
  return {
    async execute(call: UiToolCall): Promise<Result> {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(call.arguments || "{}"); } catch { return { ok: false, error: "invalid_arguments" }; }
      let all: CloudRepo[];
      try { all = await (repos ??= list()); }
      catch (error) { repos = null; return { ok: false, error: error instanceof Error ? error.message : "github_unavailable" }; }
      if (call.name === "repo_list") return { ok: true, repositories: all.map(r => r.fullName) };
      const wanted = String(args.repo ?? "").toLowerCase();
      const repo = all.find(r => r.fullName.toLowerCase() === wanted);
      if (!repo) return { ok: false, error: "repository_not_found_call_repo_list" };
      let runtime = runtimes.get(repo.fullName);
      if (!runtime) runtimes.set(repo.fullName, runtime = createRepoToolRuntime(repo, chatId, signal));
      return runtime.execute(call);
    },
  };
}
