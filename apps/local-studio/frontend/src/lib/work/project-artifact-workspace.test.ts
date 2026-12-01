import assert from 'node:assert/strict';
import test from 'node:test';
import type { Artifact } from '@inneranimalmedia/agentsam-local-shared';
import type { FileWorkspace, WorkspaceEntry, WorkspaceFile } from '@inneranimalmedia/agentsam-ide/workspace';
import { createProjectArtifactWorkspace } from './project-artifact-workspace.ts';

function fixture() {
  const files = new Map<string, WorkspaceFile>();
  const directories = new Set<string>();
  const host: FileWorkspace = {
    async list(directory = '.') {
      const prefix = directory === '.' ? '' : directory.replace(/\/+$/, '') + '/';
      const entries: WorkspaceEntry[] = [];
      for (const dir of directories) if (dir.startsWith(prefix)) entries.push({ path: dir, kind: 'folder' });
      for (const [path, file] of files) if (path.startsWith(prefix)) {
        entries.push({ path, kind: 'file', size: file.content.length, language: file.language });
      }
      return entries;
    },
    async read(path) {
      const file = files.get(path);
      if (!file) throw Object.assign(new Error('not found'), { code: 'not_found' });
      return file;
    },
    async write(path, content, expectedVersion) {
      const current = files.get(path);
      if (!current) return { ok: false, code: 'not_found', message: 'not found' };
      if (expectedVersion && expectedVersion !== current.version) {
        return { ok: false, code: 'version_conflict', message: 'version conflict', current };
      }
      const file = { ...current, content, version: String(Number(current.version) + 1) };
      files.set(path, file);
      return { ok: true, file };
    },
    async create(path, kind) {
      if (kind === 'folder') {
        directories.add(path);
        return { path, kind: 'folder' };
      }
      if (files.has(path)) throw new Error('already exists');
      const file: WorkspaceFile = { path, content: '', version: '1' };
      files.set(path, file);
      return { path, kind: 'file' };
    },
    async rename(path, destination) {
      const file = files.get(path);
      if (!file) throw new Error('not found');
      files.delete(path);
      files.set(destination, { ...file, path: destination });
      return { path: destination, kind: 'file' };
    },
    async delete(path) { files.delete(path); },
    async search() { return []; },
    async history() { return []; },
    async restore() { return { ok: false, code: 'unavailable', message: 'unavailable' }; },
    configuration: { manualSave: true },
  };
  return { host, files };
}

const artifact: Artifact = {
  id: 'artifact-1',
  path: 'src/generated.ts',
  language: 'typescript',
  content: 'export const answer = 42;',
  updatedAt: 1730000000000,
  kind: 'code',
  origin: 'chat',
};

test('project artifacts appear in the host explorer with missing parent folders', async () => {
  const { host } = fixture();
  const workspace = createProjectArtifactWorkspace(host, [artifact]);
  const entries = await workspace.list('.');
  assert.ok(entries.some((entry) => entry.path === 'src' && entry.kind === 'folder'));
  assert.ok(entries.some((entry) => entry.path === artifact.path && entry.kind === 'file'));
});

test('project artifacts open from the artifact index when the host path is absent', async () => {
  const { host } = fixture();
  const workspace = createProjectArtifactWorkspace(host, [artifact]);
  const file = await workspace.read(artifact.path);
  assert.equal(file.content, artifact.content);
  assert.equal(file.version, 'artifact:' + artifact.updatedAt);
});

test('saving a project-only artifact materializes it in the selected real workspace', async () => {
  const { host, files } = fixture();
  const workspace = createProjectArtifactWorkspace(host, [artifact]);
  const opened = await workspace.read(artifact.path);
  const result = await workspace.write(artifact.path, 'export const answer = 43;', opened.version);
  assert.equal(result.ok, true);
  assert.equal(files.get(artifact.path)?.content, 'export const answer = 43;');
});

test('an existing host file remains authoritative over a cached project artifact', async () => {
  const { host, files } = fixture();
  files.set(artifact.path, { path: artifact.path, content: 'export const answer = 7;', version: '5' });
  const workspace = createProjectArtifactWorkspace(host, [artifact]);
  const file = await workspace.read(artifact.path);
  assert.equal(file.content, 'export const answer = 7;');
  assert.equal(file.version, '5');
});
