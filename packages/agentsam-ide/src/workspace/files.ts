/** Host-owned files for a reusable editor. This module cannot import a CMS or storage client. */
export type WorkspaceEntry = {
  path: string;
  kind: 'file' | 'folder';
  size?: number;
  language?: string;
  displayName?: string;
  readonly?: boolean;
  canRename?: boolean;
  canDelete?: boolean;
};

export type WorkspaceFile = {
  path: string;
  content: string;
  /** Immutable host-issued version/hash for optimistic writes. */
  version: string;
  language?: string;
  displayName?: string;
  readonly?: boolean;
  canRename?: boolean;
  canDelete?: boolean;
  encoding?: string;
  eol?: 'LF' | 'CRLF';
};

export type WorkspaceDiagnostic = {
  path: string;
  message: string;
  severity: 'error' | 'warning' | 'info';
  line?: number;
  column?: number;
  /** Only an error explicitly marked blocking may stop a save. */
  blocksSave?: boolean;
};

export type WorkspaceSearchHit = {
  path: string;
  line: number;
  column: number;
  preview: string;
};

export type WorkspaceRevision = {
  id: string;
  path: string;
  version: string;
  createdAt: string;
  label?: string;
};

export type WorkspaceWriteResult =
  | { ok: true; file: WorkspaceFile }
  | { ok: false; code: 'version_conflict' | 'validation' | 'offline' | 'permission' | 'unavailable' | string; message: string; current?: WorkspaceFile; diagnostics?: WorkspaceDiagnostic[] };

export type WorkspaceChange = {
  path: string;
  status: 'added' | 'modified' | 'deleted' | 'renamed' | 'untracked' | 'conflict';
  previousPath?: string;
  staged?: boolean;
  unstaged?: boolean;
  additions?: number | null;
  deletions?: number | null;
  statusRaw?: string;
};

/** Repository state supplied by the workspace's existing Git authority. */
export type WorkspaceGitStatus = {
  scope: 'working_tree' | 'branch_compare';
  branch: string | null;
  base: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  stagedCount: number;
  unstagedCount: number;
  untrackedCount: number;
  additions: number;
  deletions: number;
  files: WorkspaceChange[];
};

/** Actual unified diff returned by the selected repository provider. */
export type WorkspaceGitDiff = {
  path: string;
  status: WorkspaceChange['status'];
  previousPath?: string | null;
  staged: boolean;
  unstaged: boolean;
  additions: number | null;
  deletions: number | null;
  binary: boolean;
  truncated: boolean;
  patch: string | null;
  /** Full UTF-8 sides for Monaco DiffEditor; null when binary/too large. */
  originalText?: string | null;
  modifiedText?: string | null;
};

export type WorkspaceSnapshot = {
  id: string;
  rootHash: string;
  fileCount: number;
  createdAt: string;
  /** Explicitly distinguish a transient browser hash from a persisted account-owned D1/R2 record. */
  persistence?: 'session' | 'durable';
  repositoryId?: string;
  workspaceId?: string;
  entries?: Array<{path: string; hash: string}>;
};

export type WorkspacePreview = {
  /** The display filename may differ from an opaque provider document path. */
  displayName?: string;
  kind: 'image' | 'video' | 'audio' | 'pdf' | 'binary';
  url: string;
  contentType?: string;
  size?: number;
  version?: string;
  /** Host-created blob URLs must be revoked when the preview closes. */
  release?: () => void;
};

export interface FileWorkspace {
  /** Stable authorized source namespace; does not grant provider access. */
  documentScope?: string;
  /** Human-readable path for a document identity, without synthetic IDs. */
  displayPath?(path: string): string;
  /** Provider-native locator (validated by the adapter before projection). */
  providerPath?(path: string): string;
  /** The host authenticates, authorizes and scopes every operation. */
  list(directory?: string): Promise<WorkspaceEntry[]>;
  read(path: string): Promise<WorkspaceFile>;
  /** Optional authenticated binary preview, distinct from Monaco text. */
  preview?(path: string): Promise<WorkspacePreview | null>;
  write(path: string, content: string, expectedVersion: string | null, options?: { overwrite?: boolean }): Promise<WorkspaceWriteResult>;
  create(path: string, kind: WorkspaceEntry['kind']): Promise<WorkspaceEntry>;
  rename(path: string, destination: string): Promise<WorkspaceEntry>;
  delete(path: string, expectedVersion?: string): Promise<void>;
  search(query: string): Promise<WorkspaceSearchHit[]>;
  history(path: string): Promise<WorkspaceRevision[]>;
  restore(path: string, revisionId: string, expectedVersion: string): Promise<WorkspaceWriteResult>;
  validate?(path: string, content: string): Promise<WorkspaceDiagnostic[]>;
  /** Optional, host-authorized Git/diff implementation. Never synthesize change status. */
  changes?(): Promise<WorkspaceChange[]>;
  /** Actual repository status from the selected workspace/provider authority. */
  gitStatus?(): Promise<WorkspaceGitStatus>;
  /** Actual unified diff for one changed file. */
  gitDiff?(path: string): Promise<WorkspaceGitDiff>;
  /** Optional, host-authorized Merkle manifest. Never claim a snapshot without a root hash. */
  snapshot?(): Promise<WorkspaceSnapshot>;
  /** Renderability and external language policy are host decisions. */
  configuration?: {
    readonly?: boolean;
    manualSave?: boolean;
    defaultLanguage?: string;
    supportedLanguages?: string[];
    directories?: string[];
    references?: string[];
    dependencies?: string[];
    /** Explicit adapter support. Never present no-op controls as real tools. */
    capabilities?: Partial<Record<'create'|'rename'|'delete'|'search'|'history'|'restore'|'changes'|'snapshot'|'gitStatus'|'gitDiff', boolean>>;
  };
}

export class FileWorkspaceError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = 'FileWorkspaceError';
    this.code = code;
  }
}

export function normalizeWorkspacePath(value: string, kind: WorkspaceEntry['kind'] = 'file'): string {
  if (typeof value !== 'string' || value.includes('\\') || value.includes('\\0')) throw new FileWorkspaceError('invalid_path', 'Use a workspace-relative path.');
  const path = value.trim().replace(/^\/+|\/+$/g, '');
  if (!path || path.length > 500 || path.split('/').some(part =>
    !part || part === '.' || part === '..' || /[\u0000-\u001f<>:"|?*]/.test(part)))
    throw new FileWorkspaceError('invalid_path', 'Invalid file or folder path.');
  if (kind === 'file' && value.endsWith('/')) throw new FileWorkspaceError('invalid_path', 'Choose a filename, not a directory.');
  return path;
}

export function assertWorkspaceFile(value: WorkspaceFile, workspace?: FileWorkspace): WorkspaceFile {
  // Some providers require opaque, scope-qualified paths rather than local
  // filesystem names. Their host adapter validates the identity/locator.
  if(workspace?.documentScope&&workspace.providerPath) workspace.providerPath(value.path);
  else normalizeWorkspacePath(value.path);
  if (typeof value.version !== 'string' || !value.version.trim()) throw new FileWorkspaceError('missing_version', 'The host must return a verified version for every file.');
  if (typeof value.content !== 'string') throw new FileWorkspaceError('invalid_content', 'The host must return text content.');
  return value;
}
