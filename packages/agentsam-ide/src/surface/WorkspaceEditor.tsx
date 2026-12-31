import { WorkspaceSourceRail, type IDEFileSource, type IDEFileSourceId } from './WorkspaceSourceRail.js';
import { AlertCircle, ArrowLeft, Camera, Check, Code2, Columns2, Command, Copy, Eye, ExternalLink, File, FileAudio, FileCode2, FileImage, FileText, FileVideo, Files, FolderPlus, GitBranch, History, Link2, LoaderCircle, MoreHorizontal, Package, Plus, RefreshCw, Save, SaveAll, Search, Trash2, Type, X } from 'lucide-react';
import { isMarkdownPath, isHtmlPath } from '../workspace/media.js';
import { WorkspaceTreeView } from './WorkspaceTreeView.js';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AgentSamMonacoEditor, AgentSamMonacoDiffEditor, type AgentSamEditorPalette, type AgentSamMonacoEditorProps } from '../monaco/editor.js';
import { WorkspaceSaveQueue, type SaveStatus } from '../workspace/save-queue.js';
import { createWorkspaceTextFile } from '../workspace/file-creation.js';
import { languageIdFromPath } from '../monaco/model.js';
import { visibleWorkspaceTree, workspaceParents } from '../workspace/tree.js';
import { DEFAULT_EDITOR_APPEARANCE, EDITOR_FONTS, normalizeEditorAppearance, type EditorAppearance, type EditorFontId } from './editor-appearance.js';
import { assertWorkspaceFile, normalizeWorkspacePath, type FileWorkspace, type WorkspaceDiagnostic, type WorkspaceEntry, type WorkspaceFile, type WorkspaceRevision, type WorkspaceSearchHit, type WorkspacePreview, type WorkspaceGitStatus, type WorkspaceGitDiff } from '../workspace/files.js';

export type WorkspaceEditorProps = {
  workspace: FileWorkspace;
  workspaceId: string;
  /** Stable per-project/per-Code-session key for restoring open files and navigation. */
  editorStateKey?: string;
  /** In Code, the primary + action creates an independent workspace session. */
  onNewTab?: () => void;
  /** Place the project explorer on the requested side of Monaco. */
  explorerSide?: 'left' | 'right';
  label: string;
  palette?: AgentSamEditorPalette;
  /** Authenticated LSP transport belongs to the host, not the IDE. */
  lsp?: AgentSamMonacoEditorProps['lsp'];
  onNavigate?: AgentSamMonacoEditorProps['onNavigate'];
  onApplyWorkspaceEdit?: AgentSamMonacoEditorProps['onApplyWorkspaceEdit'];
  sources?: IDEFileSource[];
  sourceId?: IDEFileSourceId;
  onSourceSelect?: (source: IDEFileSourceId) => void;
  showHostModes?: boolean;
  /** Connections and provisioning are owned by the embedding host, not Monaco. */
  onReconnect?: () => void;
  onConnectionSettings?: () => void;
  /** Host-owned source context for the agent; never includes OAuth credentials. */
  onActiveFileChange?: (file: {path:string;version:string}|null) => void;
  /** Host-selected file to open on this existing IDE surface. */
  initialFilePath?: string;
  /** Preserve unsaved untitled buffers across host source changes. */
  initialUntitledDrafts?: UntitledEditorDraft[];
  onUntitledDraftsChange?: (drafts: UntitledEditorDraft[]) => void;
  /** A host-owned reconnect / account picker, rendered without leaving Monaco. */
  connectionPanel?: ReactNode;
  /** A connected source may still have an account/root selector. */
  sourceSettingsPanel?: ReactNode;
  /** Optional host context rendered inside the single IDE toolbar. */
  toolbarContext?: ReactNode;
  /** Optional host actions rendered alongside the editor actions. */
  toolbarActions?: ReactNode;
  /** Hide the provider rail when the embedding workspace owns source selection. */
  hideSourceRail?: boolean;
  /** Host mirrors successful saves into its project/artifact index. */
  onFileSaved?: (file: WorkspaceFile) => void;
  onFileRenamed?: (from: string, to: string) => void;
  onFileDeleted?: (path: string) => void;
  /** Host-owned full Markdown renderer; avoids bundling an untrusted parser into the portable IDE. */
  renderMarkdown?: (content:string) => ReactNode;
  onExit?: () => void;
  agent?: { label: string; propose(input: {path: string; content: string; version: string}): Promise<{content: string; explanation: string}> };
};
export type UntitledEditorDraft = {
  path: string;
  displayName: string;
  value: string;
  language?: string;
  targetDirectory?: string;
};
type Tab = WorkspaceFile & { untitled?: boolean; targetDirectory?: string; value: string; status: SaveStatus; diagnostics: WorkspaceDiagnostic[]; editorDiagnostics: WorkspaceDiagnostic[]; error?: string; preview?: WorkspacePreview };
type Panel = 'Explorer' | 'Search' | 'Timeline' | 'Problems' | 'Changes' | 'Snapshot' | 'References' | 'Dependencies';

