/**
 * Canonical, provider-neutral AgentSam filesystem surface.
 *
 * Migrated from the original dashboard AgentSamFilesystem concept: one file
 * source rail, one editor/tree, and source-context propagation to the agent.
 * Connections, OAuth, credentials, runtime grants and file I/O are provided by
 * the host. The component does not call a provider endpoint or store tokens.
 */
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { WorkspaceEditor, type WorkspaceEditorProps, type UntitledEditorDraft } from './WorkspaceEditor.js';
import { type IDEFileSource, type IDEFileSourceId } from './WorkspaceSourceRail.js';
import type { FileWorkspace } from '../workspace/files.js';

export type AgentSamFilesystemSource = IDEFileSource & {
  /** The host has already resolved this source to an authorized filesystem. */
  workspace?: FileWorkspace | null;
  /** Stable, host-scoped namespace for tabs and models. Never an OAuth secret. */
  workspaceId?: string;
  workspaceLabel?: string;
  /** Non-secret provenance for the active editor context. */
  context?: {
    accountRef?: string;
    connectionId?: string;
    repository?: string;
    branch?: string;
    bucket?: string;
    root?: string;
  };
  connect?: () => void | Promise<void>;
  reconnect?: () => void | Promise<void>;
  manageConnection?: () => void;
};

export type AgentSamFilesystemContext = {
  sourceId: IDEFileSourceId;
  workspaceId: string | null;
  accountRef?: string;
  connectionId?: string;
  repository?: string;
  branch?: string;
  bucket?: string;
  root?: string;
  /** Workspace-relative file path; null when no file is open. */
  filePath: string | null;
  fileVersion?: string;
};

export function resolveAgentSamFilesystemSource(
  sources: readonly AgentSamFilesystemSource[],
  sourceId: IDEFileSourceId,
): AgentSamFilesystemSource | null {
  return sources.find(source => source.id === sourceId) ?? null;
}

export function canMountAgentSamFilesystemSource(source: AgentSamFilesystemSource | null): boolean {
  return Boolean(source?.workspace && source.state === 'connected');
}

export type AgentSamFilesystemProps = Omit<WorkspaceEditorProps,
  'workspace' | 'workspaceId' | 'label' | 'sources' | 'sourceId' | 'onSourceSelect' | 'onReconnect' | 'onConnectionSettings' | 'onActiveFileChange'
> & {
  sources: AgentSamFilesystemSource[];
  sourceId: IDEFileSourceId;
  onSourceSelect: (id: IDEFileSourceId) => void;
  /** Host's provider-specific account/repository/bucket picker, if required. */
  setup?: ReactNode;
  error?: string;
  onContextChange?: (context: AgentSamFilesystemContext) => void;
};

export function AgentSamFilesystem({
  sources, sourceId, onSourceSelect, setup, error, onContextChange,
  ...editorProps
}: AgentSamFilesystemProps) {
  const source = resolveAgentSamFilesystemSource(sources, sourceId);
  const workspaceId = source?.workspaceId || '';
  const draftScope=JSON.stringify([sourceId,workspaceId]);
  const [draftsByScope,setDraftsByScope]=useState<Record<string,UntitledEditorDraft[]>>({});
  const drafts=draftsByScope[draftScope]||[];
  const setDrafts=useCallback((drafts:UntitledEditorDraft[])=>{
    setDraftsByScope(previous=>({...previous,[draftScope]:drafts}));
  },[draftScope]);
  // Do not mount Monaco against a placeholder workspace. A disconnected source is a
  // connection state, not an empty editor with fabricated capabilities.
  const handleActiveFile = useCallback((file: { path: string; version: string } | null) => {
    if (!onContextChange || !source) return;
    onContextChange({
      sourceId: source.id, workspaceId: source.workspaceId || null,
      ...source.context, filePath: file?.path || null,
      ...(file ? { fileVersion: file.version } : {}),
    });
  }, [onContextChange, source]);
  useEffect(() => {
    handleActiveFile(null);
  }, [sourceId, workspaceId]); // announce source changes without leaking previous file identity


  const authorized=Boolean(source&&canMountAgentSamFilesystemSource(source));
  if (!authorized) return <section className="asi-source-connection-panel" role="group" aria-label="Connect file source">
    <strong>{source?.label||'Connect a file source'}</strong>
    <p>{error||source?.detail||'Connect a file source to browse and edit its files.'}</p>
    <div className="asi-source-connection-actions">
      {source?.connect&&<button type="button" onClick={()=>void source.connect?.()}>Connect {source.label}</button>}
      {source?.reconnect&&(!setup||source.id==='local')&&<button type="button" onClick={()=>void source.reconnect?.()}>Reconnect</button>}
      {source?.manageConnection&&<button type="button" onClick={source.manageConnection}>Manage connection</button>}
    </div>
    {setup}
  </section>;
  return <WorkspaceEditor
    {...editorProps}
    key={source!.id+':'+workspaceId}
    workspace={source!.workspace!}
    workspaceId={workspaceId}
    label={source?.workspaceLabel||source?.label||'Files'}
    sources={sources}
    sourceId={sourceId}
    onSourceSelect={onSourceSelect}
    onReconnect={source?.reconnect||source?.connect}
    onConnectionSettings={source?.manageConnection}
    onActiveFileChange={handleActiveFile}
    initialUntitledDrafts={drafts}
    onUntitledDraftsChange={setDrafts}
    sourceSettingsPanel={setup?<div className="asi-source-connection-panel" role="group" aria-label="Choose source location">{setup}</div>:null}
  />;
}
