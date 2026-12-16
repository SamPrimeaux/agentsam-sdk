/**
 * Built-in browser workspace: files that live in this page's memory.
 *
 * It needs no daemon, no pairing and no folder permission, so Monaco can always open a
 * file (a chat attachment, a pasted snippet, a new scratch file). Native hosts and browser
 * folders are upgrades the user can choose; this is the floor that always works.
 */
import { FileWorkspaceError, normalizeWorkspacePath, type FileWorkspace, type WorkspaceEntry, type WorkspaceFile, type WorkspaceRevision, type WorkspaceSearchHit, type WorkspaceWriteResult } from './files.js';
import { languageIdFromPath } from '../monaco/model.js';

type Stored = { content: string; revision: number; history: WorkspaceRevision[] };

export type MemoryWorkspace = FileWorkspace & {
  /** Add or replace a file without a version check (an import, not a user edit). */
  importFile(path: string, content: string): WorkspaceFile;
};

const versionOf = (path: string, revision: number) => `mem:${path}:${revision}`;

export function createMemoryWorkspace(initial: Array<{ path: string; content: string }> = []): MemoryWorkspace {
  const files = new Map<string, Stored>();
  const folders = new Set<string>();

  const file = (path: string, s: Stored): WorkspaceFile => ({
    path, content: s.content, version: versionOf(path, s.revision),
    language: languageIdFromPath(path), canRename: true, canDelete: true, eol: s.content.includes('\r\n') ? 'CRLF' : 'LF',
  });
  const need = (path: string): Stored => {
    const found = files.get(path);
    if (!found) throw new FileWorkspaceError('not_found', 'That file is not open in this workspace.');
    return found;
  };
  const put = (path: string, content: string, label?: string): Stored => {
    const prior = files.get(path);
    const revision = (prior?.revision ?? 0) + 1;
    const history = [...(prior?.history ?? []), {
      id: String(revision), path, version: versionOf(path, revision), createdAt: new Date().toISOString(), ...(label ? { label } : {}),
    }];
    const next = { content, revision, history };
    files.set(path, next);
    const parts = path.split('/');
    for (let i = 1; i < parts.length; i += 1) folders.add(parts.slice(0, i).join('/'));
    return next;
  };

  const api: MemoryWorkspace = {
    importFile(path, content) {
      const name = normalizeWorkspacePath(path);
      return file(name, put(name, content, 'Imported'));
    },
    async list(directory = '.') {
      const base = directory === '.' || !directory ? '' : normalizeWorkspacePath(directory, 'folder') + '/';
      const seen = new Map<string, WorkspaceEntry>();
      for (const path of files.keys()) {
        if (!path.startsWith(base)) continue;
        const rest = path.slice(base.length);
        const slash = rest.indexOf('/');
        if (slash === -1) seen.set(path, { path, kind: 'file', displayName: rest, language: languageIdFromPath(path), canRename: true, canDelete: true });
        else seen.set(base + rest.slice(0, slash), { path: base + rest.slice(0, slash), kind: 'folder', displayName: rest.slice(0, slash) });
      }
      for (const folder of folders) {
        if (!folder.startsWith(base) || folder === base.slice(0, -1) || folder.slice(base.length).includes('/')) continue;
        seen.set(folder, { path: folder, kind: 'folder', displayName: folder.slice(base.length) });
      }
      return [...seen.values()].sort((a, b) => a.kind === b.kind ? a.path.localeCompare(b.path) : a.kind === 'folder' ? -1 : 1);
    },
    async read(path) {
      const name = normalizeWorkspacePath(path);
      return file(name, need(name));
    },
    async write(path, content, expectedVersion, options): Promise<WorkspaceWriteResult> {
      const name = normalizeWorkspacePath(path);
      const current = files.get(name);
      if (current && !options?.overwrite && expectedVersion !== versionOf(name, current.revision)) {
        return { ok: false, code: 'version_conflict', message: 'This file changed since you opened it.', current: file(name, current) };
      }
      return { ok: true, file: file(name, put(name, content)) };
    },
    async create(path, kind) {
      const name = normalizeWorkspacePath(path, kind);
      if (files.has(name) || folders.has(name)) throw new FileWorkspaceError('exists', 'Something with that name already exists.');
      if (kind === 'folder') { folders.add(name); return { path: name, kind, displayName: name.split('/').pop() }; }
      put(name, '', 'Created');
      return { path: name, kind, displayName: name.split('/').pop(), language: languageIdFromPath(name), canRename: true, canDelete: true };
    },
    async rename(path, destination) {
      const from = normalizeWorkspacePath(path);
      const to = normalizeWorkspacePath(destination);
      const stored = need(from);
      if (files.has(to)) throw new FileWorkspaceError('exists', 'Something with that name already exists.');
      files.delete(from);
      put(to, stored.content, 'Renamed');
      return { path: to, kind: 'file', displayName: to.split('/').pop(), language: languageIdFromPath(to), canRename: true, canDelete: true };
    },
    async delete(path, expectedVersion) {
      const name = normalizeWorkspacePath(path);
      const stored = need(name);
      if (expectedVersion && expectedVersion !== versionOf(name, stored.revision)) throw new FileWorkspaceError('version_conflict', 'This file changed since you opened it.');
      files.delete(name);
    },
    async search(query) {
      const needle = query.trim().toLowerCase();
      if (!needle) return [];
      const hits: WorkspaceSearchHit[] = [];
      for (const [path, stored] of files) {
        stored.content.split('\n').forEach((line, index) => {
          const column = line.toLowerCase().indexOf(needle);
          if (column !== -1 && hits.length < 200) hits.push({ path, line: index + 1, column: column + 1, preview: line.trim().slice(0, 200) });
        });
      }
      return hits;
    },
    async history(path) {
      return [...need(normalizeWorkspacePath(path)).history].reverse();
    },
    async restore(path, revisionId, expectedVersion): Promise<WorkspaceWriteResult> {
      const name = normalizeWorkspacePath(path);
      const stored = need(name);
      if (expectedVersion !== versionOf(name, stored.revision)) {
        return { ok: false, code: 'version_conflict', message: 'This file changed since you opened it.', current: file(name, stored) };
      }
      if (!stored.history.some(item => item.id === revisionId)) throw new FileWorkspaceError('not_found', 'That revision no longer exists.');
      // Revisions store versions, not bodies, to keep memory flat; only the latest body is restorable.
      return { ok: false, code: 'unavailable', message: 'Only the current version is kept in this workspace.', current: file(name, stored) };
    },
    configuration: {
      capabilities: { create: true, rename: true, delete: true, search: true, history: false, restore: false },
    },
  };
  for (const item of initial) api.importFile(item.path, item.content);
  return api;
}