export function WorkspaceEditor({workspace, workspaceId, editorStateKey, onNewTab, explorerSide = 'right', label, palette, onExit, agent, lsp, onNavigate, onApplyWorkspaceEdit, sources, sourceId = 'local', onSourceSelect, showHostModes = false, renderMarkdown, onReconnect, onConnectionSettings, onActiveFileChange, initialFilePath, initialUntitledDrafts, onUntitledDraftsChange, connectionPanel, sourceSettingsPanel, toolbarContext, toolbarActions, hideSourceRail = false, onFileSaved, onFileRenamed, onFileDeleted}: WorkspaceEditorProps) {
  const editorRoot = useRef<HTMLDivElement>(null);
  const [tree,setTree]=useState<WorkspaceEntry[]>([]);
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const [tabs,setTabs]=useState<Tab[]>(()=>(initialUntitledDrafts||[]).map(draft=>({
    path:draft.path,displayName:draft.displayName,content:draft.value,value:draft.value,
    version:'untitled',language:draft.language||'plaintext',status:'modified',untitled:true,
    targetDirectory:draft.targetDirectory,diagnostics:[],editorDiagnostics:[],
  })));
  const [active,setActive]=useState(()=>initialUntitledDrafts?.[0]?.path||'');
  const [panel,setPanel]=useState<Panel>('Explorer');
  const [query,setQuery]=useState('');
  const [treeFilter,setTreeFilter]=useState('');
  const [hits,setHits]=useState<WorkspaceSearchHit[]>([]);
  const [history,setHistory]=useState<WorkspaceRevision[]>([]);
  const [modal,setModal]=useState<'folder'|'rename'|'saveAs'|null>(null);
  const [renameTargetPath,setRenameTargetPath]=useState('');
  const [dialogError,setDialogError]=useState('');
  const [savingDraft,setSavingDraft]=useState(false);
  const [confirmation,setConfirmation]=useState<{kind:'delete'|'restore'|'overwrite'|'close';revision?:WorkspaceRevision;path?:string}|null>(null);
  const draftCounter=useRef(initialUntitledDrafts?.length||0);
  const [pathInput,setPathInput]=useState('');
  const [paletteMode,setPaletteMode]=useState<'file'|'command'|null>(null);
  const [paletteQuery,setPaletteQuery]=useState('');
  const [paletteSelection,setPaletteSelection]=useState(0);
  const [contextMenu,setContextMenu]=useState<{path:string;x:number;y:number}|null>(null);
  const [split,setSplit]=useState(false);
  const [previewOnly,setPreviewOnly]=useState(false);
  const [appearance,setAppearance]=useState<EditorAppearance>(DEFAULT_EDITOR_APPEARANCE);
  const [appearanceReady,setAppearanceReady]=useState(false);
  const [appearanceOpen,setAppearanceOpen]=useState(false);
  const [sourceSettingsOpen,setSourceSettingsOpen]=useState(false);
  const [cursor,setCursor]=useState({line:1,column:1});
  const [message,setMessage]=useState('');
  const [openingPath,setOpeningPath]=useState('');
  const [openError,setOpenError]=useState<{path:string;message:string}|null>(null);
  const [treeError,setTreeError]=useState('');
  const [treeLoading,setTreeLoading]=useState(true);
  const [problemsOpen,setProblemsOpen]=useState(false);
  const [revealRequest,setRevealRequest]=useState<{path:string;line:number;column:number;requestId:number}|null>(null);
  const [sidebarWidth,setSidebarWidth]=useState(235);
  const [explorerOpen,setExplorerOpen]=useState(true);
  const [compactPane,setCompactPane]=useState<'files'|'editor'>(()=>initialFilePath||initialUntitledDrafts?.length?'editor':'files');
  const [mobileFilesView,setMobileFilesView]=useState<'modified'|'all'>('modified');
  const [mobileChangesLoading,setMobileChangesLoading]=useState(false);
  const [mobileChangesError,setMobileChangesError]=useState('');
  const [workspaceStateRestored,setWorkspaceStateRestored]=useState(false);
  const persistenceKey=workspace.documentScope
    ? `agentsam-ide:workspace-state:v2:${JSON.stringify([editorStateKey||'',workspace.documentScope])}`
    : `agentsam-ide:workspace-state:v1:${editorStateKey||workspaceId}`;
  const labelPath=useCallback((path:string)=>workspace.displayPath?.(path)||path,[workspace]);
  const [actionsOpen,setActionsOpen]=useState(false);
  const [splitPercent,setSplitPercent]=useState(50);
  const [changeEntries,setChangeEntries]=useState<import('../workspace/files.js').WorkspaceChange[]>([]);
  const [gitStatus,setGitStatus]=useState<WorkspaceGitStatus|null>(null);
  const [changesError,setChangesError]=useState('');
  const [selectedDiffPath,setSelectedDiffPath]=useState('');
  const [selectedDiff,setSelectedDiff]=useState<WorkspaceGitDiff|null>(null);
  const [diffLoading,setDiffLoading]=useState(false);
  const [diffError,setDiffError]=useState('');
  const [diffSideBySide,setDiffSideBySide]=useState(()=>typeof window==='undefined'||window.innerWidth>720);
  useEffect(()=>{
    const media=window.matchMedia('(max-width: 720px)');
    const sync=()=>setDiffSideBySide(!media.matches);
    sync();
    media.addEventListener('change',sync);
    return()=>media.removeEventListener('change',sync);
  },[]);
  const diffRequest=useRef(0);
  const selectedDiffPathRef=useRef('');
  selectedDiffPathRef.current=selectedDiffPath;
  const refreshChangesRef=useRef<()=>Promise<void>>(async()=>{});
  const [snapshot,setSnapshot]=useState<import('../workspace/files.js').WorkspaceSnapshot|null>(null);
  const [modeLoading,setModeLoading]=useState(false);
  const [theirs,setTheirs]=useState<string|null>(null);
  const [proposal,setProposal]=useState<{path:string;content:string;explanation:string}|null>(null);
  const [agentBusy,setAgentBusy]=useState(false);
  const latestTabs=useRef(tabs);latestTabs.current=tabs;
  const latestActive=useRef(active);latestActive.current=active;
  const current=tabs.find(tab=>tab.path===active);
  useEffect(()=>{
    onUntitledDraftsChange?.(tabs.filter(tab=>tab.untitled).map(tab=>({
      path:tab.path,displayName:tab.displayName||'Untitled',
      value:tab.value,language:tab.language,targetDirectory:tab.targetDirectory,
    })));
  },[tabs,onUntitledDraftsChange]);
  const menuEntry=contextMenu?tree.find(entry=>entry.path===contextMenu.path):null;
  const menuTab=menuEntry?tabs.find(tab=>tab.path===menuEntry.path):undefined;
  const visibleTree=useMemo(()=>visibleWorkspaceTree(tree,expanded),[tree,expanded]);
  const filteredTree=useMemo(()=>{
    const needle=treeFilter.trim().toLowerCase();
    if(!needle)return visibleTree;
    const matches=tree.filter(entry=>labelPath(entry.path).toLowerCase().includes(needle));
    const keep=new Set<string>();
    for(const entry of matches){keep.add(entry.path);for(const parent of workspaceParents(entry.path))keep.add(parent);}
    return tree.filter(entry=>keep.has(entry.path));
  },[tree,visibleTree,treeFilter,labelPath]);
  const loadedFolders=useRef<Set<string>>(new Set());
  const expandedRef=useRef(expanded);expandedRef.current=expanded;
  const readonly=workspace.configuration?.readonly===true;
  const operations=workspace.configuration?.capabilities;
  const canCreate=!readonly&&operations?.create!==false;
  const canRename=!readonly&&operations?.rename!==false;
  const canDelete=!readonly&&operations?.delete!==false;
  const canSearch=operations?.search!==false;
  const canHistory=operations?.history===true;
  const canChanges=Boolean(workspace.changes)&&operations?.changes!==false;
  const canSnapshot=Boolean(workspace.snapshot)&&operations?.snapshot===true;
  const mobileModifiedEntries=useMemo(()=>{
    const byPath=new Map(changeEntries.map(entry=>[entry.path,entry] as const));
    for(const tab of tabs){
      if(!tab.untitled&&tab.status!=='saved'&&!byPath.has(tab.path)){
        byPath.set(tab.path,{path:tab.path,status:tab.status==='conflict'?'conflict':'modified'});
      }
    }
    const needle=treeFilter.trim().toLowerCase();
    return [...byPath.values()].filter(entry=>!needle||labelPath(entry.path).toLowerCase().includes(needle))
      .sort((a,b)=>a.path.localeCompare(b.path));
  },[changeEntries,tabs,treeFilter,labelPath]);
  const createUntitled=(parent='')=>{
    if(!canCreate){setMessage('This workspace is read-only.');return;}
    const number=++draftCounter.current;
    const path='__agentsam_untitled__/'+crypto.randomUUID();
    const tab:Tab={
      path,displayName:'Untitled-'+number,content:'',value:'',version:'untitled',
      language:'plaintext',status:'modified',untitled:true,targetDirectory:parent,
      diagnostics:[],editorDiagnostics:[],
    };
    setTabs(previous=>[...previous,tab]);
    setActive(path);
    setCompactPane('editor');
    setPanel('Explorer');
    setPreviewOnly(false);
    setMessage('');
  };
  const toggleFolder=async(path:string)=>{
    if(expanded.has(path)){
      setExpanded(prev=>{const next=new Set(prev);next.delete(path);return next;});return;
    }
    if(!loadedFolders.current.has(path)){
      try{
        const children=await workspace.list(path);
        // The host is the authority for children. Lazy source providers do not
        // need to fetch every folder's contents just to display the root.
        setTree(prev=>[...new Map([...prev,...children].map(item=>[item.path,item])).values()]);
        loadedFolders.current.add(path);
      }catch(error){setMessage(error instanceof Error?error.message:String(error));return;}
    }
    setExpanded(prev=>new Set([...prev,path]));
  };
  useEffect(()=>{
    try { setAppearance(normalizeEditorAppearance(JSON.parse(localStorage.getItem('agentsam-ide:editor-appearance-v1')||'null'))); }
    catch { setAppearance(DEFAULT_EDITOR_APPEARANCE); }
    setAppearanceReady(true);
  },[]);
  useEffect(()=>{
    if(!appearanceReady)return;
    try { localStorage.setItem('agentsam-ide:editor-appearance-v1',JSON.stringify(appearance)); }catch { /* Private browsing may prevent local UI preferences. */ }
  },[appearance,appearanceReady]);
  const updateAppearance=(change:Partial<EditorAppearance>)=>setAppearance(prev=>normalizeEditorAppearance({...prev,...change}));

  const queue=useMemo(()=>new WorkspaceSaveQueue({
    debounceMs:900,
    manualSave: workspace.configuration?.manualSave,
    write: async (path,content,version,overwrite)=>{
      const result=await workspace.write(path,content,version,{overwrite});
      if(!result.ok && result.diagnostics?.length){
        setTabs(prev=>prev.map(tab=>tab.path===path?{...tab,diagnostics:result.diagnostics||[]}:tab));
        setProblemsOpen(true);
      }
      return result.ok?{ok:true as const,version:result.file.version}:{ok:false as const,error:result.message,code:result.code};
    },
    onStatus:(path,status,error)=>{
      setTabs(prev=>prev.map(tab=>tab.path===path?{...tab,status,error}:tab));
      if(error)setMessage(error);
    },
    onCommitted:(path,text,result)=>{
      setTabs(prev=>prev.map(tab=>tab.path===path?{...tab,version:result.version}:tab));
      onFileSaved?.({path,content:text,version:result.version,language:languageIdFromPath(path)});
      if(workspace.changes)void refreshChangesRef.current().catch(()=>undefined);
    },
  }),[workspace,onFileSaved]);

  const refresh=useCallback(async()=>{
    setTreeLoading(true);
    loadedFolders.current.clear();
    try{
      const merged=new Map((await workspace.list()).map(entry=>[entry.path,entry]));
      for(const folder of [...expandedRef.current].slice(-120)){
        if(!folder)continue;
        try{
          const children=await workspace.list(folder);
          for(const entry of children)merged.set(entry.path,entry);
          loadedFolders.current.add(folder);
        }catch{/* A folder may have been removed since it was expanded. */}
      }
      setTree([...merged.values()]);
      setTreeError('');setMessage('');
    }catch(e){const reason=e instanceof Error?e.message:String(e);setTree([]);setTreeError(reason);setMessage(reason);}
    finally{setTreeLoading(false);}
  },[workspace]);
  const open=useCallback(async(path:string)=>{
    setOpeningPath(path);setOpenError(null);
    const parents=workspaceParents(path);
    const revealParents=async()=>{
      for(const parent of parents){
        if(loadedFolders.current.has(parent))continue;
        const children=await workspace.list(parent);
        setTree(prev=>[...new Map([...prev,...children].map(entry=>[entry.path,entry])).values()]);
        loadedFolders.current.add(parent);
      }
      setExpanded(prev=>new Set([...prev,...parents]));
    };
    // A provider's authorized locator is independent of tree population.
    // Reveal lazily; a failed/slow listing must not block direct file access.
    if(workspace.documentScope)void revealParents().catch(()=>{});
    else try{await revealParents();}catch(error){
      const reason=error instanceof Error?error.message:String(error);
      setOpenError({path,message:reason});setMessage(reason);setOpeningPath('');
      return;
    }
    if(latestTabs.current.some(tab=>tab.path===path)){setActive(path);setCompactPane('editor');setOpeningPath('');return;}
    try{
      if (workspace.preview) {
        const preview=await workspace.preview(path);
        if(preview) {
          const asset:Tab={path,displayName:preview.displayName,content:'',value:'',version:preview.version||'media-preview',readonly:true,
            status:'saved',diagnostics:[],editorDiagnostics:[],preview};
          setTabs(prev=>prev.some(tab=>tab.path===path)?prev:[...prev,asset]);
          setActive(path);setCompactPane('editor');setMessage('');setOpeningPath('');return;
        }
      }
      const file=assertWorkspaceFile(await workspace.read(path),workspace);
      queue.acceptDiskVersion(file.path,file.version);
      setTabs(prev=>prev.some(tab=>tab.path===file.path)?prev:[...prev,{...file,value:file.content,status:'saved',diagnostics:[],editorDiagnostics:[]}]);
      setActive(file.path);setCompactPane('editor');setMessage('');setOpeningPath('');
    }catch(e){const reason=e instanceof Error?e.message:String(e);setOpenError({path,message:reason});setMessage(reason);setOpeningPath('');}
  },[queue,workspace]);

  const refreshRef=useRef(refresh);
  const openRef=useRef(open);
  const toggleFolderRef=useRef(toggleFolder);
  refreshRef.current=refresh;
  openRef.current=open;
  toggleFolderRef.current=toggleFolder;

  useEffect(()=>{
    let cancelled=false;
    setWorkspaceStateRestored(false);
    loadedFolders.current.clear();
    void (async()=>{
      await refreshRef.current();
      if(cancelled)return;
      let saved: Record<string, unknown>|null=null;
      try{saved=JSON.parse(localStorage.getItem(persistenceKey)||'null') as Record<string, unknown>|null;}catch{}
      if(saved){
        if(typeof saved.explorerOpen==='boolean')setExplorerOpen(saved.explorerOpen);
        if(typeof saved.sidebarWidth==='number'&&Number.isFinite(saved.sidebarWidth))setSidebarWidth(Math.max(150,Math.min(520,saved.sidebarWidth)));
        if(saved.panel==='Explorer'||saved.panel==='Search'||saved.panel==='Timeline'||saved.panel==='Problems'||saved.panel==='Changes'||saved.panel==='Snapshot'||saved.panel==='References'||saved.panel==='Dependencies')setPanel(saved.panel);
        if(saved.compactPane==='files'||saved.compactPane==='editor')setCompactPane(saved.compactPane);
        const drafts=Array.isArray(saved.untitledDrafts)?saved.untitledDrafts.filter((draft):draft is UntitledEditorDraft=>Boolean(draft&&typeof draft==='object'&&typeof (draft as UntitledEditorDraft).path==='string'&&typeof (draft as UntitledEditorDraft).value==='string')):[];
        if(drafts.length){
          const restoredDrafts:Tab[]=drafts.map(draft=>({path:draft.path,displayName:draft.displayName,content:draft.value,value:draft.value,version:'untitled',language:draft.language||'plaintext',status:'modified',untitled:true,targetDirectory:draft.targetDirectory,diagnostics:[],editorDiagnostics:[]}));
          setTabs(restoredDrafts);
          setActive(restoredDrafts[0]?.path||'');
          onUntitledDraftsChange?.(drafts);
        }else{
          setTabs((initialUntitledDrafts||[]).map(draft=>({path:draft.path,displayName:draft.displayName,content:draft.value,value:draft.value,version:'untitled',language:draft.language||'plaintext',status:'modified',untitled:true,targetDirectory:draft.targetDirectory,diagnostics:[],editorDiagnostics:[]})));
          setActive(initialUntitledDrafts?.[0]?.path||'');
        }
        const folders=Array.isArray(saved.expandedFolders)?saved.expandedFolders.filter((folder):folder is string=>typeof folder==='string').slice(0,120):[];
        for(const folder of folders){if(cancelled)return;try{await toggleFolderRef.current(folder);}catch{}}
        const openPaths=Array.isArray(saved.openPaths)?saved.openPaths.filter((filePath):filePath is string=>typeof filePath==='string').slice(0,32):[];
        for(const filePath of openPaths){if(cancelled)return;await openRef.current(filePath);}
        if(typeof saved.activePath==='string'&&(openPaths.includes(saved.activePath)||drafts.some(draft=>draft.path===saved.activePath)))setActive(saved.activePath);
      }else if(initialFilePath){
        await openRef.current(initialFilePath);
      }
      if(!cancelled)setWorkspaceStateRestored(true);
    })();
    return()=>{cancelled=true;};
  },[persistenceKey]);

  useEffect(()=>{
    if(!workspaceStateRestored)return;
    const state={
      openPaths:tabs.filter(tab=>!tab.untitled&&!tab.preview).map(tab=>tab.path).slice(-32),
      activePath:active,
      expandedFolders:[...expanded].slice(-120),
      explorerOpen,
      sidebarWidth,
      panel,
      compactPane,
      untitledDrafts:tabs.filter(tab=>tab.untitled).map(tab=>({path:tab.path,displayName:tab.displayName,value:tab.value,language:tab.language,targetDirectory:tab.targetDirectory})),
    };
    try{localStorage.setItem(persistenceKey,JSON.stringify(state));}catch{}
  },[workspaceStateRestored,persistenceKey,tabs,active,expanded,explorerOpen,sidebarWidth,panel,compactPane]);

  useEffect(() => {
    if (workspaceStateRestored && initialFilePath) void open(initialFilePath);
  }, [workspaceStateRestored, initialFilePath, open]);

  useEffect(()=>()=>{
    for(const tab of latestTabs.current){
      if(!tab.untitled&&tab.status!=='saved')void queue.flush(tab.path).catch(()=>undefined);
    }
  },[queue]);

  const edit=(path:string,value:string)=>{
    const tab=latestTabs.current.find(item=>item.path===path);
    if(!tab||tab.readonly||(readonly&&!tab.untitled))return;
    setTabs(prev=>prev.map(item=>item.path===path?{...item,value,status:item.untitled?'modified':item.status}:item));
    if(!tab.untitled)queue.edit(path,value);
  };
  const save=useCallback(async(path:string,force=false)=>{
    const tab=latestTabs.current.find(item=>item.path===path);
    if(!tab||tab.readonly)return;
    if(tab.untitled){
      setPathInput(tab.targetDirectory?tab.targetDirectory+'/':'');
      setDialogError('');
      setModal('saveAs');
      return;
    }
    if(readonly)return;
    if(workspace.validate){
      try{
        const diagnostics=await workspace.validate(path,tab.value);
        setTabs(prev=>prev.map(item=>item.path===path?{...item,diagnostics}:item));
        if(diagnostics.some(d=>d.severity==='error'&&d.blocksSave)){
          setPanel('Problems');setProblemsOpen(true);setMessage('Resolve the blocking problems before saving.');return;
        }
      }catch(e){setMessage(e instanceof Error?e.message:String(e));return;}
    }
    await queue.flush(path,force);
  },[queue,workspace]);

  useEffect(()=>{
    const handle=(event:BeforeUnloadEvent)=>{
      if(latestTabs.current.some(tab=>tab.status!=='saved')){
        event.preventDefault();event.returnValue='';
      }
    };
    window.addEventListener('beforeunload',handle);
    return()=>window.removeEventListener('beforeunload',handle);
  },[]);

  useEffect(()=>{
    const keydown=(e:KeyboardEvent)=>{
      if (!(e.metaKey || e.ctrlKey) || !editorRoot.current?.contains(document.activeElement)) return;
      const k=e.key.toLowerCase();
      if(k==='s'){e.preventDefault();if(latestActive.current)void save(latestActive.current);}
      if(k==='n'&&!e.shiftKey){e.preventDefault();(onNewTab??createUntitled)();}
      if(k==='p'){e.preventDefault();setPaletteMode(e.shiftKey?'command':'file');setPaletteQuery('');}
      if(k==='f'&&e.shiftKey){e.preventDefault();setPanel('Search');}
    };
    window.addEventListener('keydown',keydown);
    return()=>window.removeEventListener('keydown',keydown);
  },[save]);

  useEffect(()=>()=>{latestTabs.current.forEach(tab=>tab.preview?.release?.());},[]);
  const closeTab=useCallback((path:string,discardDirty=false)=>{
    const tab=latestTabs.current.find(item=>item.path===path);
    if(!tab)return;
    if(tab.status==='saving'&&!discardDirty){setMessage('This file is still saving. Wait for the save to finish before closing it.');return;}
    if(tab.status!=='saved'&&!discardDirty){setConfirmation({kind:'close',path});return;}
    if(tab.status!=='saved'&&!tab.untitled){
      const version=queue.version(path)||tab.version;
      if(version)queue.discardDraft(path,version);
    }
    tab.preview?.release?.();
    const remaining=latestTabs.current.filter(item=>item.path!==path);
    setTabs(prev=>prev.filter(item=>item.path!==path));
    if(latestActive.current===path)setActive(remaining.at(-1)?.path||'');
    setMessage('');
  },[queue]);
  const saveAndClose=useCallback(async(path:string)=>{
    const tab=latestTabs.current.find(item=>item.path===path);
    if(!tab)return;
    if(tab.untitled){setConfirmation(null);await save(path);return;}
    await save(path);
    if(queue.status(path)==='saved')closeTab(path,true);
  },[closeTab,queue,save]);
  const saveAll=useCallback(async()=>{
    const pending=latestTabs.current.filter(tab=>!tab.untitled&&!tab.readonly&&tab.status!=='saved');
    if(!pending.length){setMessage('All open files are saved.');return;}
    for(const tab of pending)await save(tab.path);
    const failed=pending.filter(tab=>queue.status(tab.path)!=='saved');
    setMessage(failed.length?failed.length+' file'+(failed.length===1?' needs':'s need')+' attention. Review the file status before continuing.':'Saved '+pending.length+' file'+(pending.length===1?'':'s')+'.');
  },[queue,save]);
  const copyPath=useCallback(async(path:string)=>{
    try{
      if(!navigator.clipboard?.writeText)throw new Error('Clipboard access is unavailable.');
      await navigator.clipboard.writeText(workspace.providerPath?.(path)||path);
      setMessage('Copied file locator.');
    }catch{setMessage('Could not copy the file locator. Check clipboard permission or reopen the file.');}
  },[workspace]);
  useEffect(()=>{
    if(!actionsOpen)return;
    const closeOnEscape=(event:KeyboardEvent)=>{if(event.key==='Escape'){event.preventDefault();setActionsOpen(false);}};
    window.addEventListener('keydown',closeOnEscape);
    return()=>window.removeEventListener('keydown',closeOnEscape);
  },[actionsOpen]);
  useEffect(()=>{
    const handleWorkspaceShortcuts=(event:KeyboardEvent)=>{
      if(!(event.metaKey||event.ctrlKey)||!editorRoot.current?.contains(document.activeElement))return;
      const key=event.key.toLowerCase();
      if(key==='w'&&!event.shiftKey){event.preventDefault();if(latestActive.current)closeTab(latestActive.current);}
      if(key==='s'&&event.shiftKey){event.preventDefault();void saveAll();}
    };
    window.addEventListener('keydown',handleWorkspaceShortcuts);
    return()=>window.removeEventListener('keydown',handleWorkspaceShortcuts);
  },[closeTab,saveAll]);
  const reload=async()=>{
    if(!current||current.untitled)return;
    try{
      const file=assertWorkspaceFile(await workspace.read(current.path),workspace);
      queue.discardDraft(current.path,file.version);
      setTabs(prev=>prev.map(t=>t.path===file.path?{...file,value:file.content,status:'saved',diagnostics:[],editorDiagnostics:[]}:t));
      setTheirs(null);setMessage('Loaded the saved version.');
    }catch(e){setMessage(String(e));}
  };
  const find=async()=>{setPanel('Search');try{setHits(await workspace.search(query));}catch(e){setMessage(String(e));}};
  const showHistory=async()=>{
    if(!current)return;setPanel('Timeline');
    try{setHistory(await workspace.history(current.path));}catch(e){setMessage(String(e));}
  };
  const restore=async(rev:WorkspaceRevision)=>{
    if(!current||current.untitled)return;
    try{
      const result=await workspace.restore(current.path,rev.id,current.version);
      if(!result.ok){setMessage(result.message);return;}
      queue.discardDraft(current.path,result.file.version);
      setTabs(prev=>prev.map(t=>t.path===current.path?{...result.file,value:result.file.content,status:'saved',diagnostics:[],editorDiagnostics:[]}:t));
      onFileSaved?.(result.file);
      setMessage('Revision restored.');setHistory(await workspace.history(current.path));
    }catch(e){setMessage(String(e));}
  };
  const create=async()=>{
    setDialogError('');
    if(modal==='saveAs'){
      const draft=latestTabs.current.find(item=>item.path===latestActive.current);
      if(!draft?.untitled){setModal(null);return;}
      setSavingDraft(true);
      try{
        const saved=await createWorkspaceTextFile(workspace,pathInput,draft.value);
        const originalPath=draft.path;
        queue.acceptDiskVersion(saved.path,saved.version);
        setTabs(prev=>prev.map(item=>item.path===originalPath?
          {...saved,value:saved.content,status:'saved',diagnostics:[],editorDiagnostics:[],
            language:saved.language||languageIdFromPath(saved.path),untitled:false} : item));
        setActive(saved.path);
        setExpanded(prev=>new Set([...prev,...workspaceParents(saved.path)]));
        setModal(null);
        setPathInput('');
        setMessage('File created and saved: '+saved.path);
        onFileSaved?.(saved);
        await refresh();
      }catch(error){
        // Never discard the untitled buffer when a provider denies or fails a write.
        setDialogError(error instanceof Error?error.message:String(error));
      }finally{setSavingDraft(false);}
      return;
    }
    if(readonly||(modal==='rename'?!canRename:!canCreate)){
      setDialogError('This filesystem source does not support that operation.');return;
    }
    try{
      const path=normalizeWorkspacePath(pathInput,modal==='folder'?'folder':'file');
      if(modal==='rename'){
        const sourcePath=renameTargetPath||(current&&!current.untitled?current.path:'');
        if(!sourcePath)throw Error('Choose a file to rename.');
        const sourceTab=latestTabs.current.find(item=>item.path===sourcePath);
        if(sourceTab&&sourceTab.status!=='saved')throw Error('Save before renaming.');
        const moved=await workspace.rename(sourcePath,path);
        onFileRenamed?.(sourcePath,path);
        if(sourceTab)closeTab(sourcePath);
        setRenameTargetPath('');
        setModal(null);setPathInput('');
        await refresh();
        await open(moved.path||path);
        return;
      }
      if(modal==='folder')await workspace.create(path,'folder');
      setModal(null);setPathInput('');await refresh();
    }catch(error){setDialogError(error instanceof Error?error.message:String(error));}
  };
  const remove=async(path=current?.path)=>{
    if(!canDelete||!path)return;
    const targetTab=latestTabs.current.find(tab=>tab.path===path);
    if(targetTab&&(targetTab.untitled||targetTab.status!=='saved'))return;
    try{
      let version=targetTab?.version;
      if(!version){
        const preview=await workspace.preview?.(path);
        if(preview){version=preview.version;preview.release?.();}
        if(!version)version=(await workspace.read(path)).version;
      }
      if(!version)throw Error('The file source did not provide a version for safe deletion.');
      await workspace.delete(path,version);
      onFileDeleted?.(path);
      if(targetTab)closeTab(path);
      await refresh();
    }catch(error){setMessage(error instanceof Error?error.message:String(error));}
  };
  const ask=async()=>{
    if(!current||!agent||agentBusy)return;
    setAgentBusy(true);
    try{setProposal({path:current.path,...await agent.propose({path:current.path,content:current.value,version:current.version})});}
    catch(e){setMessage(String(e));}
    finally{setAgentBusy(false);}
  };
  const refreshChanges=useCallback(async()=>{
    if(!workspace.gitStatus&&!workspace.changes)throw new Error('This workspace has no authorized Git change provider.');
    setChangesError('');
    const status=workspace.gitStatus?await workspace.gitStatus():null;
    const entries=status?.files??await workspace.changes!();
    setGitStatus(status);
    setChangeEntries(entries);
    const selected=selectedDiffPathRef.current;
    if(selected){
      if(!entries.some(entry=>entry.path===selected)){
        selectedDiffPathRef.current='';setSelectedDiffPath('');setSelectedDiff(null);setCompactPane('files');setDiffError('This file no longer has changes in the selected Git comparison.');
      }else if(workspace.gitDiff){
        try{const diff=await workspace.gitDiff(selected);if(selectedDiffPathRef.current===selected){setSelectedDiff(diff);setDiffError('');}}
        catch(error){if(selectedDiffPathRef.current===selected)setDiffError(error instanceof Error?error.message:String(error));}
      }
    }
  },[workspace]);
  refreshChangesRef.current=refreshChanges;
  const openDiff=useCallback(async(path:string)=>{
    const request=++diffRequest.current;
    setPanel('Changes');setExplorerOpen(true);
    selectedDiffPathRef.current=path;setSelectedDiffPath(path);setSelectedDiff(null);setDiffError('');setDiffLoading(true);setCompactPane('editor');
    try{
      if(!workspace.gitDiff)throw new Error('This source reports Git changes but does not provide file diffs.');
      const result=await workspace.gitDiff(path);
      if(request===diffRequest.current)setSelectedDiff(result);
    }catch(error){if(request===diffRequest.current)setDiffError(error instanceof Error?error.message:String(error));}
    finally{if(request===diffRequest.current)setDiffLoading(false);}
  },[workspace]);
  const showChanges=async()=>{
    setPanel('Changes');setCompactPane('files');setExplorerOpen(true);
    selectedDiffPathRef.current='';setSelectedDiffPath('');setSelectedDiff(null);setDiffError('');
    if(!workspace.changes&&!workspace.gitStatus){setChangesError('Changes are unavailable: this workspace has no authorized Git/diff provider.');return;}
    setModeLoading(true);
    try{await refreshChanges();setMessage('');}
    catch(error){setChangesError(error instanceof Error?error.message:String(error));}
    finally{setModeLoading(false);}
  };
  useEffect(()=>{
    const changesVisible=panel==='Changes';
    const mobileModifiedVisible=panel==='Explorer'&&compactPane==='files'&&mobileFilesView==='modified';
    if((!changesVisible&&!mobileModifiedVisible)||!canChanges)return;
    let live=true,busy=false;
    const sync=()=>{
      if(!live||busy||document.visibilityState==='hidden')return;
      busy=true;
      if(mobileModifiedVisible){setMobileChangesLoading(true);setMobileChangesError('');}
      void refreshChangesRef.current().catch(error=>{
        if(live){
          const message=error instanceof Error?error.message:String(error);
          setChangesError(message);
          if(mobileModifiedVisible)setMobileChangesError(message);
        }
      }).finally(()=>{busy=false;if(live&&mobileModifiedVisible)setMobileChangesLoading(false);});
    };
    sync();
    const timer=window.setInterval(sync,5000);
    const onFocus=()=>sync();
    const onVisibility=()=>{if(document.visibilityState==='visible')sync();};
    window.addEventListener('focus',onFocus);
    document.addEventListener('visibilitychange',onVisibility);
    return()=>{live=false;window.clearInterval(timer);window.removeEventListener('focus',onFocus);document.removeEventListener('visibilitychange',onVisibility);};
  },[panel,compactPane,mobileFilesView,canChanges,workspace]);
  const showSnapshot=async()=>{
    setPanel('Snapshot');
    if(!workspace.snapshot){setMessage('Merkle snapshots are unavailable until a trusted workspace snapshot provider is connected.');return;}
    setModeLoading(true);
    try{const result=await workspace.snapshot();if(!result.rootHash)throw new Error('Host returned a snapshot without a root hash.');setSnapshot(result);setMessage('');}
    catch(e){setMessage(e instanceof Error?e.message:String(e));}
    finally{setModeLoading(false);}
  };
  const commands=[
    {name:'Save',run:()=>current&&void save(current.path)},
    {name:'Save all',run:()=>void saveAll()},
    {name:'Close tab',run:()=>current&&closeTab(current.path)},
    {name:'New file',run:()=>createUntitled()},
    ...(canCreate?[{name:'New folder',run:()=>{setModal('folder');setPathInput('');setDialogError('');}}]:[]),
    ...(canSearch?[{name:'Find in files',run:()=>setPanel('Search')}]:[]),
    ...(canHistory?[{name:'Timeline',run:()=>void showHistory()}]:[]),
    {name:'Refresh',run:()=>void refresh()},
    ...(showHostModes&&canChanges?[{name:'Changes',run:()=>void showChanges()}]:[]),
    ...(showHostModes&&canSnapshot?[{name:'Merkle snapshot',run:()=>void showSnapshot()}]:[]),
    {name:'Editor appearance',run:()=>setAppearanceOpen(true)},
    {name:'Split editor',run:()=>setSplit(!split)},
    {name:'Toggle explorer',run:()=>setExplorerOpen(value=>!value)},
  ];
  const paletteEntries=paletteMode==='file'
    ? tree.filter(entry=>entry.kind==='file'&&labelPath(entry.path).toLowerCase().includes(paletteQuery.toLowerCase()))
      .map(entry=>({name:labelPath(entry.path),run:()=>void open(entry.path)}))
    : commands.filter(command=>command.name.toLowerCase().includes(paletteQuery.toLowerCase()));
  const runPaletteEntry=(index:number)=>{
    const item=paletteEntries[index];
    if(!item)return;
    setPaletteMode(null);
    setPaletteSelection(0);
    item.run();
  };
  const tabIcon=(tab:Tab)=>tab.preview?.kind==='image'?FileImage:tab.preview?.kind==='video'?FileVideo:tab.preview?.kind==='audio'?FileAudio:tab.preview?.kind==='pdf'||tab.language==='markdown'?FileText:tab.language&&tab.language!=='plaintext'?FileCode2:File;
  const rendered=(tab:Tab)=><AgentSamMonacoEditor document={{workspaceId,path:!tab.untitled&&workspace.providerPath?workspace.providerPath(tab.path):tab.path,text:tab.value,languageId:tab.language}}
    onChange={value=>edit(tab.path,value)} onSave={()=>save(tab.path)} palette={palette} readOnly={Boolean((readonly&&!tab.untitled)||tab.readonly)}
    onEditorReady={editor=>{if(tab.untitled)editor.focus();}}
    onDiagnostics={markers=>setTabs(prev=>prev.map(item=>item.path===tab.path?{...item,editorDiagnostics:markers.map(marker=>({
      path:tab.path,message:marker.message,severity:marker.severity>=8?'error':marker.severity>=4?'warning':'info',
      line:marker.startLineNumber,column:marker.startColumn,
    }))}:item))}
    revealPosition={revealRequest?.path===tab.path?revealRequest:undefined}
    savedVersion={tab.version} lsp={lsp} onNavigate={onNavigate} onApplyWorkspaceEdit={onApplyWorkspaceEdit} onSelectionChange={s=>setCursor({line:s.startLine,column:s.startColumn})}
    options={{fontFamily:EDITOR_FONTS.find(font=>font.id===appearance.fontId)!.family,fontSize:appearance.fontSize,
      minimap:{enabled:appearance.minimap},wordWrap:appearance.wordWrap?'on':'off'}} height="100%"/>;
  const previewed=(tab:Tab)=>{
    if(tab.preview){
      const preview=tab.preview;
      return <div className="asi-media-preview">
        {preview.kind==='image'?<img src={preview.url} alt={labelPath(tab.path)} />:null}
        {preview.kind==='video'?<video src={preview.url} controls preload="metadata" />:null}
        {preview.kind==='audio'?<audio src={preview.url} controls preload="metadata" />:null}
        {preview.kind==='pdf'?<iframe src={preview.url} title={labelPath(tab.path)} />:null}
        {preview.kind==='binary'?<div className="asi-binary-preview">
          <div className="asi-binary-preview__glyph" aria-hidden="true">▤</div>
          <strong>Binary file</strong>
          <span>{labelPath(tab.path)}</span>
          <span>{preview.contentType||'application/octet-stream'}{preview.size!=null?` · ${Math.ceil(preview.size/1024)} KB`:''}</span>
          <a href={preview.url} download={tab.displayName||labelPath(tab.path).split('/').pop()||'download'}>Download original</a>
        </div>:null}
      </div>;
    }
    if(isMarkdownPath(tab.displayName||labelPath(tab.path)))return <article className="asi-document-preview">{renderMarkdown?renderMarkdown(tab.value):<pre>{tab.value}</pre>}</article>;
    if(isHtmlPath(tab.displayName||labelPath(tab.path)))return <iframe className="asi-html-preview" title={labelPath(tab.path)+' preview'} sandbox="" srcDoc={tab.value}/>;
    return rendered(tab);
  };
  // Host validators and Monaco/LSP markers are authoritative; never invent CLI errors.
  useEffect(()=>{
    if(!workspace.validate||!current||current.preview||current.untitled)return;
    const path=current.path;
    const content=current.value;
    let live=true;
    const timeout=setTimeout(()=>{
      void workspace.validate!(path,content).then(diagnostics=>{
        if(live)setTabs(prev=>prev.map(tab=>tab.path===path&&tab.value===content?{...tab,diagnostics}:tab));
      }).catch(()=>{ /* A disconnected validator is not a fabricated problem. */ });
    },650);
    return ()=>{live=false;clearTimeout(timeout);};
  },[workspace,current?.path,current?.value]);
  const availablePanels:Panel[]=['Explorer',...(canSearch?['Search' as const]:[]),...(canHistory?['Timeline' as const]:[]),'Problems',
    ...(showHostModes&&canChanges?['Changes' as const]:[]),
    ...(showHostModes&&canSnapshot?['Snapshot' as const]:[]),...(workspace.configuration?.references?.length?['References' as const]:[]),...(workspace.configuration?.dependencies?.length?['Dependencies' as const]:[])];
  const problems=tabs.flatMap(tab=>[...tab.diagnostics,...tab.editorDiagnostics].map(item=>({...item,path:tab.path})));
  const goToProblem=(problem:WorkspaceDiagnostic)=>{
    setRevealRequest(previous=>({path:problem.path,line:problem.line||1,column:problem.column||1,requestId:(previous?.requestId||0)+1}));
    void open(problem.path);
    setPanel('Problems');
  };
  useEffect(() => {
    onActiveFileChange?.(current && (!current.untitled||!workspace.documentScope) ? {path:workspace.providerPath?.(current.path)||current.path,version:current.version} : null);
  }, [onActiveFileChange, current?.path, current?.version, current?.untitled, workspace]);
  const dirty=current&&current.status!=='saved';
  const canSplitCurrent=Boolean(current&&(current.preview||isMarkdownPath(current.displayName||labelPath(current.path))||isHtmlPath(current.displayName||labelPath(current.path))));
  const effectiveSplit=split&&canSplitCurrent;
  return <div ref={editorRoot} className="asi-ide" data-compact-pane={compactPane} data-has-file={Boolean(current)} data-explorer-side={explorerSide}>
    <header className="asi-toolbar" data-compact-pane={compactPane} data-has-context={Boolean(toolbarContext)} data-actions-open={actionsOpen}>
      <div className="asi-toolbar-identity"><strong title={label}>{label}</strong></div>
      {toolbarContext ? <div className="asi-toolbar-context">{toolbarContext}</div> : null}
      <nav aria-label="Editor actions">
        <button className="asi-compact-switch" type="button" aria-label="Show files" aria-pressed={compactPane==='files'} onClick={()=>{setPanel('Explorer');setCompactPane('files');setExplorerOpen(true);}}><Files size={16}/><span>Files</span></button>
        <button className="asi-compact-switch" type="button" aria-label="Show editor" aria-pressed={compactPane==='editor'} onClick={()=>setCompactPane('editor')}><Code2 size={16}/><span>Editor</span></button>
        <button className="asi-action-primary" type="button" disabled={!onNewTab&&!canCreate} aria-label={onNewTab?'New workspace tab':'New file'} title={onNewTab?'New workspace tab':'New file (⌘N / Ctrl+N)'} onClick={onNewTab??(()=>createUntitled())}><Plus size={15}/><span>{onNewTab?'New tab':'New file'}</span></button>
        <button className="asi-wide-only asi-explorer-toggle" type="button"
          aria-label={explorerOpen?'Collapse file tree':'Expand file tree'}
          title={explorerOpen?'Collapse file tree':'Expand file tree'} aria-pressed={explorerOpen}
          aria-controls="workspace-explorer" onClick={()=>setExplorerOpen(value=>!value)}><Files size={16}/></button>
        {toolbarActions ? <div className="asi-toolbar-actions">{toolbarActions}</div> : null}
        {canChanges ? <button className="asi-show-changes" type="button" onClick={()=>void showChanges()}><GitBranch size={14}/><span>Show changes</span></button> : null}
        <button className="asi-wide-only" type="button" aria-label="Open file" title="Open file (⌘P)" onClick={()=>setPaletteMode('file')}><Search size={16}/></button>
        <button type="button" className="asi-action-overflow" aria-label="More editor actions" title="More editor actions"
          aria-expanded={actionsOpen} aria-controls="asi-workspace-actions"
          onClick={()=>setActionsOpen(value=>!value)}><MoreHorizontal size={18}/></button>
        <button className="asi-save-action" type="button"
          aria-label={current?.status==='saved'?'All changes saved':current?.status==='saving'?'Saving file':current?.status==='error'?'Retry saving file':'Save file'}
          title={current?.status==='saved'?'All changes saved':current?.status==='saving'?'Saving…':'Save (⌘S / Ctrl+S)'}
          disabled={!current||current.readonly||(readonly&&!current.untitled)||current.status==='saved'||current.status==='saving'||current.status==='conflict'}
          onClick={()=>current&&void save(current.path)}>
          {current?.status==='saved'?<Check size={14}/>:current?.status==='saving'?<LoaderCircle className="asi-spin" size={14}/>:<Save size={14}/>}
          <span>{current?.status==='saving'?'Saving…':current?.status==='saved'?'Saved':current?.status==='error'?'Retry':'Save'}</span>
        </button>
      </nav>
    </header>
    {actionsOpen&&<>
      <button type="button" tabIndex={-1} className="asi-actions-dismiss" aria-label="Dismiss editor actions" onClick={()=>setActionsOpen(false)}/>
      <div id="asi-workspace-actions" className="asi-extra-actions" role="menu" aria-label="Workspace actions"
        onKeyDown={event=>{
          if(event.key==='Escape'){event.preventDefault();setActionsOpen(false);return;}
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){
            const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
            if(!items.length)return;
            event.preventDefault();
            const currentIndex=items.indexOf(document.activeElement as HTMLButtonElement);
            const direction=event.key==='ArrowDown'?1:-1;
            const nextIndex=currentIndex<0?(direction>0?0:items.length-1):(currentIndex+direction+items.length)%items.length;
            items[nextIndex]?.focus();
          }
        }}>
        <div className="asi-menu-heading">Workspace</div>
        <button className="asi-menu-action" role="menuitem" autoFocus type="button" onClick={()=>{setPaletteMode('file');setPaletteQuery('');setActionsOpen(false);}}>
          <Search size={16}/><span>Open file</span><kbd>⌘ P</kbd>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button" onClick={()=>{setPaletteMode('command');setPaletteQuery('');setActionsOpen(false);}}>
          <Command size={16}/><span>Command palette</span><kbd>⌘ ⇧ P</kbd>
        </button>
        <div className="asi-menu-separator"/>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!tabs.some(tab=>!tab.untitled&&!tab.readonly&&tab.status!=='saved')}
          onClick={()=>{setActionsOpen(false);void saveAll();}}>
          <SaveAll size={16}/><span>Save all files</span>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!current||current.untitled||current.status!=='saved'}
          onClick={()=>{setActionsOpen(false);void reload();}}>
          <RefreshCw size={16}/><span>Reload from disk</span>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!current}
          onClick={()=>{if(current)void copyPath(current.path);setActionsOpen(false);}}>
          <Copy size={16}/><span>Copy file path</span>
        </button>
        <div className="asi-menu-separator"/>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!canSplitCurrent}
          title={canSplitCurrent?'Show source and preview side by side':'Split preview is available for Markdown, HTML and media files'}
          onClick={()=>{setSplit(!split);setPreviewOnly(false);setActionsOpen(false);}}>
          <Columns2 size={16}/><span>{effectiveSplit?'Close split preview':'Split preview'}</span>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!current||(!current.preview&&!isMarkdownPath(current.displayName||labelPath(current.path))&&!isHtmlPath(current.displayName||labelPath(current.path)))}
          onClick={()=>{setPreviewOnly(!previewOnly);setSplit(false);setCompactPane('editor');setActionsOpen(false);}}>
          <Eye size={16}/><span>{previewOnly?'Show source':'Preview file'}</span>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!current||!canHistory}
          onClick={()=>{void showHistory();setActionsOpen(false);}}>
          <History size={16}/><span>File history</span>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button"
          onClick={()=>{setAppearanceOpen(value=>!value);setActionsOpen(false);}}>
          <Type size={16}/><span>Editor appearance</span>
        </button>
        <button className="asi-menu-action" role="menuitem" type="button"
          onClick={()=>{setExplorerOpen(value=>!value);setActionsOpen(false);}}>
          <Files size={16}/><span>{explorerOpen?'Hide file explorer':'Show file explorer'}</span>
        </button>
        <div className="asi-menu-separator"/>
        <button className="asi-menu-action" role="menuitem" type="button" disabled={!current}
          onClick={()=>{if(current)closeTab(current.path);setActionsOpen(false);}}>
          <X size={16}/><span>Close current tab</span>
        </button>
        {onExit&&<button className="asi-menu-action" role="menuitem" type="button"
          onClick={()=>{if(tabs.some(tab=>tab.status!=='saved')){setMessage('Save all changes before exiting.');return;}setActionsOpen(false);onExit();}}>
          <ExternalLink size={16}/><span>Close workspace</span>
        </button>}
      </div>
    </>}
    {appearanceOpen&&<div className="asi-appearance-panel" role="group" aria-label="Editor appearance">
      <label>Font<select aria-label="Editor font" value={appearance.fontId}
        onChange={event=>updateAppearance({fontId:event.target.value as EditorFontId})}>
        {EDITOR_FONTS.map(font=><option key={font.id} value={font.id}>{font.label}</option>)}
      </select></label>
      <label>Size<input type="number" aria-label="Editor font size" min={11} max={24} step={1}
        value={appearance.fontSize} onChange={event=>updateAppearance({fontSize:Number(event.target.value)})}/></label>
      <label><input type="checkbox" checked={appearance.minimap}
        onChange={event=>updateAppearance({minimap:event.target.checked})}/>Minimap</label>
      <label><input type="checkbox" checked={appearance.wordWrap}
        onChange={event=>updateAppearance({wordWrap:event.target.checked})}/>Wrap lines</label>
      <button type="button" onClick={()=>setAppearanceOpen(false)}>Done</button>
    </div>}
    <div className={'asi-main'+(explorerOpen?'':' asi-explorer-collapsed')} data-compact-pane={compactPane}
      style={{'--asi-sidebar-width':sidebarWidth+'px'} as CSSProperties}>
      <aside id="workspace-explorer" className="asi-aside" aria-label="Editor sidebar">
        <div className="asi-mobile-files-head">
          <strong>{panel==='Explorer'?'Files':panel}</strong>
          {panel==='Changes'?<button type="button" aria-label="Back to files" onClick={()=>{setPanel('Explorer');setCompactPane('files');}}><ArrowLeft size={19}/></button>:<button type="button" aria-label="Close files" onClick={()=>setCompactPane('editor')}><X size={21}/></button>}
        </div>
        {panel==='Explorer'&&!connectionPanel ? <div className="asi-mobile-file-tabs" role="tablist" aria-label="File views">
          <button type="button" role="tab" aria-selected={mobileFilesView==='modified'} onClick={()=>{setMobileFilesView('modified');setTreeFilter('');}}>Modified {!mobileChangesLoading&&!mobileChangesError&&canChanges?<span>{mobileModifiedEntries.length}</span>:null}</button>
          <button type="button" role="tab" aria-selected={mobileFilesView==='all'} onClick={()=>{setMobileFilesView('all');setTreeFilter('');}}>All Files</button>
        </div> : null}
        {!hideSourceRail && sources?.length ? <WorkspaceSourceRail sources={sources} sourceId={sourceId} onSelect={onSourceSelect} /> : null}
        <nav className="asi-sidebar-nav" aria-label="Workspace views">{availablePanels.map(name=>{
          const Icon=name==='Explorer'?Files:name==='Search'?Search:name==='Timeline'?History:name==='Problems'?AlertCircle:name==='Changes'?GitBranch:name==='Snapshot'?Camera:name==='References'?Link2:Package;
          const activate=()=>name==='Timeline'?void showHistory():name==='Changes'?void showChanges():name==='Snapshot'?void showSnapshot():setPanel(name);
          return <button type="button" aria-label={name} title={name} aria-current={panel===name} key={name} onClick={activate}><Icon size={17} strokeWidth={1.8}/><span>{name}</span></button>;
        })}</nav>
        <div className="asi-side-content">
          {panel==='Explorer'&&connectionPanel&&!sourceSettingsOpen?<div className="asi-source-connect">{connectionPanel}</div>:null}
          {panel==='Explorer'&&!connectionPanel&&<>
            <div className="asi-side-header asi-desktop-side-header"><strong title={label}>{label}</strong><div>
              <button type="button" disabled={!canCreate} aria-label="New file" title="New file" onClick={()=>createUntitled()}><Plus size={15}/></button>
              <button type="button" disabled={!canCreate} aria-label="New folder" title="New folder" onClick={()=>{setModal('folder');setPathInput('');}}><FolderPlus size={15}/></button>
              <button type="button" aria-label="Refresh files" title="Refresh files" onClick={()=>void refresh()}><RefreshCw size={15}/></button>
            </div></div>
            {treeError&&<div className="asi-reconnect" role="alert"><strong>Files unavailable</strong><p>{treeError}</p><div>{onReconnect&&<button type="button" onClick={onReconnect}>Reconnect workspace</button>}{onConnectionSettings&&<button type="button" onClick={onConnectionSettings}>Runtime settings</button>}<button type="button" onClick={()=>void refresh()}>Retry files</button></div></div>}
            {sourceSettingsPanel&&<button className="asi-source-change" type="button" onClick={()=>setSourceSettingsOpen(true)}>Change source location</button>}
            <div className="asi-tree-pane" data-mobile-view={mobileFilesView}>
              <div className="asi-tree-desktop-filter"><label className="asi-tree-filter"><Search size={14} aria-hidden="true"/><input
                aria-label="Filter workspace files" placeholder="Filter files" value={treeFilter}
                onChange={event=>setTreeFilter(event.target.value)}/>{treeFilter?<button type="button" aria-label="Clear file filter" onClick={()=>setTreeFilter('')}>×</button>:null}</label></div>
              <div className="asi-mobile-modified-list" aria-label="Modified files">
                {mobileChangesLoading?<p role="status">Checking workspace changes…</p>:mobileChangesError?
                  <div className="asi-mobile-modified-empty"><strong>Modified-file review unavailable</strong><span>{mobileChangesError}</span></div>:!canChanges?
                  <div className="asi-mobile-modified-empty"><strong>Change review unavailable</strong><span>This file source does not report modified files.</span></div>:mobileModifiedEntries.length===0?
                  <div className="asi-mobile-modified-empty"><strong>No modified files</strong><span>No workspace changes have been reported.</span></div>:
                  mobileModifiedEntries.map(entry=>{
                    const gitEntry=changeEntries.find(change=>change.path===entry.path);
                    return <button type="button" key={entry.path} data-status={entry.status}
                      onClick={()=>gitEntry&&workspace.gitDiff?void openDiff(entry.path):void open(entry.path)} title={labelPath(entry.path)}>
                      <span className="asi-mobile-change-icon"><GitBranch size={16}/></span>
                      <span className="asi-mobile-change-name"><strong>{labelPath(entry.path).split('/').pop()}</strong><small>{labelPath(entry.path).includes('/')?labelPath(entry.path).slice(0,labelPath(entry.path).lastIndexOf('/')):'Workspace root'}</small></span>
                      <span className="asi-mobile-change-meta"><span className="asi-mobile-change-status">{entry.status}</span>{gitEntry&&(typeof gitEntry.additions==='number'||typeof gitEntry.deletions==='number')?<span className="asi-mobile-change-counts">{typeof gitEntry.additions==='number'?<i className="asi-git-added">+{gitEntry.additions}</i>:null}{typeof gitEntry.deletions==='number'?<i className="asi-git-removed">−{gitEntry.deletions}</i>:null}</span>:null}</span>
                    </button>;
                  })}
              </div>
              <div className="asi-tree-all-files">
                {treeLoading&&!tree.length?<p role="status">Loading files…</p>:null}
                {!treeLoading&&!treeError&&!tree.length?<p role="status">No files in this location.</p>:null}
                {!treeLoading&&!treeError&&tree.length>0&&!filteredTree.length?<p role="status">No files match “{treeFilter}”.</p>:null}
                <WorkspaceTreeView entries={filteredTree} expanded={expanded} active={openingPath||active} openingPath={openingPath} displayPath={labelPath}
                  onFile={path=>void open(path)} onFolder={path=>void toggleFolder(path)}
                  onMenu={(entry,point)=>{
                  const menuHeight=Math.min(window.innerHeight*.6,420);
                  const menuWidth=Math.min(window.innerWidth-16,window.innerWidth<=720?280:236);
                  setContextMenu({path:entry.path,
                    x:Math.max(8,Math.min(point.x,window.innerWidth-menuWidth-8)),
                    y:Math.max(8,Math.min(point.y,window.innerHeight-menuHeight-8))});
                }}/>
              </div>
            </div>
            <label className="asi-tree-filter asi-mobile-file-search"><Search size={18} aria-hidden="true"/><input
              aria-label="Search files" placeholder="Search files" value={treeFilter}
              onChange={event=>setTreeFilter(event.target.value)}/>{treeFilter?<button type="button" aria-label="Clear file search" onClick={()=>setTreeFilter('')}>×</button>:null}</label>
          </>}
          {panel==='Search'&&<><div className="asi-side-header"><strong>Find in files</strong></div><form className="asi-search" onSubmit={e=>{e.preventDefault();void find();}}><input value={query} aria-label="Search workspace" onChange={e=>setQuery(e.target.value)}/><button type="submit">Find</button></form>{hits.map((hit,i)=><button key={i} className="asi-hit" type="button" onClick={()=>void open(hit.path)}><strong>{labelPath(hit.path)}:{hit.line}</strong><span>{hit.preview}</span></button>)}</>}
          {panel==='Timeline'&&<><div className="asi-side-header"><strong>Timeline</strong></div>{history.map(rev=><div key={rev.id} className="asi-revision"><span>{rev.label||rev.createdAt}</span><button type="button" onClick={()=>setConfirmation({kind:'restore',revision:rev})}>Restore</button></div>)}</>}
          {panel==='Problems'&&<><div className="asi-side-header"><strong>Problems · {problems.length}</strong></div>{problems.map((problem,i)=><button key={i} className="asi-hit" type="button" onClick={()=>goToProblem(problem)}>{problem.severity}: {labelPath(problem.path)} — {problem.message}</button>)}</>}
          {panel==='Changes'&&<>
            <div className="asi-side-header asi-git-changes-heading"><strong>Changes</strong><button type="button" aria-label="Refresh Git changes" title="Refresh Git changes" onClick={()=>void refreshChanges().catch(error=>setChangesError(error instanceof Error?error.message:String(error)))}><RefreshCw size={14}/></button></div>
            {gitStatus?<div className="asi-git-summary">
              <div className="asi-git-summary__branch"><GitBranch size={13}/><strong>{gitStatus.branch||'Detached HEAD'}</strong>{gitStatus.scope==='branch_compare'&&gitStatus.base?<span>← {gitStatus.base}</span>:<span>Working tree</span>}</div>
              <div className="asi-git-summary__totals"><span>{changeEntries.length} files</span><span className="asi-git-added">+{gitStatus.additions}</span><span className="asi-git-removed">−{gitStatus.deletions}</span>{gitStatus.scope==='branch_compare'?<span>{gitStatus.ahead} ahead · {gitStatus.behind} behind</span>:<span>{gitStatus.stagedCount} staged · {gitStatus.unstagedCount} unstaged</span>}</div>
            </div>:null}
            {modeLoading?<p className="asi-git-empty">Reading Git status…</p>:changesError?<p className="asi-git-empty" role="alert">{changesError}</p>:changeEntries.length===0?<div className="asi-git-empty"><strong>No changes</strong><span>{gitStatus?.scope==='branch_compare'?'This branch matches the selected comparison.':'Your working tree is clean.'}</span></div>:<div className="asi-git-change-list">{changeEntries.map(entry=><button className="asi-git-change" key={entry.path} type="button" aria-pressed={selectedDiffPath===entry.path} onClick={()=>void openDiff(entry.path)}>
              <span className={'asi-git-change__state is-'+entry.status}>{entry.status==='added'?'A':entry.status==='deleted'?'D':entry.status==='renamed'?'R':entry.status==='untracked'?'?':entry.status==='conflict'?'!':'M'}</span>
              <span className="asi-git-change__path"><strong>{labelPath(entry.path).split('/').at(-1)}</strong><small>{labelPath(entry.path).includes('/')?labelPath(entry.path).slice(0,labelPath(entry.path).lastIndexOf('/')):'Root'}</small></span>
              <span className="asi-git-change__counts">{typeof entry.additions==='number'?<i className="asi-git-added">+{entry.additions}</i>:null}{typeof entry.deletions==='number'?<i className="asi-git-removed">−{entry.deletions}</i>:null}</span>
            </button>)}</div>}
          </>}
          {panel==='Snapshot'&&<><div className="asi-side-header"><strong>Merkle snapshot</strong><button type="button" aria-label="Refresh Merkle snapshot" onClick={()=>void showSnapshot()}>↻</button></div>
            {!workspace.snapshot?<p>No verified snapshot provider is connected.</p>:snapshot?<div className="asi-snapshot">
              <p><strong>{snapshot.persistence==='durable'?'Persisted snapshot':snapshot.persistence==='session'?'Session-only snapshot':'Snapshot persistence unverified'}</strong></p>
              {snapshot.persistence!=='durable'&&<p>This hash has not been registered as a repository/workspace-linked release snapshot in D1. Select an authorized repository and workspace in the host before requesting a durable snapshot.</p>}
              <strong>{snapshot.rootHash}</strong><p>{snapshot.fileCount} tracked files · {snapshot.createdAt}</p>{snapshot.entries?.map(item=><p key={item.path}>{item.path} — {item.hash}</p>)}</div>:<p>{modeLoading?'Reading trusted snapshot…':'No snapshot loaded.'}</p>}</>}
          {panel==='References'&&workspace.configuration?.references?.map(item=><p key={item}>{item}</p>)}
          {panel==='Dependencies'&&workspace.configuration?.dependencies?.map(item=><p key={item}>{item}</p>)}
        </div>
      </aside>
      <div className="asi-grabbar" role="separator" aria-label="Resize file explorer" aria-orientation="vertical" tabIndex={0}
        onPointerDown={event=>{event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);}}
        onPointerMove={event=>{if(!event.currentTarget.hasPointerCapture(event.pointerId))return;const rect=event.currentTarget.parentElement?.getBoundingClientRect();if(rect){const width=explorerSide==='right'?rect.right-event.clientX:event.clientX-rect.left;setSidebarWidth(Math.min(Math.max(150,width),Math.max(150,rect.width-210)));}}}
        onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}
        onDoubleClick={()=>setSidebarWidth(235)}
        onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();const direction=event.key==='ArrowLeft'?-1:1;setSidebarWidth(value=>Math.max(150,Math.min(450,value+direction*(explorerSide==='right'?-16:16))));}}}/>
      <section className="asi-center" aria-label="Code editor">
        <div className="asi-tabs" role="tablist" aria-label="Open files">{tabs.map(tab=>{
          const Icon=tabIcon(tab);
          return <div key={tab.path} className="asi-tab" role="presentation" data-active={active===tab.path} data-status={tab.status}>
            <button className="asi-tab-open" type="button" role="tab" aria-selected={active===tab.path} title={tab.untitled?tab.displayName:labelPath(tab.path)}
              onClick={()=>{setPanel('Explorer');setSelectedDiffPath('');setSelectedDiff(null);setActive(tab.path);setCompactPane('editor');}}>
              <Icon size={14}/><span>{tab.displayName||labelPath(tab.path).split('/').at(-1)}</span>
              {tab.status!=='saved'?<i aria-label={tab.status==='saving'?'Saving changes':'Unsaved changes'}/>:null}
            </button>
            <button className="asi-tab-close" type="button" aria-label={'Close '+(tab.displayName||labelPath(tab.path))} title="Close tab"
              onClick={()=>closeTab(tab.path)}><X size={13}/></button>
          </div>;
        })}</div>
        {panel==='Changes'&&selectedDiffPath?<div className="asi-git-diff-view">
          <header className="asi-git-diff-toolbar">
            <button type="button" className="asi-git-diff-back" onClick={()=>setCompactPane('files')}><ArrowLeft size={15}/><span>Changes</span></button>
            <div className="asi-git-diff-file"><strong title={labelPath(selectedDiffPath)}>{labelPath(selectedDiffPath).split('/').at(-1)}</strong><span>{labelPath(selectedDiffPath)}</span></div>
            {selectedDiff?<div className="asi-git-diff-counts">{selectedDiff.additions!==null?<b className="asi-git-added">+{selectedDiff.additions}</b>:null}{selectedDiff.deletions!==null?<b className="asi-git-removed">−{selectedDiff.deletions}</b>:null}</div>:null}
            <div className="asi-git-diff-actions">
              <button type="button" title={diffSideBySide?'Switch to inline diff':'Switch to side-by-side diff'} aria-label={diffSideBySide?'Switch to inline diff':'Switch to side-by-side diff'} onClick={()=>setDiffSideBySide(value=>!value)}>{diffSideBySide?'Inline':'Split'}</button>
              <button type="button" title="Refresh diff" aria-label="Refresh diff" onClick={()=>void openDiff(selectedDiffPath)}><RefreshCw size={14}/></button>
              <button type="button" onClick={()=>{const path=selectedDiffPath;setPanel('Explorer');setSelectedDiffPath('');setSelectedDiff(null);setCompactPane('editor');void open(path);}} disabled={selectedDiff?.status==='deleted'}><ExternalLink size={13}/><span>Open file</span></button>
            </div>
          </header>
          {diffLoading?<div className="asi-git-diff-empty">Loading Git diff…</div>:diffError?<div className="asi-git-diff-empty" role="alert">{diffError}</div>:selectedDiff?.originalText!==null&&selectedDiff?.originalText!==undefined&&selectedDiff?.modifiedText!==null&&selectedDiff?.modifiedText!==undefined&&!selectedDiff.binary?<div className="asi-git-diff-editor">
            <AgentSamMonacoDiffEditor workspaceId={workspaceId} path={workspace.providerPath?.(selectedDiff.path)||selectedDiff.path} original={selectedDiff.originalText} modified={selectedDiff.modifiedText} palette={palette} renderSideBySide={diffSideBySide} className="asi-monaco-diff" height="100%"/>
          </div>:selectedDiff?.patch?<pre className="asi-git-diff-patch">{selectedDiff.patch}</pre>:selectedDiff?.binary?<div className="asi-git-diff-empty"><strong>Binary or large file</strong><span>This file cannot be displayed as a text diff. Its Git change status is still tracked.</span></div>:<div className="asi-git-diff-empty">No diff content is available for this file.</div>}
          {selectedDiff?.truncated?<div className="asi-git-diff-notice">The unified patch was truncated. The full text comparison is shown when both file versions are available.</div>:null}
        </div>:current?<><div className="asi-breadcrumb"><span title={labelPath(current.path)}>{current.untitled?'Unsaved draft / '+current.displayName:labelPath(current.path).split('/').join(' / ')}</span><div><button type="button" onClick={()=>{setRenameTargetPath(current.path);setModal('rename');setPathInput(current.path);}} disabled={Boolean(current.untitled)||!canRename||Boolean(dirty)||current.canRename===false}>Rename</button><button type="button" onClick={()=>setConfirmation({kind:'delete',path:current.path})} disabled={Boolean(current.untitled)||!canDelete||Boolean(dirty)||current.canDelete===false}>Delete</button></div></div>
        <div className={'asi-editors'+(effectiveSplit&&!current.preview?' asi-split':'')}
          style={{'--asi-split-editor':splitPercent+'fr','--asi-split-preview':(100-splitPercent)+'fr'} as CSSProperties}>
          {!current.preview&&(!previewOnly||effectiveSplit)?<div className="asi-editor-pane">{rendered(current)}</div>:null}
          {effectiveSplit&&!current.preview&&<div className="asi-grabbar asi-grabbar--preview" role="separator" aria-label="Resize source and preview" aria-orientation="vertical" tabIndex={0}
            onPointerDown={event=>{event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);}}
            onPointerMove={event=>{if(!event.currentTarget.hasPointerCapture(event.pointerId))return;const rect=event.currentTarget.parentElement?.getBoundingClientRect();if(rect)setSplitPercent(Math.max(20,Math.min(80,100*(event.clientX-rect.left)/rect.width)));}}
            onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}
            onDoubleClick={()=>setSplitPercent(50)}
            onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();setSplitPercent(value=>Math.max(20,Math.min(80,value+(event.key==='ArrowLeft'?-5:5))));}}}/>}
          {(current.preview||previewOnly||effectiveSplit)?<div className="asi-editor-pane">{previewed(current)}</div>:null}
        </div>
        {current.status==='conflict'&&<div className="asi-alert" role="alert"><strong>File changed elsewhere. Your edits are preserved.</strong><button type="button" onClick={()=>void reload()}>Reload theirs</button><button type="button" onClick={()=>{setConfirmation({kind:'overwrite'});}}>Overwrite</button><button type="button" onClick={async()=>{try{setTheirs((await workspace.read(current.path)).content);}catch(e){setMessage(String(e));}}}>Compare</button></div>}
        {current.status==='error'&&<div className="asi-alert" role="alert"><strong>Save failed. Your changes remain available.</strong><button type="button" onClick={()=>void save(current.path)}>Retry</button></div>}
        {theirs!==null&&<div className="asi-diff"><div><strong>Saved version</strong><pre>{theirs}</pre></div><div><strong>Your changes</strong><pre>{current.value}</pre></div><button type="button" onClick={()=>setTheirs(null)}>Close comparison</button></div>}
        {proposal?.path===current.path&&<div className="asi-alert"><strong>{proposal.explanation}</strong><button type="button" onClick={()=>{edit(current.path,proposal.content);setProposal(null);}}>Apply patch to buffer</button><button type="button" onClick={()=>setProposal(null)}>Discard</button></div>}
        </>:openError?<div className="asi-open-state" role="alert">
          <strong>Could not open {labelPath(openError.path)}</strong>
          <p>{openError.message}</p>
          <div className="asi-open-actions">
            <button type="button" onClick={()=>void open(openError.path)}>Retry</button>
            {onReconnect?<button type="button" onClick={onReconnect}>Reconnect workspace</button>:null}
            {onConnectionSettings?<button type="button" onClick={onConnectionSettings}>Runtime settings</button>:null}
            <button type="button" onClick={()=>setOpenError(null)}>Dismiss</button>
          </div>
        </div>:openingPath?<div className="asi-open-state" role="status">
          <LoaderCircle className="asi-spin" size={22}/>
          <strong>Opening {labelPath(openingPath)}…</strong>
        </div>:<div className="asi-welcome"><div className="asi-empty-workspace">
          <div className="asi-empty-icon" aria-hidden="true"><Files size={27} strokeWidth={1.5}/></div>
          <h2>Open a file</h2>
          <p>Choose a file from the explorer, create one, or ask AgentSam to work in this workspace.</p>
          <div className="asi-empty-actions">
            <button type="button" className="asi-action-primary" disabled={!canCreate} onClick={()=>createUntitled()}><Plus size={15}/> New file</button>
            <button type="button" onClick={()=>{setPaletteMode('file');setPaletteQuery('');}}>Open file <kbd>⌘P</kbd></button>
          </div>
          <small>Command palette <kbd>⌘⇧P</kbd></small>
        </div>
        {connectionPanel?<button type="button" className="asi-source-change" onClick={()=>{setCompactPane('files');setExplorerOpen(true);setPanel('Explorer');setSourceSettingsOpen(true);}}>Choose a file source</button>:null}
        </div>}
      </section>
    </div>
    {contextMenu&&menuEntry&&<><button type="button" className="asi-context-dismiss" aria-label="Dismiss file menu" onClick={()=>setContextMenu(null)}/>
      <div role="menu" aria-label={"File actions for "+labelPath(menuEntry.path)} className="asi-context-menu"
        style={{left:contextMenu.x,top:contextMenu.y}} onKeyDown={event=>{
          if(event.key==='Escape'){event.preventDefault();setContextMenu(null);return;}
          if(event.key==='ArrowDown'||event.key==='ArrowUp'){
            const items=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)'));
            if(!items.length)return;
            event.preventDefault();
            const currentIndex=items.indexOf(document.activeElement as HTMLButtonElement);
            const direction=event.key==='ArrowDown'?1:-1;
            const nextIndex=currentIndex<0?(direction>0?0:items.length-1):(currentIndex+direction+items.length)%items.length;
            items[nextIndex]?.focus();
          }
        }}>
        <div className="asi-context-title" title={labelPath(menuEntry.path)}>{labelPath(menuEntry.path)}</div>
        <button type="button" role="menuitem" autoFocus onClick={()=>{const target=menuEntry;setContextMenu(null);void (target.kind==='folder'?toggleFolder(target.path):open(target.path));}}>
          <FileText size={15}/><span>{menuEntry.kind==='folder'?'Open folder':'Open file'}</span>
        </button>
        <button type="button" role="menuitem" onClick={()=>{void copyPath(menuEntry.path);setContextMenu(null);}}>
          <Copy size={15}/><span>Copy relative path</span>
        </button>
        <div className="asi-context-separator"/>
        <button type="button" role="menuitem" disabled={!canCreate}
          onClick={()=>{const parent=menuEntry.kind==='folder'?menuEntry.path:workspaceParents(menuEntry.path).at(-1)||'';setContextMenu(null);createUntitled(parent);}}>
          <Plus size={15}/><span>New file here</span>
        </button>
        <button type="button" role="menuitem" disabled={!canCreate}
          onClick={()=>{const parent=menuEntry.kind==='folder'?menuEntry.path:workspaceParents(menuEntry.path).at(-1)||'';setContextMenu(null);setModal('folder');setDialogError('');setPathInput(parent?parent+'/':'');}}>
          <FolderPlus size={15}/><span>New folder here</span>
        </button>
        {menuEntry.kind==='file'&&<>
          <div className="asi-context-separator"/>
          <button type="button" role="menuitem"
            disabled={!canRename||menuEntry.canRename===false||Boolean(menuTab&&menuTab.status!=='saved')}
            onClick={()=>{setContextMenu(null);setRenameTargetPath(menuEntry.path);setModal('rename');setPathInput(menuEntry.path);}}>
            <Type size={15}/><span>Rename file…</span>
          </button>
          <button type="button" role="menuitem"
            disabled={!canDelete||menuEntry.canDelete===false||Boolean(menuTab&&menuTab.status!=='saved')}
            onClick={()=>{setContextMenu(null);setConfirmation({kind:'delete',path:menuEntry.path});}}>
            <Trash2 size={15}/><span>Delete file…</span>
          </button>
        </>}
      </div>
    </>}
    {problemsOpen&&<section className="asi-problems-dock" aria-label="Problems panel">
      <header><strong>Problems · {problems.length}</strong><button type="button" onClick={()=>setProblemsOpen(false)} aria-label="Close Problems panel">×</button></header>
      <div className="asi-problems-list">
        {problems.length===0?<p>No diagnostics reported for open files. Monaco/LSP and host validators populate this view when available.</p>:
          problems.map((problem,i)=><button type="button" className="asi-problem-row" key={problem.path+String(i)+problem.message}
            onClick={()=>goToProblem(problem)}>
            <span data-severity={problem.severity}>{problem.severity}</span>
            <span className="asi-problem-path">{labelPath(problem.path)}{problem.line?':'+problem.line+(problem.column?':'+problem.column:''):''}</span>
            <span>{problem.message}</span>
          </button>)}
      </div>
    </section>}
    {agent&&current&&<div className="asi-agent"><button type="button" disabled={agentBusy} onClick={()=>void ask()}>{agentBusy?'Preparing proposal…':'Work with '+agent.label}</button></div>}
    <footer className="asi-status"><span>{label}</span><span>{current?.status||''}</span><span>Ln {cursor.line}, Col {cursor.column}</span><span>{current?.eol||'LF'}</span><span>{current?.encoding||'UTF-8'}</span><span>{current?.language||'Text'}</span><button type="button" aria-expanded={problemsOpen} onClick={()=>{setPanel('Problems');setCompactPane('files');setExplorerOpen(true);setProblemsOpen(value=>!value);}}>{problems.length} problems</button></footer>
    {message&&<div className="asi-message" role="status">{message}<button type="button" onClick={()=>setMessage('')}>×</button></div>}
    {modal&&<div className="asi-overlay"><form className="asi-dialog" role="dialog" aria-modal="true" aria-labelledby="asi-dialog-title" onSubmit={e=>{e.preventDefault();void create();}}>
      <div className="asi-dialog-heading"><span className="asi-dialog-symbol" aria-hidden="true">⌁</span><div>
        <strong id="asi-dialog-title">{modal==='saveAs'?'Save untitled file':modal==='rename'?'Rename file':'New folder'}</strong>
        <p>{modal==='saveAs'?'Choose a path within the currently authorized file source. Existing files are never overwritten.':'Choose a workspace-relative path.'}</p>
      </div></div>
      <label className="asi-field-label" htmlFor="asi-path-field">File path</label>
      <input id="asi-path-field" autoFocus value={pathInput} aria-label="Workspace path" onChange={e=>{setPathInput(e.target.value);setDialogError('');}} placeholder={modal==='saveAs'?'src/untitled.ts':'folder/name'} />
      {modal==='saveAs'&&<p className="asi-source-hint">Destination: {label} · {canCreate?'Authorized adapter':'Choose a writable source to save'}</p>}
      {dialogError&&<p className="asi-field-error" role="alert">{dialogError}</p>}
      <div className="asi-dialog-actions"><button type="button" onClick={()=>{setModal(null);setDialogError('');setRenameTargetPath('');}}>Cancel</button><button className="asi-action-primary" type="submit" disabled={savingDraft||!pathInput.trim()}>{savingDraft?'Saving…':modal==='saveAs'?'Create & save':'Confirm'}</button></div>
    </form></div>}
    {sourceSettingsOpen&&(sourceSettingsPanel||connectionPanel)&&<div className="asi-overlay">
      <section className="asi-dialog asi-connection-dialog" role="dialog" aria-modal="true" aria-label="File source connections">
        {sourceSettingsPanel||connectionPanel}
        <div className="asi-dialog-actions"><button type="button" onClick={()=>setSourceSettingsOpen(false)}>Close</button></div>
      </section>
    </div>}
    {confirmation&&<div className="asi-overlay"><section className="asi-dialog" role="alertdialog" aria-modal="true" aria-label={confirmation.kind==='close'?'Unsaved changes':'Confirm file action'}>
      <strong>{confirmation.kind==='close'?'Save changes before closing?':confirmation.kind==='delete'?'Delete this file?':confirmation.kind==='overwrite'?'Overwrite newer content?':'Restore revision?'}</strong>
      <p>{confirmation.kind==='close'?'Your edits to '+(latestTabs.current.find(tab=>tab.path===confirmation.path)?.displayName||(confirmation.path&&labelPath(confirmation.path))||'this file')+' have not been saved. Save them, discard them, or keep the file open.':confirmation.kind==='delete'?'This removes the selected file from its authorized source.':confirmation.kind==='overwrite'?'The version on disk has changed. An overwrite may replace another writer’s changes.':'The selected saved revision will replace the current file content.'}</p>
      {confirmation.kind==='close'
        ? <div className="asi-dialog-actions asi-dialog-actions--close">
            <button type="button" onClick={()=>setConfirmation(null)}>Cancel</button>
            <button type="button" className="asi-danger-action" onClick={()=>{const path=confirmation.path;setConfirmation(null);if(path)closeTab(path,true);}}>Discard changes</button>
            <button className="asi-action-primary" type="button" onClick={()=>{const path=confirmation.path;setConfirmation(null);if(path)void saveAndClose(path);}}>Save{latestTabs.current.find(tab=>tab.path===confirmation.path)?.untitled?' as…':' & close'}</button>
          </div>
        : <div className="asi-dialog-actions"><button type="button" onClick={()=>setConfirmation(null)}>Cancel</button><button className="asi-action-primary" type="button" onClick={()=>{const choice=confirmation;setConfirmation(null);if(choice.kind==='delete')void remove(choice.path);else if(choice.kind==='restore'&&choice.revision)void restore(choice.revision);else if(choice.kind==='overwrite'&&current)void save(current.path,true);}}>Continue</button></div>}
    </section></div>}
    {paletteMode&&<div className="asi-overlay"><div className="asi-dialog asi-command-dialog" role="dialog" aria-modal="true" aria-label={paletteMode==='file'?'Go to file':'Command palette'}>
      <div className="asi-command-field"><span aria-hidden="true">⌕</span>
      <input autoFocus aria-label="Command palette" value={paletteQuery}
        onKeyDown={event=>{
          if(event.key==='Escape')setPaletteMode(null);
          if(event.key==='ArrowDown'){event.preventDefault();setPaletteSelection(index=>Math.min(index+1,paletteEntries.length-1));}
          if(event.key==='ArrowUp'){event.preventDefault();setPaletteSelection(index=>Math.max(0,index-1));}
          if(event.key==='Enter'){event.preventDefault();runPaletteEntry(Math.max(0,Math.min(paletteSelection,paletteEntries.length-1)));}
        }}
        onChange={event=>{setPaletteQuery(event.target.value);setPaletteSelection(0);}}
        placeholder={paletteMode==='file'?'Go to file…':'Run command…'} />
      </div>
      <div className="asi-palette-results" role="listbox">
        {paletteEntries.length===0?<p className="asi-command-empty">No matching {paletteMode==='file'?'files':'commands'}.</p>:
          paletteEntries.map((item,index)=><button key={item.name} role="option" aria-selected={index===paletteSelection}
            type="button" onMouseEnter={()=>setPaletteSelection(index)} onClick={()=>runPaletteEntry(index)}>{item.name}</button>)}
      </div>
      <div className="asi-command-footer"><span>↑ ↓ Navigate · ↵ Select · Esc Close</span>
        <button type="button" onClick={()=>setPaletteMode(null)}>Close</button></div>
    </div></div>}
  </div>;
}
