import type { Artifact } from '@inneranimalmedia/agentsam-local-shared';
import type { FileWorkspace, WorkspaceEntry, WorkspaceFile, WorkspaceWriteResult } from '@inneranimalmedia/agentsam-ide/workspace';

function isMissingPath(error: unknown): boolean {
  const value = error as { code?: string; message?: string } | null;
  const code = String(value?.code || '').toLowerCase();
  return ['not_found', 'file_not_found', 'path_not_found', 'enoent'].includes(code);
}

function isWithin(path: string, directory?: string): boolean {
  const root = (directory || '.').replace(/^\/+|\/+$/g, '');
  return !root || root === '.' || path === root || path.startsWith(root + '/');
}

/**
 * Project artifacts are a durable index of AgentSam-created outputs. The host
 * filesystem remains authoritative when a path exists there; this adapter only
 * overlays a missing project artifact so the user can still open it and then
 * materialize it into the selected real workspace on first save.
 */
export function createProjectArtifactWorkspace(
  host: FileWorkspace,
  artifacts: readonly Artifact[],
): FileWorkspace {
  const byPath = new Map(artifacts.map((artifact) => [artifact.path.replace(/^\/+/, ''), artifact]));

  return {
    ...host,
    async list(directory) {
      const entries = await host.list(directory);
      const merged = new Map<string, WorkspaceEntry>(entries.map((entry) => [entry.path, entry]));
      for (const artifact of artifacts) {
        const path = artifact.path.replace(/^\/+/, '');
        if (!path || !isWithin(path, directory)) continue;
        const parts = path.split('/').filter(Boolean);
        for (let index = 1; index < parts.length; index++) {
          const parent = parts.slice(0, index).join('/');
          if (!merged.has(parent)) merged.set(parent, { path: parent, kind: 'folder' });
        }
        if (!merged.has(path)) {
          merged.set(path, {
            path,
            kind: 'file',
            size: artifact.content.length,
            language: artifact.language,
            displayName: parts.at(-1),
          });
        }
      }
      return [...merged.values()].sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'folder' ? -1 : 1;
        return a.path.localeCompare(b.path);
      });
    },
    async read(path): Promise<WorkspaceFile> {
      try {
        return await host.read(path);
      } catch (error) {
        const artifact = byPath.get(path.replace(/^\/+/, ''));
        if (!artifact || !isMissingPath(error)) throw error;
        return {
          path: artifact.path,
          content: artifact.content,
          version: 'artifact:' + artifact.updatedAt,
          language: artifact.language,
          displayName: artifact.title || artifact.path.split('/').at(-1),
        };
      }
    },
    async write(path, content, expectedVersion, options): Promise<WorkspaceWriteResult> {
      const artifact = byPath.get(path.replace(/^\/+/, ''));
      if (artifact && expectedVersion?.startsWith('artifact:')) {
        try {
          await host.create(path, 'file');
          const created = await host.read(path);
          return await host.write(path, content, created.version, options);
        } catch (error) {
          return {
            ok: false,
            code: isMissingPath(error) ? 'artifact_materialization_failed' : 'version_conflict',
            message: isMissingPath(error)
              ? 'Could not materialize ' + path + ' in the selected workspace: ' + (error instanceof Error ? error.message : String(error))
              : 'A file appeared at ' + path + ' after this project artifact was opened. Reload it before saving to avoid overwriting newer content.',
          };
        }
      }
      return host.write(path, content, expectedVersion, options);
    },
  };
}
