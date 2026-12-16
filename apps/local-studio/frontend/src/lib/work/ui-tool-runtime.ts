/** Executes viewer tool calls against injected deps, so it is testable without a browser. */
import { isArchiveFile, listArchive } from "./archive.ts";
import { UI_TOOL_NAMES, type UiToolCall, type UiToolResult } from "./ui-tools.ts";

export type RuntimeAttachment = { name: string; mimeType: string; size: number; kind: "image" | "file" };
export type UiToolDeps<A extends RuntimeAttachment = RuntimeAttachment> = {
  attachments: A[];
  readAttachment(ref: A): Promise<Uint8Array>;
  /** Opens the viewer and reports whether the tab really exists afterwards. */
  openAttachment(ref: A, entry?: string): { tabId: string; verified: boolean };
  projectFiles(): Array<{ id: string; path: string }>;
  openProjectFile(file: { id: string; path: string }): { tabId: string; verified: boolean };
};

type Match<T> = { found: T } | { error: "not_found" | "ambiguous"; candidates: string[] };

function matchByName<T>(items: T[], nameOf: (item: T) => string, wanted: string): Match<T> {
  const key = wanted.trim().toLowerCase();
  const names = items.map(nameOf);
  const exact = items.filter(item => nameOf(item).toLowerCase() === key);
  const pool = exact.length ? exact
    : items.filter(item => { const n = nameOf(item).toLowerCase(); return n.endsWith("/" + key) || n.includes(key); });
  // The same file attached twice is one file, not an ambiguity.
  const unique = pool.filter((item, index) => pool.findIndex(other => nameOf(other) === nameOf(item)) === index);
  if (unique.length === 1) return { found: unique[0] };
  return { error: unique.length ? "ambiguous" : "not_found", candidates: (unique.length ? unique.map(nameOf) : names).slice(0, 20) };
}

function parseArgs(raw: string): Record<string, unknown> {
  try { const value = JSON.parse(raw || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; }
}

export function createUiToolRuntime<A extends RuntimeAttachment>(deps: UiToolDeps<A>) {
  const files = deps.attachments.filter(item => item.kind === "file");
  async function archiveEntries(ref: A) {
    return listArchive(await deps.readAttachment(ref));
  }
  return {
    async execute(call: UiToolCall): Promise<UiToolResult> {
      if (!UI_TOOL_NAMES.has(call.name)) return { ok: false, error: "unknown_tool", tool: call.name };
      const args = parseArgs(call.arguments);
      const name = typeof args.name === "string" ? args.name : "";
      const entry = typeof args.entry === "string" && args.entry ? args.entry : undefined;
      if (!name) return { ok: false, error: "name_required" };
      try {
        if (call.name === "archive_inspect") {
          const hit = matchByName(files, item => item.name, name);
          if (!("found" in hit)) return { ok: false, error: hit.error, available: hit.candidates };
          if (!isArchiveFile(hit.found.name, hit.found.mimeType)) return { ok: false, error: "not_an_archive", name: hit.found.name };
          const { entries, truncated } = await archiveEntries(hit.found);
          return { ok: true, name: hit.found.name, count: entries.length, truncated, entries: entries.slice(0, 200) };
        }
        // file_open: attachments first, then files in the active project.
        const attachment = matchByName(deps.attachments, item => item.name, name);
        if ("found" in attachment) {
          const ref = attachment.found;
          if (entry) {
            if (!isArchiveFile(ref.name, ref.mimeType)) return { ok: false, error: "entry_requires_archive", name: ref.name };
            const { entries } = await archiveEntries(ref);
            if (!entries.some(item => item.path === entry)) return { ok: false, error: "entry_not_found", name: ref.name, available: entries.slice(0, 50).map(item => item.path) };
          }
          const opened = deps.openAttachment(ref, entry);
          if (!opened.verified) return { ok: false, error: "viewer_did_not_open", name: ref.name };
          return { ok: true, opened: ref.name, ...(entry ? { entry } : {}), viewer: isArchiveFile(ref.name, ref.mimeType) ? "archive" : "files" };
        }
        if (attachment.error === "ambiguous") return { ok: false, error: "ambiguous", candidates: attachment.candidates };
        const project = matchByName(deps.projectFiles(), item => item.path, name);
        if ("found" in project) {
          const opened = deps.openProjectFile(project.found);
          if (!opened.verified) return { ok: false, error: "viewer_did_not_open", name: project.found.path };
          return { ok: true, opened: project.found.path, viewer: "files" };
        }
        return { ok: false, error: project.error, available: [...deps.attachments.map(item => item.name), ...deps.projectFiles().map(item => item.path)].slice(0, 20) };
      } catch (error) {
        return { ok: false, error: "action_failed", message: error instanceof Error ? error.message : String(error) };
      }
    },
  };
}
