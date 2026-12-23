export { WorkspaceSaveQueue } from './save-queue.js';
export type { SaveHost, SaveOutcome, SaveStatus } from './save-queue.js';
export { normalizeWorkspacePath, assertWorkspaceFile, FileWorkspaceError } from './files.js';
export type { FileWorkspace, WorkspaceEntry, WorkspaceFile, WorkspaceWriteResult, WorkspaceDiagnostic, WorkspaceSearchHit, WorkspaceRevision, WorkspaceSnapshot, WorkspaceChange, WorkspaceGitStatus, WorkspaceGitDiff, WorkspacePreview } from './files.js';
export { hashWorkspaceEntries, diffWorkspaceSnapshots } from './merkle.js';
export type { WorkspaceHashedEntry } from './merkle.js';


export { buildFsChangeMapFromStatus, fsChangeEntriesSorted, toWorkspaceChanges, buildVisibleChangePathSet, mapStatusTokenToState } from './changes.js';
export type { AgentGitStatusFilesPayload, FsChangeEntry, FsChangeState } from './changes.js';

export { createWorkspaceTextFile } from './file-creation.js';

export { mediaKindForPath, mimeTypeForPath, isTextPath, isLikelyTextBytes, isMarkdownPath, isHtmlPath } from './media.js';
