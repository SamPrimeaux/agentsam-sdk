import { WorkspaceSourceRail, type IDEFileSource, type IDEFileSourceId } from './WorkspaceSourceRail.js';
import { AlertCircle, Camera, Code2, Files, GitBranch, History, Link2, MoreHorizontal, Package, Plus, Save, Search } from 'lucide-react';
import { isMarkdownPath, isHtmlPath } from '../workspace/media.js';
import { WorkspaceTreeView } from './WorkspaceTreeView.js';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { AgentSamMonacoEditor, type AgentSamEditorPalette, type AgentSamMonacoEditorProps } from '../monaco/editor.js';
import { WorkspaceSaveQueue, type SaveStatus } from '../workspace/save-queue.js';
import { createWorkspaceTextFile } from '../workspace/file-creation.js';
import { languageIdFromPath } from '../monaco/model.js';
import { visibleWorkspaceTree, workspaceParents } from '../workspace/tree.js';
import { DEFAULT_EDITOR_APPEARANCE, EDITOR_FONTS, normalizeEditorAppearance, type EditorAppearance, type EditorFontId } from './editor-appearance.js';
import { assertWorkspaceFile, normalizeWorkspacePath, type FileWorkspace, type WorkspaceDiagnostic, type WorkspaceEntry, type WorkspaceFile, type WorkspaceRevision, type WorkspaceSearchHit, type WorkspacePreview } from '../workspace/files.js';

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
  const [dialogError,setDialogError]=useState('');
  const [savingDraft,setSavingDraft]=useState(false);
  const [confirmation,setConfirmation]=useState<{kind:'delete'|'restore'|'overwrite';revision?:WorkspaceRevision}|null>(null);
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
  const [treeError,setTreeError]=useState('');
  const [treeLoading,setTreeLoading]=useState(true);
  const [problemsOpen,setProblemsOpen]=useState(false);
  const [revealRequest,setRevealRequest]=useState<{path:string;line:number;column:number;requestId:number}|null>(null);
  const [sidebarWidth,setSidebarWidth]=useState(235);
  const [explorerOpen,setExplorerOpen]=useState(true);
  const [compactPane,setCompactPane]=useState<'files'|'editor'>(()=>initialFilePath||initialUntitledDrafts?.length?'editor':'files');
  const [workspaceStateRestored,setWorkspaceStateRestored]=useState(false);
  const persistenceKey=`agentsam-ide:workspace-state:v1:${editorStateKey||workspaceId}`;
  const [actionsOpen,setActionsOpen]=useState(false);
  const [splitPercent,setSplitPercent]=useState(50);
  const [changeEntries,setChangeEntries]=useState<import('../workspace/files.js').WorkspaceChange[]>([]);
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
  const visibleTree=useMemo(()=>visibleWorkspaceTree(tree,expanded),[tree,expanded]);
  const filteredTree=useMemo(()=>{
    const needle=treeFilter.trim().toLowerCase();
    if(!needle)return visibleTree;
    const matches=tree.filter(entry=>entry.path.toLowerCase().includes(needle));
    const keep=new Set<string>();
    for(const entry of matches){keep.add(entry.path);for(const parent of workspaceParents(entry.path))keep.add(parent);}
    return tree.filter(entry=>keep.has(entry.path));
  },[tree,visibleTree,treeFilter]);
  const loadedFolders=useRef<Set<string>>(new Set());
  const readonly=workspace.configuration?.readonly===true;
  const operations=workspace.configuration?.capabilities;
  const canCreate=!readonly&&operations?.create!==false;
  const canRename=!readonly&&operations?.rename!==false;
  const canDelete=!readonly&&operations?.delete!==false;
  const canSearch=operations?.search!==false;
  const canHistory=operations?.history!==false;
  const canChanges=Boolean(workspace.changes)&&operations?.changes!==false;
  const canSnapshot=Boolean(workspace.snapshot)&&operations?.snapshot!==false;
  const createUntitled=(parent='')=>{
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
    },
  }),[workspace,onFileSaved]);

  const refresh=useCallback(async()=>{
    setTreeLoading(true);
    try{setTree(await workspace.list());setTreeError('');setMessage('');}
    catch(e){const reason=e instanceof Error?e.message:String(e);setTree([]);setTreeError(reason);setMessage(reason);}
    finally{setTreeLoading(false);}
  },[workspace]);
  const open=useCallback(async(path:string)=>{
    setExpanded(prev=>new Set([...prev,...workspaceParents(path)]));
    if(latestTabs.current.some(tab=>tab.path===path)){setActive(path);setCompactPane('editor');return;}
    try{
      if (workspace.preview) {
        const preview=await workspace.preview(path);
        if(preview) {
          const asset:Tab={path,content:'',value:'',version:preview.version||'media-preview',readonly:true,
            status:'saved',diagnostics:[],editorDiagnostics:[],preview};
          setTabs(prev=>prev.some(tab=>tab.path===path)?prev:[...prev,asset]);
          setActive(path);setCompactPane('editor');setMessage('');return;
        }
      }
      const file=assertWorkspaceFile(await workspace.read(path));
      queue.acceptDiskVersion(file.path,file.version);
      setTabs(prev=>prev.some(tab=>tab.path===file.path)?prev:[...prev,{...file,value:file.content,status:'saved',diagnostics:[],editorDiagnostics:[]}]);
      setActive(file.path);setCompactPane('editor');setMessage('');
    }catch(e){setMessage(e instanceof Error?e.message:String(e));}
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
  const closeTab=(path:string)=>{
    const tab=latestTabs.current.find(t=>t.path===path);
    if(tab?.status!=='saved'){setMessage('Save this file before closing. Unsaved edits remain in the buffer.');return;}
    tab?.preview?.release?.();
    setTabs(prev=>prev.filter(t=>t.path!==path));
    if(latestActive.current===path)setActive(latestTabs.current.find(t=>t.path!==path)?.path||'');
  };
  const reload=async()=>{
    if(!current||current.untitled)return;
    try{
      const file=assertWorkspaceFile(await workspace.read(current.path));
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
      if(modal==='rename'&&current&&!current.untitled){
        if(current.status!=='saved')throw Error('Save before renaming.');
        await workspace.rename(current.path,path);onFileRenamed?.(current.path,path);closeTab(current.path);await open(path);
      }else if(modal==='folder'){
        await workspace.create(path,'folder');
      }
      setModal(null);setPathInput('');await refresh();
    }catch(error){setDialogError(error instanceof Error?error.message:String(error));}
  };
  const remove=async()=>{
    if(!canDelete||!current||current.untitled||current.status!=='saved')return;
    try{await workspace.delete(current.path,current.version);onFileDeleted?.(current.path);closeTab(current.path);await refresh();}
    catch(error){setMessage(error instanceof Error?error.message:String(error));}
  };
  const ask=async()=>{
    if(!current||!agent||agentBusy)return;
    setAgentBusy(true);
    try{setProposal({path:current.path,...await agent.propose({path:current.path,content:current.value,version:current.version})});}
    catch(e){setMessage(String(e));}
    finally{setAgentBusy(false);}
  };
  const showChanges=async()=>{
    setPanel('Changes');
    if(!workspace.changes){setMessage('Changes are unavailable: this workspace has no authorized Git/diff provider.');return;}
    setModeLoading(true);
    try{setChangeEntries(await workspace.changes());setMessage('');}
    catch(e){setMessage(e instanceof Error?e.message:String(e));}
    finally{setModeLoading(false);}
  };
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
    ? tree.filter(entry=>entry.kind==='file'&&entry.path.toLowerCase().includes(paletteQuery.toLowerCase()))
      .map(entry=>({name:entry.path,run:()=>void open(entry.path)}))
    : commands.filter(command=>command.name.toLowerCase().includes(paletteQuery.toLowerCase()));
  const runPaletteEntry=(index:number)=>{
    const item=paletteEntries[index];
    if(!item)return;
    setPaletteMode(null);
    setPaletteSelection(0);
    item.run();
  };
  const rendered=(tab:Tab)=><AgentSamMonacoEditor document={{workspaceId,path:tab.path,text:tab.value,languageId:tab.language}}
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
        {preview.kind==='image'?<img src={preview.url} alt={tab.path} />:null}
        {preview.kind==='video'?<video src={preview.url} controls preload="metadata" />:null}
        {preview.kind==='audio'?<audio src={preview.url} controls preload="metadata" />:null}
        {preview.kind==='pdf'?<iframe src={preview.url} title={tab.path} />:null}
        {preview.kind==='binary'?<div className="asi-binary-preview">
          <div className="asi-binary-preview__glyph" aria-hidden="true">▤</div>
          <strong>Binary file</strong>
          <span>{tab.path}</span>
          <span>{preview.contentType||'application/octet-stream'}{preview.size!=null?` · ${Math.ceil(preview.size/1024)} KB`:''}</span>
          <a href={preview.url} download={tab.path.split('/').pop()||'download'}>Download original</a>
        </div>:null}
      </div>;
    }
    if(isMarkdownPath(tab.path))return <article className="asi-document-preview">{renderMarkdown?renderMarkdown(tab.value):<pre>{tab.value}</pre>}</article>;
    if(isHtmlPath(tab.path))return <iframe className="asi-html-preview" title={tab.path+' preview'} sandbox="" srcDoc={tab.value}/>;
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
    onActiveFileChange?.(current ? {path:current.path,version:current.version} : null);
  }, [onActiveFileChange, current?.path, current?.version]);
  const dirty=current&&current.status!=='saved';
  return <div ref={editorRoot} className="asi-ide" data-compact-pane={compactPane} data-has-file={Boolean(current)} data-explorer-side={explorerSide}>
    <header className="asi-toolbar" data-has-context={Boolean(toolbarContext)}>
      <div className="asi-toolbar-identity"><strong title={label}>{label}</strong></div>
      {toolbarContext ? <div className="asi-toolbar-context">{toolbarContext}</div> : null}
      <nav aria-label="Editor actions">
        <button className="asi-compact-switch" type="button" aria-label="Show files" aria-pressed={compactPane==='files'} onClick={()=>{setCompactPane('files');setExplorerOpen(true);}}><Files size={16}/><span>Files</span></button>
        <button className="asi-compact-switch" type="button" aria-label="Show editor" aria-pressed={compactPane==='editor'} onClick={()=>setCompactPane('editor')}><Code2 size={16}/><span>Editor</span></button>
        <button className="asi-action-primary" type="button" aria-label={onNewTab?'New workspace tab':'New file'} title={onNewTab?'New workspace tab':'New file (⌘N / Ctrl+N)'} onClick={onNewTab??(()=>createUntitled())}><Plus size={15}/><span>{onNewTab?'New tab':'New file'}</span></button>
        <button className="asi-wide-only asi-explorer-toggle" type="button"
          aria-label={explorerOpen?'Collapse file tree':'Expand file tree'}
          title={explorerOpen?'Collapse file tree':'Expand file tree'} aria-pressed={explorerOpen}
          aria-controls="workspace-explorer" onClick={()=>setExplorerOpen(value=>!value)}><Files size={16}/></button>
        {toolbarActions ? <div className="asi-toolbar-actions">{toolbarActions}</div> : null}
        <button className="asi-wide-only" type="button" aria-label="Open file" title="Open file (⌘P)" onClick={()=>setPaletteMode('file')}><Search size={16}/></button>
        <button type="button" className="asi-action-overflow" aria-label="More editor actions" aria-expanded={actionsOpen} onClick={()=>setActionsOpen(value=>!value)}><MoreHorizontal size={18}/></button>
        {actionsOpen&&<button type="button" className="asi-actions-dismiss" aria-label="Dismiss editor actions" onClick={()=>setActionsOpen(false)}><span className="asi-visually-hidden">Dismiss editor actions</span></button>}
        <div className="asi-extra-actions" data-open={actionsOpen} onKeyDown={event=>{if(event.key==='Escape')setActionsOpen(false);}}>
        <button className="asi-compact-only" type="button" onClick={()=>{setPaletteMode('file');setActionsOpen(false);}}>Open file</button>
        <button type="button" onClick={()=>{setPaletteMode('command');setPaletteQuery('');setActionsOpen(false);}}>Commands</button>
        <button className="asi-wide-only" type="button" disabled={!current} onClick={()=>{setSplit(!split);setPreviewOnly(false);setActionsOpen(false);}}>{split?'Close split':'Split'}</button>
        <button type="button" disabled={!current||(!current.preview&&!isMarkdownPath(current.path)&&!isHtmlPath(current.path))}
          onClick={()=>{setPreviewOnly(!previewOnly);setSplit(false);setCompactPane('editor');setActionsOpen(false);}}>{previewOnly?'Source':'Preview'}</button>
        <button type="button" disabled={!current||!canHistory} onClick={()=>{void showHistory();setActionsOpen(false);}}>History</button>
        <button type="button" aria-label="Editor appearance" aria-expanded={appearanceOpen} onClick={()=>{setAppearanceOpen(value=>!value);setActionsOpen(false);}}>Font</button>
        {onExit&&<button type="button" onClick={()=>{if(tabs.some(t=>t.status!=='saved')){setMessage('Save all changes before exiting.');return;}setActionsOpen(false);onExit();}}>Close</button>}
        </div>
        <button className="asi-save-action" type="button" disabled={!current||current.readonly||(readonly&&!current.untitled)} onClick={()=>current&&void save(current.path)}><Save size={14}/><span>{current?.status==='saving'?'Saving…':'Save'}</span></button>
      </nav>
    </header>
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
    <div className={'asi-main'+(explorerOpen?'':' asi-explorer-collapsed')}
      style={{'--asi-sidebar-width':sidebarWidth+'px'} as CSSProperties}>
      <aside id="workspace-explorer" className="asi-aside" aria-label="Editor sidebar">
        {!hideSourceRail && sources?.length ? <WorkspaceSourceRail sources={sources} sourceId={sourceId} onSelect={onSourceSelect} /> : null}
        <nav className="asi-sidebar-nav" aria-label="Workspace views">{availablePanels.map(name=>{
          const Icon=name==='Explorer'?Files:name==='Search'?Search:name==='Timeline'?History:name==='Problems'?AlertCircle:name==='Changes'?GitBranch:name==='Snapshot'?Camera:name==='References'?Link2:Package;
          const activate=()=>name==='Timeline'?void showHistory():name==='Changes'?void showChanges():name==='Snapshot'?void showSnapshot():setPanel(name);
          return <button type="button" aria-label={name} title={name} aria-current={panel===name} key={name} onClick={activate}><Icon size={17} strokeWidth={1.8}/><span>{name}</span></button>;
        })}</nav>
        <div className="asi-side-content">
          {panel==='Explorer'&&connectionPanel&&!sourceSettingsOpen?<div className="asi-source-connect">{connectionPanel}</div>:null}
          {panel==='Explorer'&&!connectionPanel&&<><div className="asi-side-header"><strong title={label}>{label}</strong><div><button type="button" aria-label="New file" title="Create untitled file" onClick={()=>createUntitled()}>＋</button><button type="button" disabled={!canCreate} aria-label="New folder" onClick={()=>{setModal('folder');setPathInput('');}}>▣</button><button type="button" aria-label="Refresh files" onClick={()=>void refresh()}>↻</button></div></div>
            {treeError&&<div className="asi-reconnect" role="alert"><strong>Files unavailable</strong><p>{treeError}</p><div>{onReconnect&&<button type="button" onClick={onReconnect}>Reconnect workspace</button>}{onConnectionSettings&&<button type="button" onClick={onConnectionSettings}>Runtime settings</button>}<button type="button" onClick={()=>void refresh()}>Retry files</button></div></div>}
            {sourceSettingsPanel&&<button className="asi-source-change" type="button" onClick={()=>setSourceSettingsOpen(true)}>Change source location</button>}
            <label className="asi-tree-filter"><Search size={14} aria-hidden="true"/><input
              aria-label="Filter workspace files" placeholder="Filter files" value={treeFilter}
              onChange={event=>setTreeFilter(event.target.value)}/>{treeFilter?<button type="button" aria-label="Clear file filter" onClick={()=>setTreeFilter('')}>×</button>:null}</label>
            {treeLoading&&!tree.length?<p role="status">Loading files…</p>:null}
            {!treeLoading&&!treeError&&!tree.length?<p role="status">No files in this location.</p>:null}
            {!treeLoading&&!treeError&&tree.length>0&&!filteredTree.length?<p role="status">No files match “{treeFilter}”.</p>:null}
            <WorkspaceTreeView entries={filteredTree} expanded={expanded} active={active}
              onFile={path=>void open(path)} onFolder={path=>void toggleFolder(path)}
              onMenu={(entry,point)=>setContextMenu({path:entry.path,x:Math.max(8,Math.min(point.x,window.innerWidth-220)),y:Math.max(8,Math.min(point.y,window.innerHeight-230))})}/></>}
          {panel==='Search'&&<><div className="asi-side-header"><strong>Find in files</strong></div><form className="asi-search" onSubmit={e=>{e.preventDefault();void find();}}><input value={query} aria-label="Search workspace" onChange={e=>setQuery(e.target.value)}/><button type="submit">Find</button></form>{hits.map((hit,i)=><button key={i} className="asi-hit" type="button" onClick={()=>void open(hit.path)}><strong>{hit.path}:{hit.line}</strong><span>{hit.preview}</span></button>)}</>}
          {panel==='Timeline'&&<><div className="asi-side-header"><strong>Timeline</strong></div>{history.map(rev=><div key={rev.id} className="asi-revision"><span>{rev.label||rev.createdAt}</span><button type="button" onClick={()=>setConfirmation({kind:'restore',revision:rev})}>Restore</button></div>)}</>}
          {panel==='Problems'&&<><div className="asi-side-header"><strong>Problems · {problems.length}</strong></div>{problems.map((problem,i)=><button key={i} className="asi-hit" type="button" onClick={()=>goToProblem(problem)}>{problem.severity}: {problem.path} — {problem.message}</button>)}</>}
          {panel==='Changes'&&<><div className="asi-side-header"><strong>Changes</strong><button type="button" aria-label="Refresh changes" onClick={()=>void showChanges()}>↻</button></div>
            {modeLoading?<p>Inspecting verified changes…</p>:!workspace.changes?<p>No Git/diff provider is connected to this workspace.</p>:changeEntries.length===0?<p>No reported changes.</p>:changeEntries.map((entry,i)=><button className="asi-hit" key={entry.path+String(i)} type="button" onClick={()=>void open(entry.path)}><strong>{entry.status}</strong><span>{entry.path}</span></button>)}</>}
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
        <div className="asi-tabs" role="tablist">{tabs.map(tab=><div key={tab.path} role="tab" aria-selected={active===tab.path}><button type="button" onClick={()=>{setActive(tab.path);setCompactPane('editor');}}>{tab.displayName||tab.path.split('/').at(-1)}{tab.status!=='saved'?' ●':''}</button><button type="button" aria-label={'Close '+tab.path} onClick={()=>closeTab(tab.path)}>×</button></div>)}</div>
        {current?<><div className="asi-breadcrumb"><span>{current.untitled?'Unsaved draft / '+current.displayName:current.displayName||current.path.split('/').join(' › ')}</span><div><button type="button" onClick={()=>{setModal('rename');setPathInput(current.path);}} disabled={Boolean(current.untitled)||!canRename||Boolean(dirty)||current.canRename===false}>Rename</button><button type="button" onClick={()=>setConfirmation({kind:'delete'})} disabled={Boolean(current.untitled)||!canDelete||Boolean(dirty)||current.canDelete===false}>Delete</button></div></div>
        <div className={'asi-editors'+(split&&!current.preview?' asi-split':'')}
          style={{'--asi-split-editor':splitPercent+'fr','--asi-split-preview':(100-splitPercent)+'fr'} as CSSProperties}>
          {!current.preview&&(!previewOnly||split)?<div>{rendered(current)}</div>:null}
          {split&&!current.preview&&<div className="asi-grabbar asi-grabbar--preview" role="separator" aria-label="Resize source and preview" aria-orientation="vertical" tabIndex={0}
            onPointerDown={event=>{event.preventDefault();event.currentTarget.setPointerCapture(event.pointerId);}}
            onPointerMove={event=>{if(!event.currentTarget.hasPointerCapture(event.pointerId))return;const rect=event.currentTarget.parentElement?.getBoundingClientRect();if(rect)setSplitPercent(Math.max(20,Math.min(80,100*(event.clientX-rect.left)/rect.width)));}}
            onPointerUp={event=>{if(event.currentTarget.hasPointerCapture(event.pointerId))event.currentTarget.releasePointerCapture(event.pointerId);}}
            onDoubleClick={()=>setSplitPercent(50)}
            onKeyDown={event=>{if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();setSplitPercent(value=>Math.max(20,Math.min(80,value+(event.key==='ArrowLeft'?-5:5))));}}}/>}
          {(current.preview||previewOnly||split)?<div>{previewed(current)}</div>:null}
        </div>
        {current.status==='conflict'&&<div className="asi-alert" role="alert"><strong>File changed elsewhere. Your edits are preserved.</strong><button type="button" onClick={()=>void reload()}>Reload theirs</button><button type="button" onClick={()=>{setConfirmation({kind:'overwrite'});}}>Overwrite</button><button type="button" onClick={async()=>{try{setTheirs((await workspace.read(current.path)).content);}catch(e){setMessage(String(e));}}}>Compare</button></div>}
        {current.status==='error'&&<div className="asi-alert" role="alert"><strong>Save failed. Your changes remain available.</strong><button type="button" onClick={()=>void save(current.path)}>Retry</button></div>}
        {theirs!==null&&<div className="asi-diff"><div><strong>Saved version</strong><pre>{theirs}</pre></div><div><strong>Your changes</strong><pre>{current.value}</pre></div><button type="button" onClick={()=>setTheirs(null)}>Close comparison</button></div>}
        {proposal?.path===current.path&&<div className="asi-alert"><strong>{proposal.explanation}</strong><button type="button" onClick={()=>{edit(current.path,proposal.content);setProposal(null);}}>Apply patch to buffer</button><button type="button" onClick={()=>setProposal(null)}>Discard</button></div>}
        </>:<div className="asi-welcome"><div className="asi-empty-workspace">
          <div className="asi-empty-icon" aria-hidden="true"><Files size={27} strokeWidth={1.5}/></div>
          <h2>Open a file or start building</h2>
          <p>Your project workspace is ready. Open an existing file, create a new one, or ask AgentSam to make changes in this workspace.</p>
          <div className="asi-empty-actions">
            <button type="button" className="asi-action-primary" onClick={()=>createUntitled()}>＋ New file</button>
            <button type="button" onClick={()=>{setPaletteMode('file');setPaletteQuery('');}}>Open file <kbd>⌘P</kbd></button>
            <button type="button" onClick={()=>{setPaletteMode('command');setPaletteQuery('');}}>Commands <kbd>⌘⇧P</kbd></button>
          </div>
          <small>Changes are saved to the selected workspace, not to a browser-only draft.</small>
        </div>
        {connectionPanel?<button type="button" className="asi-source-change" onClick={()=>{setCompactPane('files');setExplorerOpen(true);setPanel('Explorer');setSourceSettingsOpen(true);}}>Choose a file source</button>:null}
        </div>}
      </section>
    </div>
    {contextMenu&&menuEntry&&<><button type="button" className="asi-context-dismiss" aria-label="Dismiss file menu" onClick={()=>setContextMenu(null)}/>
      <div role="menu" aria-label={"File actions for "+menuEntry.path} className="asi-context-menu"
        style={{left:contextMenu.x,top:contextMenu.y}} onKeyDown={event=>{if(event.key==='Escape')setContextMenu(null)}}>
        <div className="asi-context-title">{menuEntry.path.split('/').at(-1)}</div>
        <button type="button" role="menuitem" onClick={()=>{const target=menuEntry;setContextMenu(null);void (target.kind==='folder'?toggleFolder(target.path):open(target.path));}}>{menuEntry.kind==='folder'?'Toggle folder':'Open file'}</button>
        <button type="button" role="menuitem" onClick={()=>{void navigator.clipboard?.writeText(menuEntry.path).then(()=>setMessage('Copied workspace-relative path.')).catch(()=>setMessage('Clipboard permission unavailable.'));setContextMenu(null);}}>Copy relative path</button>
        {<>
          <div className="asi-context-separator"/>
          <button type="button" role="menuitem" onClick={()=>{const parent=menuEntry.kind==='folder'?menuEntry.path:workspaceParents(menuEntry.path).at(-1)||'';setContextMenu(null);createUntitled(parent);}}>New file here</button>
          <button type="button" role="menuitem" disabled={!canCreate} onClick={()=>{const parent=menuEntry.kind==='folder'?menuEntry.path:workspaceParents(menuEntry.path).at(-1)||'';setContextMenu(null);setModal('folder');setDialogError('');setPathInput(parent?parent+'/':'');}}>New folder here</button>
          {menuEntry.kind==='file'&&current?.path===menuEntry.path&&current.status==='saved'&&<>
            <div className="asi-context-separator"/>
            <button type="button" role="menuitem" disabled={!canRename||current.canRename===false} onClick={()=>{setContextMenu(null);setModal('rename');setPathInput(menuEntry.path);}}>Rename selected file</button>
            <button type="button" role="menuitem" disabled={!canDelete||current.canDelete===false} onClick={()=>{setContextMenu(null);setConfirmation({kind:'delete'});}}>Delete selected file…</button>
          </>}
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
            <span className="asi-problem-path">{problem.path}{problem.line?':'+problem.line+(problem.column?':'+problem.column:''):''}</span>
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
      <div className="asi-dialog-actions"><button type="button" onClick={()=>{setModal(null);setDialogError('');}}>Cancel</button><button className="asi-action-primary" type="submit" disabled={savingDraft||!pathInput.trim()}>{savingDraft?'Saving…':modal==='saveAs'?'Create & save':'Confirm'}</button></div>
    </form></div>}
    {sourceSettingsOpen&&(sourceSettingsPanel||connectionPanel)&&<div className="asi-overlay">
      <section className="asi-dialog asi-connection-dialog" role="dialog" aria-modal="true" aria-label="File source connections">
        {sourceSettingsPanel||connectionPanel}
        <div className="asi-dialog-actions"><button type="button" onClick={()=>setSourceSettingsOpen(false)}>Close</button></div>
      </section>
    </div>}
    {confirmation&&<div className="asi-overlay"><section className="asi-dialog" role="alertdialog" aria-modal="true" aria-label="Confirm file action">
      <strong>{confirmation.kind==='delete'?'Delete this file?':confirmation.kind==='overwrite'?'Overwrite newer content?':'Restore revision?'}</strong>
      <p>{confirmation.kind==='delete'?'This removes the selected file from its authorized source.':confirmation.kind==='overwrite'?'The version on disk has changed. An overwrite may replace another writer’s changes.':'The selected saved revision will replace the current file content.'}</p>
      <div className="asi-dialog-actions"><button type="button" onClick={()=>setConfirmation(null)}>Cancel</button><button className="asi-action-primary" type="button" onClick={()=>{const choice=confirmation;setConfirmation(null);if(choice.kind==='delete')void remove();else if(choice.kind==='restore'&&choice.revision)void restore(choice.revision);else if(choice.kind==='overwrite'&&current)void save(current.path,true);}}>Continue</button></div>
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
