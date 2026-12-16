/** Read-only ZIP support for the Files viewer: list, browse and open entries with no host. */
import { unzipSync } from "fflate";
import type { FileWorkspace, WorkspaceEntry, WorkspaceFile, WorkspacePreview, WorkspaceWriteResult } from "@inneranimalmedia/agentsam-ide/workspace";
import { isLikelyTextBytes, mediaKindForPath, mimeTypeForPath } from "@inneranimalmedia/agentsam-ide/workspace";

export type ArchiveEntry = { path: string; size: number };
export const MAX_ARCHIVE_ENTRIES = 3000;
export const MAX_ARCHIVE_UNPACKED_BYTES = 200 * 1024 * 1024;
const MAX_TEXT_BYTES = 3 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;

export function isArchiveFile(name: string, mimeType = ""): boolean {
  return /\.zip$/i.test(name) || /^application\/(x-)?zip(-compressed)?$/i.test(mimeType);
}

/** Zip-slip safe: absolute paths, traversal, backslashes and junk entries are skipped. */
function cleanName(raw: string): string | null {
  if (!raw || raw.endsWith("/") || raw.includes("\\") || raw.includes("\0")) return null;
  const parts = raw.split("/");
  if (parts.some(part => !part || part === "." || part === "..")) return null;
  if (parts[0] === "__MACOSX" || parts[parts.length - 1] === ".DS_Store") return null;
  return parts.join("/");
}

export function listArchive(bytes: Uint8Array): { entries: ArchiveEntry[]; truncated: boolean } {
  const entries: ArchiveEntry[] = [];
  let total = 0;
  let truncated = false;
  unzipSync(bytes, { filter: file => {
    const path = cleanName(file.name);
    if (!path) return false;
    total += file.originalSize;
    if (total > MAX_ARCHIVE_UNPACKED_BYTES) throw new Error("This archive is too large to open (over 200 MB unpacked).");
    if (entries.length >= MAX_ARCHIVE_ENTRIES) { truncated = true; return false; }
    entries.push({ path, size: file.originalSize });
    return false; // listing only: nothing is inflated
  } });
  return { entries: entries.sort((a, b) => a.path.localeCompare(b.path)), truncated };
}

function extract(bytes: Uint8Array, path: string): Uint8Array {
  const found = unzipSync(bytes, { filter: file => file.name === path && cleanName(file.name) === path });
  const data = found[path];
  if (!data) throw new Error("That file is not in the archive.");
  return data;
}

const readonlyMessage = "Archive contents are read only. Save a copy to edit.";
const denied = (): WorkspaceWriteResult => ({ ok: false, code: "permission", message: readonlyMessage });
const refuse = (): never => { throw new Error(readonlyMessage); };

export function createArchiveWorkspace(bytes: Uint8Array): FileWorkspace {
  const { entries } = listArchive(bytes);
  const known = new Set(entries.map(entry => entry.path));
  const decode = (path: string, data: Uint8Array): string => {
    if (data.byteLength > MAX_TEXT_BYTES) throw new Error("This file is over 3 MB. Open it in the preview instead.");
    if (!isLikelyTextBytes(data)) throw new Error("This is a binary file. Open it in the preview instead of the text editor.");
    return new TextDecoder("utf-8", { fatal: true }).decode(data);
  };
  return {
    async list(directory = ".") {
      const base = directory === "." || !directory ? "" : directory.replace(/^\/+|\/+$/g, "") + "/";
      const seen = new Map<string, WorkspaceEntry>();
      for (const entry of entries) {
        if (!entry.path.startsWith(base)) continue;
        const rest = entry.path.slice(base.length);
        const slash = rest.indexOf("/");
        if (slash === -1) seen.set(entry.path, { path: entry.path, kind: "file", size: entry.size, displayName: rest, readonly: true, canRename: false, canDelete: false });
        else { const folder = base + rest.slice(0, slash); seen.set(folder, { path: folder, kind: "folder", displayName: rest.slice(0, slash), readonly: true }); }
      }
      return [...seen.values()].sort((a, b) => a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === "folder" ? -1 : 1);
    },
    async read(path): Promise<WorkspaceFile> {
      if (!known.has(path)) throw new Error("That file is not in the archive.");
      const data = extract(bytes, path);
      return { path, content: decode(path, data), version: `zip:${data.byteLength}:${path}`, readonly: true, canRename: false, canDelete: false };
    },
    async preview(path): Promise<WorkspacePreview | null> {
      if (!known.has(path)) throw new Error("That file is not in the archive.");
      const kind = mediaKindForPath(path, "");
      if (!kind) return null;
      const data = extract(bytes, path);
      const contentType = mimeTypeForPath(path, "");
      const url = URL.createObjectURL(new Blob([data as BlobPart], { type: contentType }));
      return { kind, url, contentType, size: data.byteLength, version: `zip:${data.byteLength}:${path}`, release: () => URL.revokeObjectURL(url) };
    },
    async write() { return denied(); },
    async create() { return refuse(); },
    async rename() { return refuse(); },
    async delete() { return refuse(); },
    async search(query) {
      const needle = query.trim().toLowerCase();
      if (!needle) return [];
      const hits: Array<{ path: string; line: number; column: number; preview: string }> = [];
      for (const entry of entries) {
        if (entry.size > MAX_SEARCH_FILE_BYTES || hits.length >= 200) continue;
        let text: string;
        try { text = decode(entry.path, extract(bytes, entry.path)); } catch { continue; }
        text.split("\n").forEach((line, index) => {
          const column = line.toLowerCase().indexOf(needle);
          if (column !== -1 && hits.length < 200) hits.push({ path: entry.path, line: index + 1, column: column + 1, preview: line.trim().slice(0, 200) });
        });
      }
      return hits;
    },
    async history() { return []; },
    async restore() { return denied(); },
    configuration: { readonly: true, manualSave: true, capabilities: { create: false, rename: false, delete: false, search: true, history: false, restore: false, changes: false, snapshot: false } },
  };
}
