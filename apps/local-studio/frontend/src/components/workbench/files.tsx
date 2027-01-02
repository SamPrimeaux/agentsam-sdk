/**
 * Side Stage Files is a host of the shared @inneranimalmedia/agentsam-ide UI.
 * It must not maintain a second explorer/Monaco implementation.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, FolderOpen, FolderPlus, GitBranch, Monitor, Plus, RefreshCw, Settings2 } from 'lucide-react';
import { TerminalIcon } from "@/lib/icons/terminal-icon";
import { AgentSamFilesystem, type AgentSamFilesystemSource, type AgentSamFilesystemContext, type IDEFileSource, type IDEFileSourceId } from '@inneranimalmedia/agentsam-ide/surface';
import type { AgentSamEditorPalette } from '@inneranimalmedia/agentsam-ide/monaco';
import { workspaceRootFileUri } from '@inneranimalmedia/agentsam-ide/lsp';
import { HttpLspTransport } from '@/lib/work/http-lsp-transport';
import { isPackagedDesktop } from '@/lib/desktop/tauri';
import { NativeLspTransport } from '@/lib/desktop/native-lsp';
import { fromCmsStudioTheme } from '@/lib/work/monaco-theme';
import { getActiveStudioTheme, subscribeToActiveStudioTheme } from '@/lib/themes/inventory';
import '@inneranimalmedia/agentsam-ide/surface/workspace-editor.css';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
const renderIDEWorkspaceMarkdown = (content:string) => <Markdown remarkPlugins={[remarkGfm]}>{content}</Markdown>;
import { useWorkStore } from '@/lib/work/store';
import { isAuthorizedHostProject, projectNeedsConnection } from '@/lib/work/workspace-restore';
import { createRuntimeIDEWorkspace } from '@/lib/work/ide-workspace';
import { discoverLocalRuntime } from '@/lib/work/workspace-fs';
import { createProjectArtifactWorkspace } from '@/lib/work/project-artifact-workspace';
import type { FileWorkspace, WorkspaceFile } from '@inneranimalmedia/agentsam-ide/workspace';
import { browserFsaAvailable, chooseBrowserFsaIDEWorkspace, restoreBrowserFsaIDEWorkspace, reconnectBrowserFsaIDEWorkspace, type BrowserFsaRestore } from '@/lib/work/browser-fsa-workspace';
import { useCurrentUserState } from '@/lib/auth/use-current-user';
import { WorkspaceGate } from '@/components/workbench/workspace-gate';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { RemoteFilesSource } from '@/components/workbench/remote-files-source';
import { terminalSessionDisplayTitles, useTerminalSessionStore } from '@/lib/work/terminal-sessions';
import { TerminalPane } from '@/components/workbench/deferred-surfaces';
import { IconAction } from '@/components/ui/icon-action';
import type { SideTab } from '@inneranimalmedia/agentsam-local-shared';
import { createChatFileWorkspace } from '@/lib/work/chat-file-workspace';
import { createArchiveWorkspace, isArchiveFile } from '@/lib/work/archive';
import { readChatAttachment, type ChatAttachmentReference } from '@/lib/content/chat-images';

const descriptions: Record<IDEFileSourceId, string> = {
  local: 'Native local workspace — direct machine access through AgentSam; Docker is optional',
  'browser-folder': 'Browser folder — browser-managed file access, separate from the native machine runtime',
  github: 'GitHub — requires an authorized repository connection',
  r2: 'Cloudflare R2 — requires an account-scoped storage binding',
  drive: 'Google Drive — requires OAuth and an authorized folder',
  container: 'Cloudflare Container filesystem — a provider-specific container mount, not the generic sandbox mode',
  docker: 'Docker container filesystem — optional local isolation provider; not required for local machine access',
};

const EMPTY_FILES_STAGE_TAB: Pick<SideTab, 'fileId' | 'attachedResource'> = { fileId: null, attachedResource: null };

export function FilesStage({ tab = EMPTY_FILES_STAGE_TAB, active = true, onRequestFocus, projectId, onProjectSelect, codeMode = false, editorStateKey, onNewWorkspaceTab, toolbarContextAddon, toolbarActionsAddon, explorerSide = 'left' }: {
  tab?: Pick<SideTab, 'fileId' | 'attachedResource'>;
  active?: boolean;
  onRequestFocus?: () => void;
  projectId?: string | null;
  onProjectSelect?: (id: string) => void;
  codeMode?: boolean;
  editorStateKey?: string;
  onNewWorkspaceTab?: () => void;
  toolbarContextAddon?: ReactNode;
  toolbarActionsAddon?: ReactNode;
  explorerSide?: 'left' | 'right';
}) {
  const project = useWorkStore(state => state.projects.find(item => item.id === (projectId === undefined ? state.activeProjectId : projectId)) ?? null);
  const [terminalOpen, setTerminalOpen] = useState(false);
  const [terminalSourceUnavailable, setTerminalSourceUnavailable] = useState(true);
  const canOpenTerminal = !terminalSourceUnavailable && project?.kind === 'filesystem'
    && isAuthorizedHostProject(project) && !tab.attachedResource;
  const focusRequested = useRef(false);

  useEffect(() => {
    if (!active) {
      focusRequested.current = false;
      return;
    }
    if (!focusRequested.current) {
      focusRequested.current = true;
      onRequestFocus?.();
    }
  }, [active, onRequestFocus]);

  function toggleWorkspaceTerminal(preferredSessionId?: string) {
    if (!terminalOpen) {
      const terminal = useTerminalSessionStore.getState();
      if (preferredSessionId) terminal.setActiveSession(preferredSessionId);
      else if (project?.workspaceRoot) {
        const existing = terminal.sessions.find(session =>
          session.cwd === project.workspaceRoot && session.cwdMode === 'project' && session.connectionId === 'runtime-auto');
        if (existing) terminal.setActiveSession(existing.id);
        else terminal.createSession({ cwd: project.workspaceRoot, cwdMode: 'project' });
      }
    }
    setTerminalOpen(open => !open);
  }

  return <section className="flex h-full min-h-0 min-w-0 flex-col bg-background" aria-label="Files workspace">
    <div className="min-h-0 flex-1">
      <FilesContent
        tab={tab}
        active={active}
        terminalOpen={terminalOpen}
        canOpenTerminal={canOpenTerminal}
        onToggleTerminal={toggleWorkspaceTerminal}
        onTerminalAvailabilityChange={setTerminalSourceUnavailable}
        projectId={projectId}
        onProjectSelect={onProjectSelect}
        codeMode={codeMode}
        editorStateKey={editorStateKey}
        onNewWorkspaceTab={onNewWorkspaceTab}
        toolbarContextAddon={toolbarContextAddon}
        toolbarActionsAddon={toolbarActionsAddon}
        explorerSide={explorerSide}
      />
    </div>
    {active && terminalOpen && (codeMode || canOpenTerminal) ? <section className="h-[36%] min-h-28 shrink-0 border-t border-border" aria-label="Workspace terminal">
      <TerminalPane variant="side" />
    </section> : null}
  </section>;
}


function FilesContent({ tab, active, terminalOpen, canOpenTerminal, onToggleTerminal, onTerminalAvailabilityChange, projectId, onProjectSelect, onSourceChange, codeMode = false, editorStateKey, onNewWorkspaceTab, toolbarContextAddon, toolbarActionsAddon, explorerSide = 'left' }: { tab: Pick<SideTab, 'fileId' | 'attachedResource'>; active: boolean; terminalOpen: boolean; canOpenTerminal: boolean; onToggleTerminal: (preferredSessionId?: string) => void; onTerminalAvailabilityChange: (unavailable: boolean) => void; projectId?: string | null; onProjectSelect?: (id: string) => void; onSourceChange?: (source: IDEFileSourceId) => void; codeMode?: boolean; editorStateKey?: string; onNewWorkspaceTab?: () => void; toolbarContextAddon?: ReactNode; toolbarActionsAddon?: ReactNode; explorerSide?: 'left' | 'right' }) {
  const project = useWorkStore(state => state.projects.find(item => item.id === (projectId === undefined ? state.activeProjectId : projectId)) ?? null);
  const { user, isPending: identityPending } = useCurrentUserState();
  const browserScope = !identityPending && user?.id ? user.id : '';
  const attachmentAccount = !identityPending ? (user?.accountId || user?.id || '') : '';
  const projects = useWorkStore(state => state.projects);
  const setActiveProject = useWorkStore(state => state.setActiveProject);
  const upsertFile = useWorkStore(state => state.upsertFile);
  const patchProject = useWorkStore(state => state.patchProject);
  const deleteProjectFile = useWorkStore(state => state.deleteFile);
  const selectProject = onProjectSelect ?? setActiveProject;
  const terminalSessions = useTerminalSessionStore(state => state.sessions);
  const displayTerminalTitles = useMemo(() => terminalSessionDisplayTitles(terminalSessions), [terminalSessions]);
  const activeTerminalSessionId = useTerminalSessionStore(state => state.activeSessionId);
  const setActiveTerminalSession = useTerminalSessionStore(state => state.setActiveSession);
  const createTerminalSession = useTerminalSessionStore(state => state.createSession);
  const projectFile = tab.fileId ? project?.files.find(file => file.id === tab.fileId) ?? null : null;
  const [connectOpen, setConnectOpen] = useState(false);
  const [runtimeProbeNonce, setRuntimeProbeNonce] = useState(0);
  const [runtimeProbe, setRuntimeProbe] = useState<Awaited<ReturnType<typeof discoverLocalRuntime>> | null>(null);
  const openRuntimeSettings = () => window.dispatchEvent(new CustomEvent('agentsam:navigate', { detail: { to: '/admin/settings/runtime' } }));
  const openTerminalSession = (id: string) => {
    if (terminalOpen) setActiveTerminalSession(id);
    else onToggleTerminal(id);
  };
  const createWorkspaceTerminal = () => {
    const id = createTerminalSession({
      cwd: project?.workspaceRoot || undefined,
      cwdMode: project?.workspaceRoot ? 'project' : undefined,
    });
    if (terminalOpen) setActiveTerminalSession(id);
    else onToggleTerminal(id);
  };
  const rememberedProjects = projects.filter(item => item.kind === 'filesystem' && (item.workspaceRoot || item.name));
  const sourceStorageKey = codeMode ? 'agentsam:code:ide:source' : 'agentsam:ide:source';
  const [source,setSource] = useState<IDEFileSourceId>(() => {
    if(typeof window==='undefined')return 'local';
    try {
      const saved=window.sessionStorage.getItem(sourceStorageKey);
      return (['local','browser-folder','github','r2','drive','container','docker'] as string[]).includes(saved||'')
        ? saved as IDEFileSourceId : 'local';
    } catch { return 'local'; }
  });
  // Files and Code remember independent sources; OAuth returns to the same
  // application surface without silently changing the other workspace.
  useEffect(()=>{try{window.sessionStorage.setItem(sourceStorageKey,source);}catch{}},[source,sourceStorageKey]);
  useEffect(()=>{onSourceChange?.(source);},[source,onSourceChange]);
  useEffect(()=>{if(tab.fileId){setSource('local');setBrowserWorkspace(null);setBrowserWorkspaceName('');}},[tab.fileId]);
  useEffect(()=>{
    if(tab.fileId && project && !projectFile) setSourceNotice('The selected project artifact is no longer in this project. Refresh the project files or reopen the output.');
  },[tab.fileId,project?.id,projectFile]);
  const [browserWorkspace,setBrowserWorkspace] = useState<FileWorkspace|null>(null);
  useEffect(() => { onTerminalAvailabilityChange(source !== 'local'); }, [source, onTerminalAvailabilityChange]);
  const [browserWorkspaceName,setBrowserWorkspaceName] = useState('');
  const [browserResumeHint,setBrowserResumeHint] = useState<BrowserFsaRestore|null>(null);
  const [browserWorkspaceKey,setBrowserWorkspaceKey] = useState('');
  const [browserFsaReady,setBrowserFsaReady] = useState(false);
  useEffect(()=>setBrowserFsaReady(!isPackagedDesktop()&&browserFsaAvailable()),[]);
  const [sourceNotice, setSourceNotice] = useState('');
  const [monacoReady,setMonacoReady]=useState(false);
  const [monacoFailure,setMonacoFailure]=useState('');
  useEffect(()=>{
    let live=true;
    if(!import.meta.env.SSR) {
      void import('./monaco-runtime').then(()=>{if(live)setMonacoReady(true);})
        .catch(error=>{if(live)setMonacoFailure(error instanceof Error?error.message:String(error));});
    }
    return ()=>{live=false;};
  },[]);
  const [palette,setPalette]=useState<AgentSamEditorPalette>(()=>fromCmsStudioTheme(getActiveStudioTheme()));
  useEffect(()=>subscribeToActiveStudioTheme(theme=>setPalette(fromCmsStudioTheme(theme))),[]);
  useEffect(() => {
    if (!project || project.kind !== 'filesystem' || !project.workspaceRoot) { setRuntimeProbe(null); return; }
    let live = true;
    setRuntimeProbe(null);
    void discoverLocalRuntime(project.runtimeBaseUrl, project.workspaceRoot).then(result => {
      if (!live) return;
      setRuntimeProbe(result);
      if (result.ok && (project.runtimeBaseUrl !== result.baseUrl || project.runtimeCapability !== result.capability || project.workspaceId !== result.workspace_id)) {
        patchProject(project.id, { runtimeBaseUrl: result.baseUrl, runtimeCapability: result.capability, workspaceId: result.workspace_id });
      }
    }).catch(error => {
      if (live) setRuntimeProbe({ ok: false, error: error instanceof Error ? error.message : String(error) });
    });
    return () => { live = false; };
  }, [project?.id, project?.kind, project?.runtimeBaseUrl, project?.workspaceRoot, runtimeProbeNonce]);
  const ready = Boolean(project && isAuthorizedHostProject(project) && runtimeProbe?.ok);
  // Browser permissions are device-local and user-scoped. Query on mount; prompt only
  // when the user clicks Reconnect, never in an effect or across account changes.
  useEffect(()=>{
    setBrowserWorkspace(null);setBrowserWorkspaceName('');setBrowserResumeHint(null);
  },[browserScope]);
  useEffect(()=>{
    if(!browserFsaReady||!browserScope)return;
    let active=true;
    void restoreBrowserFsaIDEWorkspace(browserScope).then(restored=>{
      if(!active||!restored)return;
      if(restored.workspace){
        setBrowserWorkspace(restored.workspace);setBrowserWorkspaceName(restored.name);
        setBrowserWorkspaceKey(crypto.randomUUID());
        setBrowserResumeHint(null);
        if ((!project || project.kind !== 'filesystem') && source === 'local') setSource('browser-folder');
      }else setBrowserResumeHint(restored);
    }).catch(()=>{});
    return ()=>{active=false;};
  },[browserFsaReady,browserScope,project?.id,project?.kind,source]);
  // A successful connection closes the opt-in connect dialog.
  useEffect(()=>{ if(ready) setConnectOpen(false); },[ready,project?.id]);
  const runtimeProbeBaseUrl = runtimeProbe && runtimeProbe.ok ? runtimeProbe.baseUrl : undefined;
  const runtimeProbeCapability = runtimeProbe && runtimeProbe.ok ? runtimeProbe.capability : undefined;
  const runtimeWorkspace = useMemo(() => {
    if (!project || !ready || !runtimeProbeBaseUrl || !runtimeProbeCapability) return null;
    return createRuntimeIDEWorkspace(runtimeProbeBaseUrl, runtimeProbeCapability, project.workspaceRoot || "");
  }, [project?.id, runtimeProbeBaseUrl, runtimeProbeCapability, ready]);
  const workspace = useMemo(() => runtimeWorkspace && project
    ? createProjectArtifactWorkspace(runtimeWorkspace, project.files)
    : runtimeWorkspace,
  [runtimeWorkspace, project?.id, project?.files]);
  const lsp = useMemo(()=>{
    if(!project || project.kind!=='filesystem' || !ready || !project.workspaceRoot)return undefined;
    const workspaceRootUri=workspaceRootFileUri(project.workspaceRoot);
    if(isPackagedDesktop())return {transport:new NativeLspTransport(project.workspaceRoot),workspaceRootUri};
    if(runtimeProbeBaseUrl && runtimeProbeCapability && runtimeProbe?.lsp === true)
      return {transport:new HttpLspTransport(runtimeProbeBaseUrl,runtimeProbeCapability),workspaceRootUri};
    return undefined;
  },[project?.id,project?.kind,project?.workspaceRoot,runtimeProbeBaseUrl,runtimeProbeCapability,runtimeProbe?.lsp,ready]);
  const sources = useMemo<IDEFileSource[]>(() => ([
    { id:'local', label:'Local machine', state: ready ? 'connected' : 'disconnected', detail:descriptions.local },
    { id:'browser-folder', label:'Browser folder', state: browserWorkspace ? 'connected' : 'disconnected', detail:descriptions['browser-folder'] },
    { id:'github', label:'GitHub', state:'disconnected', detail:descriptions.github },
    { id:'r2', label:'Cloudflare R2', state:'disconnected', detail:descriptions.r2 },
    { id:'drive', label:'Google Drive', state:'disconnected', detail:descriptions.drive },
    { id:'container', label:'Cloudflare container', state:'disconnected', detail:descriptions.container },
    { id:'docker', label:'Docker', state:'disconnected', detail:descriptions.docker },
  ]), [project?.kind, ready, browserWorkspace]);

  const localSources: AgentSamFilesystemSource[] = sources.map(item => {
    if (item.id === 'local') return {
      ...item, workspace, workspaceId: project?.workspaceId || project?.id,
      workspaceLabel: project?.name, context: {root: project?.workspaceRoot || undefined},
      reconnect: () => setConnectOpen(true), manageConnection: openRuntimeSettings,
    };
    if (item.id === 'browser-folder') return {
      ...item, workspace: browserWorkspace, workspaceId: browserWorkspaceKey || 'browser-folder',
      workspaceLabel: browserWorkspaceName || 'Browser folder',
      connect: () => void openBrowserFolder(), reconnect: () => void reconnectBrowserFolder(),
    };
    return item;
  });
  const publishFilesystemContext = (context: AgentSamFilesystemContext) => {
    if (active) window.dispatchEvent(new CustomEvent('agentsam:filesystem-context', {detail:context}));
  };
  const mirrorSavedFile = (file: WorkspaceFile) => {
    if (!project) return;
    const existing = project.files.find(item => item.path === file.path);
    upsertFile(project.id, {
      id: existing?.id ?? crypto.randomUUID(),
      path: file.path,
      language: file.language || 'text',
      content: file.content,
      updatedAt: Date.now(),
      kind: existing?.kind ?? 'code',
      origin: existing?.origin ?? 'editor',
      title: existing?.title,
    });
  };
  const mirrorRenamedFile = (from: string, to: string) => {
    if (!project) return;
    patchProject(project.id, current => ({
      ...current,
      files: current.files.map(file => file.path === from ? { ...file, path: to, updatedAt: Date.now() } : file),
    }));
  };
  const mirrorDeletedFile = (path: string) => {
    if (!project) return;
    const existing = project.files.find(file => file.path === path);
    if (existing) deleteProjectFile(project.id, existing.id);
  };
  const sourceLabel = source === 'local' ? 'Local machine' : source === 'browser-folder' ? 'Browser folder' : source === 'github' ? 'GitHub'
    : source === 'r2' ? 'Cloudflare R2' : source === 'drive' ? 'Google Drive'
    : source === 'container' ? 'Cloudflare Container' : 'Docker container';
  const toolbarContext = <div className="work-files-context">
    {toolbarContextAddon}
    <select aria-label="File source" value={source} onChange={event => setSource(event.target.value as IDEFileSourceId)}>
      <option value="local">Local machine</option><option value="browser-folder">Browser folder</option><option value="github">GitHub</option><option value="r2">Cloudflare R2</option>
      <option value="drive">Google Drive</option><option value="container">Cloudflare Container filesystem</option><option value="docker">Docker container filesystem</option>
    </select>
    {source === 'local' && project ? <>
      {!codeMode ? <>
        <select aria-label="Project workspace" title="Project workspace" value={project.id}
          onChange={event => { setSource('local'); setBrowserWorkspace(null); setBrowserWorkspaceName(''); setSourceNotice(''); selectProject(event.target.value); }}>
          {projects.filter(isAuthorizedHostProject).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <span className="work-files-context-pill" title={project.workspaceRoot || 'Authorized local runtime'}><Monitor size={13}/><span>Local runtime</span></span>
        <span className="work-files-context-pill" title="Current Git branch"><GitBranch size={13}/><span>{project.git.branch || 'main'}</span></span>
      </> : null}
    </> : source !== 'local' ? <span className="work-files-context-pill">{sourceLabel}</span> : null}
  </div>;
  const terminalControls = (
    <div className="work-files-terminal-control flex items-center gap-0.5">
      <IconAction type="button" variant="ghost"
        label={terminalOpen ? 'Hide workspace terminal' : 'Show workspace terminal'}
        hint="Open the terminal for this workspace"
        aria-expanded={terminalOpen} onClick={() => onToggleTerminal()}>
        <TerminalIcon className="size-4"/>
      </IconAction>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconAction type="button" variant="ghost" label="Terminal sessions"
            hint="Switch sessions, create a terminal, or connect the runtime">
            <ChevronDown className="size-3.5"/>
          </IconAction>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-64">
          <DropdownMenuItem onSelect={() => onToggleTerminal()}>
            <TerminalIcon className="size-3.5"/>
            {terminalOpen ? 'Hide terminal panel' : 'Open terminal panel'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={createWorkspaceTerminal}>
            <Plus className="size-3.5"/>
            New terminal
          </DropdownMenuItem>
          <div className="border-t border-border px-3 pb-1 pt-2 text-[11px] text-muted-foreground">Sessions</div>
          {terminalSessions.map(session => (
            <DropdownMenuItem key={session.id} onSelect={() => openTerminalSession(session.id)}>
              <span className="min-w-0 flex-1 truncate">{displayTerminalTitles.get(session.id) || session.title}</span>
              <span className="ml-2 shrink-0 text-[10px] text-muted-foreground">{session.state}</span>
              {session.id === activeTerminalSessionId ? <span className="ml-1 text-[10px] text-primary">Active</span> : null}
            </DropdownMenuItem>
          ))}
          {codeMode ? <DropdownMenuItem onSelect={openRuntimeSettings}>
            <Monitor className="size-3.5"/>
            Runtime &amp; host settings
          </DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
  const toolbarActions = <div className="work-files-toolbar-actions">
    {toolbarActionsAddon}
    {codeMode || (source === 'local' && canOpenTerminal) ? terminalControls : null}
  </div>;
  const attachmentWorkspace = useMemo(() =>
    tab.attachedResource && attachmentAccount
      ? createChatFileWorkspace(tab.attachedResource,attachmentAccount)
      : null,
    [tab.attachedResource?.source,tab.attachedResource?.name,tab.attachedResource?.size,
      tab.attachedResource?.mimeType,tab.attachedResource?.kind,attachmentAccount]);
  const archiveRef = tab.attachedResource && isArchiveFile(tab.attachedResource.name, tab.attachedResource.mimeType) ? tab.attachedResource : null;
  const [archiveState, setArchiveState] = useState<{ key: string; workspace?: FileWorkspace; error?: string } | null>(null);
  const archiveKey = archiveRef ? [archiveRef.name, archiveRef.size, attachmentAccount].join(':') : '';
  useEffect(() => {
    if (!archiveRef || !attachmentAccount) { setArchiveState(null); return; }
    let cancelled = false;
    setArchiveState(null);
    void (async () => {
      try {
        const bytes = new Uint8Array(await (await readChatAttachment(archiveRef as ChatAttachmentReference, attachmentAccount)).arrayBuffer());
        if (!cancelled) setArchiveState({ key: archiveKey, workspace: createArchiveWorkspace(bytes) });
      } catch (error) {
        if (!cancelled) setArchiveState({ key: archiveKey, error: error instanceof Error ? error.message : 'This archive could not be opened.' });
      }
    })();
    return () => { cancelled = true; };
  }, [archiveKey]);

  async function openBrowserFolder() {
    setSourceNotice('');
    if(!browserScope){setSourceNotice('Sign in before connecting a browser folder.');return;}
    try {
      const result=await chooseBrowserFsaIDEWorkspace(browserScope);
      setBrowserWorkspace(result.workspace);
      setBrowserWorkspaceName(result.name);
      setBrowserResumeHint(null);
      setBrowserWorkspaceKey(crypto.randomUUID());
      setSource('browser-folder');
      setConnectOpen(false);
    } catch(error) {
      if(error instanceof Error && error.name==='AbortError')return;
      setSourceNotice(error instanceof Error?error.message:String(error));
    }
  }

  async function reconnectBrowserFolder(){
    if(!browserScope)return;
    setSourceNotice('');
    try{
      const result=await reconnectBrowserFsaIDEWorkspace(browserScope,browserResumeHint?.handle||null);
      setBrowserWorkspace(result.workspace);setBrowserWorkspaceName(result.name);
      setBrowserResumeHint(null);setBrowserWorkspaceKey(crypto.randomUUID());
      setSource('browser-folder');
    }catch(error){setSourceNotice(error instanceof Error?error.message:String(error));}
  }

  if (tab.attachedResource) {
    if (!attachmentWorkspace) return <p role="status" className="p-4 text-sm">Sign in to open this attachment.</p>;
    if (archiveRef) {
      if (archiveState?.error) return <p role="status" className="p-4 text-sm">{archiveState.error}</p>;
      if (!archiveState?.workspace || archiveState.key !== archiveKey) return <p role="status" className="p-4 text-sm">Opening {archiveRef.name}…</p>;
      return <AgentSamFilesystem
        sources={[{id:'local',label:'Archive',state:'connected',workspace:archiveState.workspace,workspaceId:'zip:'+archiveKey,workspaceLabel:archiveRef.name}]}
        sourceId="local" onSourceSelect={setSource}
        initialFilePath={archiveRef.entry} renderMarkdown={renderIDEWorkspaceMarkdown}
        toolbarContext={<span className="work-files-context-pill">Archive · {archiveRef.name}</span>}
        editorStateKey={editorStateKey} onNewTab={onNewWorkspaceTab} explorerSide={explorerSide}
        palette={palette} hideSourceRail onContextChange={publishFilesystemContext}/>;
    }
    const { workspace:chatWorkspace, path } = attachmentWorkspace;
    return <AgentSamFilesystem
      sources={[{id:'local',label:'Conversation file',state:'connected',
        workspace:chatWorkspace,workspaceId:'chat:'+(tab.attachedResource.source.type==='blob'?tab.attachedResource.source.blobId:tab.attachedResource.source.attachmentId),workspaceLabel:tab.attachedResource.name}]}
      sourceId="local" onSourceSelect={setSource}
      initialFilePath={path} renderMarkdown={renderIDEWorkspaceMarkdown}
      toolbarContext={<span className="work-files-context-pill">Conversation attachment · {tab.attachedResource.name}</span>}
      editorStateKey={editorStateKey} onNewTab={onNewWorkspaceTab} explorerSide={explorerSide}
      palette={palette} hideSourceRail onContextChange={publishFilesystemContext}/>;
  }
  if (source === 'browser-folder' && !browserWorkspace) return <AgentSamFilesystem
    sources={localSources} sourceId="browser-folder" onSourceSelect={setSource}
    hideSourceRail explorerSide={explorerSide} editorStateKey={editorStateKey} onNewTab={onNewWorkspaceTab} palette={palette} error={browserResumeHint ? 'Reconnect the previously selected browser folder to restore access.' : undefined}
    setup={<button type="button" className="rounded-md border border-border px-3 py-2 text-sm" onClick={()=>void (browserResumeHint ? reconnectBrowserFolder() : openBrowserFolder())}>
      {browserResumeHint ? 'Reconnect browser folder' : 'Choose browser folder'}
    </button>} />;

  if(source!=='local' && source!=='browser-folder')return <section className="work-files-stage flex h-full min-h-0 min-w-0 flex-col" data-surface={codeMode ? 'code' : undefined} aria-label="Connected file source">
    <div className="min-h-0 flex-1"><RemoteFilesSource active={active} source={source} onSelect={setSource}
      palette={palette} hostConnected={Boolean(project?.kind==='filesystem'&&ready)}
      toolbarContext={toolbarContext} toolbarActions={toolbarActions} hideSourceRail
      editorStateKey={editorStateKey} onNewTab={onNewWorkspaceTab} explorerSide={explorerSide} /></div>
  </section>;
  const connectDialog = <Dialog open={active && connectOpen} onOpenChange={setConnectOpen}>
    <DialogContent>
      <DialogTitle className="sr-only">Connect a project</DialogTitle>
      <DialogDescription className="sr-only">Connect an authorized project or open a folder.</DialogDescription>
      <WorkspaceGate project={project} force application="code" onProjectSelect={selectProject} onOpenBrowserFolder={browserFsaReady?openBrowserFolder:undefined} />
    </DialogContent>
  </Dialog>;
  if(source === 'browser-folder' && browserWorkspace) return <section className="work-files-stage flex h-full min-h-0 min-w-0 flex-col" data-surface={codeMode ? 'code' : undefined} aria-label="Authorized browser folder IDE">
    <div className="min-h-0 flex-1">
      {monacoFailure?<p role="alert" className="p-4 text-sm text-destructive">Monaco unavailable: {monacoFailure}</p>
        :!monacoReady?<p role="status" className="p-4 text-xs text-muted-foreground">Initializing Monaco…</p>
        :<AgentSamFilesystem renderMarkdown={renderIDEWorkspaceMarkdown}
            sources={localSources} sourceId="browser-folder" onSourceSelect={setSource}
            initialFilePath={projectFile?.path}
            toolbarContext={<span className="work-files-context-pill" title="Limited browser folder compatibility"><span>Browser folder · {browserWorkspaceName}</span></span>}
            editorStateKey={editorStateKey} onNewTab={onNewWorkspaceTab} explorerSide={explorerSide}
            toolbarActions={toolbarActions}
            palette={palette} hideSourceRail showHostModes onContextChange={publishFilesystemContext}/>}
    </div>
    {connectDialog}
  </section>;
  // Disconnected Files remains a file-source surface, not a nested New Tab dashboard.
  if (!project || projectNeedsConnection(project) || !ready)
    return <div className="work-files-stage flex h-full min-h-0 min-w-0 flex-col items-center justify-center gap-3" data-surface={codeMode ? 'code' : undefined} aria-label="Files">
      {sourceNotice?<p role="status" className="px-4 text-center text-xs text-muted-foreground">{sourceNotice}</p>:null}
      {browserFsaReady?<IconAction type="button" variant="ghost" label="Open folder" onClick={()=>void openBrowserFolder()}><Plus className="size-5"/></IconAction>:null}
    </div>;

  if (!workspace) return <p role="alert">No authorized workspace is available.</p>;
  if (monacoFailure) return <p role="alert" className="p-4 text-sm text-destructive">IDE runtime unavailable: {monacoFailure}</p>;
  if (!monacoReady) return <p role="status" className="p-4 text-sm text-muted-foreground">Initializing Monaco and language workers…</p>;
  return <section className="work-files-stage flex h-full min-h-0 min-w-0 flex-col" data-surface={codeMode ? 'code' : undefined} aria-label="AgentSam Code workspace">
    {sourceNotice ? <div role="status" className="border-b border-border px-3 py-2 text-xs text-muted-foreground">{sourceNotice}
      <button type="button" className="ml-3 underline" onClick={()=>setSourceNotice('')}>Dismiss</button></div> : null}
    <div className="min-h-0 flex-1">
      <AgentSamFilesystem renderMarkdown={renderIDEWorkspaceMarkdown}
        sources={localSources} sourceId="local" onSourceSelect={setSource}
        initialFilePath={projectFile?.path}
        toolbarContext={toolbarContext} toolbarActions={toolbarActions} hideSourceRail explorerSide={explorerSide}
        editorStateKey={editorStateKey} onNewTab={onNewWorkspaceTab}
        onFileSaved={mirrorSavedFile} onFileRenamed={mirrorRenamedFile} onFileDeleted={mirrorDeletedFile}
        palette={palette} lsp={lsp} showHostModes onContextChange={publishFilesystemContext}/>
    </div>
    {connectDialog}
  </section>;
}
