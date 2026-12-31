import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
const renderIDEWorkspaceMarkdown = (content:string) => <Markdown remarkPlugins={[remarkGfm]}>{content}</Markdown>;
import { AgentSamFilesystem, type AgentSamFilesystemSource, type IDEFileSource, type IDEFileSourceId } from '@inneranimalmedia/agentsam-ide/surface';
import type { AgentSamEditorPalette } from '@inneranimalmedia/agentsam-ide/monaco';
import { openExternalUrl, isPackagedDesktop } from '@/lib/desktop/tauri';
import {
  createRemoteIDEWorkspace, createProviderRuntimeIDEWorkspace, discoverIDESources, listIDEGithubRepos, listIDEGithubBranches, listIDER2Buckets, listIDERuntimeConnections,
  type IDESourceDiscovery, type IDEPluginRuntimeConnection,
} from '@/lib/work/remote-ide-workspace';
import { beginLocalStudioRegisteredPluginOAuth } from '@/lib/connections/client';
import { DockerConnectionPanel } from '@/components/runtime/DockerConnectionPanel';
import { createDockerIDEWorkspace, type DockerSelection } from '@/lib/work/docker-ide-workspace';
const empty:IDESourceDiscovery={ok:true,googleDrive:[],github:[],cloudflare:[],connectionPlugins:{googleDrive:null,github:null,cloudflare:null}};
const info:Record<IDEFileSourceId,string>={
  local:'Native machine filesystem and PTY via agentsamd',
  'browser-folder':'Browser File System Access folder; independent from the native machine runtime',
  github:'GitHub repositories from your existing Local Studio OAuth connection',
  r2:'Choose a bucket to open in Files.',
  drive:'Google Drive files authorized to this OAuth app',
  container:'Remote machines, containers and sandboxes through agentsamd or connected AgentSam provider plugins',
  docker:'Docker Engine; one local container option, not a requirement for other providers',
};
function r2BucketId(bucket: {name:string; jurisdiction:string}) {
  return bucket.jurisdiction + ':' + bucket.name;
}

export function RemoteFilesSource({source,onSelect,palette,hostConnected,active=true,toolbarContext,toolbarActions,hideSourceRail=false,explorerSide="right",editorStateKey,onNewTab}:{
  source:IDEFileSourceId;onSelect:(s:IDEFileSourceId)=>void;
  palette:AgentSamEditorPalette;hostConnected:boolean;active?:boolean;
  toolbarContext?:ReactNode;toolbarActions?:ReactNode;hideSourceRail?:boolean;
  explorerSide?:"left"|"right";editorStateKey?:string;onNewTab?:()=>void;
}){
  const [catalog,setCatalog]=useState<IDESourceDiscovery>(empty);
  const [loading,setLoading]=useState(false);
  const [monacoReady,setMonacoReady]=useState(false);
  const [monacoFailure,setMonacoFailure]=useState('');
  useEffect(()=>{
    let live=true;
    if(!import.meta.env.SSR){
      void import('./monaco-runtime').then(()=>{if(live)setMonacoReady(true);})
        .catch(e=>{if(live)setMonacoFailure(e instanceof Error?e.message:String(e));});
    }
    return ()=>{live=false;};
  },[]);
  const [error,setError]=useState('');
  const [account,setAccount]=useState('');
  const [bucket,setBucket]=useState('');
  const [buckets,setBuckets]=useState<Array<{name:string;jurisdiction:string}>>([]);
  const [bucketsLoading,setBucketsLoading]=useState(false);
  const [bucketRefresh,setBucketRefresh]=useState(0);
  const r2Accounts=useMemo(() => catalog.cloudflare.filter(connection =>
    connection.scopes.some(scope=>scope==='workers-r2.read'||scope==='workers-r2-bucket-item.read'),
  ), [catalog.cloudflare]);
  const [repos,setRepos]=useState<Array<{fullName:string;defaultBranch:string;private:boolean;canPush:boolean}>>([]);
  const [repository,setRepository]=useState('');
  const [branch,setBranch]=useState('');
  const [branches,setBranches]=useState<Array<{name:string;protected:boolean}>>([]);
  const [runtimeConnections,setRuntimeConnections]=useState<IDEPluginRuntimeConnection[]>([]);
  const [runtimeConnectionId,setRuntimeConnectionId]=useState('');
  const containerConnections=useMemo(()=>runtimeConnections.filter(connection=>(connection.execution_lane!=='local'||['container','sandbox','microvm','kubernetes'].includes(String(connection.substrate||'')))&&connection.operations.includes('filesystem.list')&&connection.operations.includes('filesystem.read')),[runtimeConnections]);
  const selectedRuntimeConnection=containerConnections.find(connection=>connection.id===runtimeConnectionId)||null;
  useEffect(()=>{if(source==='container'&&containerConnections.length===1&&!runtimeConnectionId)setRuntimeConnectionId(containerConnections[0]!.id);},[source,containerConnections,runtimeConnectionId]);
  const [dockerSelection,setDockerSelection]=useState<DockerSelection|null>(null);
  const refresh=useCallback(async()=>{
    setLoading(true);setError('');
    try{
      const [sources,runtimes]=await Promise.all([discoverIDESources(),listIDERuntimeConnections().catch(()=>[])]);
      setCatalog(sources);setRuntimeConnections(runtimes);
      if(runtimeConnectionId&&!runtimes.some(connection=>connection.id===runtimeConnectionId))setRuntimeConnectionId('');
    }catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{setLoading(false);}
  },[runtimeConnectionId]);
  useEffect(()=>{void refresh();},[refresh]);
  // Return from an OAuth popup/redirect without forcing users through Settings.
  useEffect(()=>{
    const onFocus=()=>{void refresh();};
    window.addEventListener('focus',onFocus);
    return ()=>window.removeEventListener('focus',onFocus);
  },[refresh]);
  useEffect(()=>{setAccount('');setBucket('');setBuckets([]);setRepos([]);setRepository('');setBranch('');setBranches([]);setRuntimeConnectionId('');setDockerSelection(null);setError('');},[source]);
  const accounts=source==='drive'?catalog.googleDrive:source==='github'?catalog.github:source==='r2'?r2Accounts:[];
  const selected=accounts.some(a=>a.account===account);
  useEffect(()=>{
    if(accounts.length===1 && !selected) setAccount(accounts[0]!.account);
  },[accounts,selected]);
  // Catalog refreshes must not rebuild an active document adapter unless the
  // selected authority/capabilities actually change.
  const repo=source==='github'?repos.find(item=>item.fullName===repository):undefined;
  const githubRepository=repo?.fullName||'';
  const githubBaseBranch=repo?.defaultBranch||'';
  const githubBranch=branch||githubBaseBranch;
  const githubCanPush=repo?.canPush===true;
  const selectedBucket=source==='r2'?buckets.find(item=>r2BucketId(item)===bucket):undefined;
  const selectedBucketName=selectedBucket?.name||'';
  const selectedBucketJurisdiction=selectedBucket?.jurisdiction||'default';
  const remote=useMemo(()=>{
    if(source==='docker')return dockerSelection?createDockerIDEWorkspace(dockerSelection):null;
    if(source==='container')return selectedRuntimeConnection?createProviderRuntimeIDEWorkspace(selectedRuntimeConnection):null;
    if(!selected)return null;
    if(source==='drive')return createRemoteIDEWorkspace({source:'drive',account});
    if(source==='github'&&githubRepository)return createRemoteIDEWorkspace({source:'github',account,repository:githubRepository,
      branch:githubBranch,baseBranch:githubBaseBranch,canPush:githubCanPush});
    if(source==='r2'&&selectedBucketName)return createRemoteIDEWorkspace({source:'r2',account,
      bucket:selectedBucketName,jurisdiction:selectedBucketJurisdiction});
    return null;
  },[source,account,selected,dockerSelection,selectedRuntimeConnection,githubRepository,githubBranch,githubBaseBranch,githubCanPush,selectedBucketName,selectedBucketJurisdiction]);
  const sources=useMemo<IDEFileSource[]>(()=>[
    {id:'local',label:'Local',state:hostConnected?'connected':'disconnected',detail:info.local},
    {id:'github',label:'GitHub',state:catalog.github?.length?'connected':'disconnected',detail:info.github},
    {id:'r2',label:'Cloudflare R2',state:r2Accounts.length?'connected':'disconnected',detail:info.r2},
    {id:'drive',label:'Drive',state:catalog.googleDrive.length?'connected':'disconnected',detail:info.drive},
    {id:'container',label:'Remote / Sandbox Runtimes',state:containerConnections.length?'connected':'disconnected',detail:info.container},
    {id:'docker',label:'Docker',state:dockerSelection?'connected':'disconnected',detail:info.docker},
  ],[hostConnected,catalog,dockerSelection,r2Accounts,containerConnections]);
  const connect=async()=>{
    setError('');
    try{
      // The current provider OAuth plugin comes from D1's agentsam_plugins.
      // Files cannot assemble its own provider URL or OAuth scope list.
      const plugins=catalog.connectionPlugins;
      const pluginId=source==='github'?plugins?.github
        :source==='drive'?plugins?.googleDrive
        :source==='r2'?plugins?.cloudflare:null;
      if(!pluginId)throw Error('No registered OAuth connection plugin was found for this source. Check installed connections.');
      const returnTo=window.location.pathname+window.location.search;
      // These are provider adapter requirements, not hardcoded OAuth scopes.
      // The connection service resolves them against the live D1 catalog and
      // Cloudflare asks the user to approve the resulting permission set.
      const requested=source==='r2'?{capabilities:['cloudflare.r2']}:{};
      const chosenAccount=selected && account
        ? (source==='drive'?'google_drive':source==='github'?'github':'cloudflare')+':'+account
        : undefined;
      const result=await beginLocalStudioRegisteredPluginOAuth(pluginId,returnTo,{
        ...requested,...(chosenAccount?{connectionId:chosenAccount}:{}),
      });
      if(!result.authorize_url)throw Error('oauth_authorization_url_unavailable');
      if(isPackagedDesktop())await openExternalUrl(result.authorize_url);
      else window.location.assign(result.authorize_url);
    }catch(e){setError(e instanceof Error?e.message:String(e));}
  };
  const [reposLoading,setReposLoading]=useState(false);
  const [repoRefresh,setRepoRefresh]=useState(0);
  useEffect(()=>{
    if(source!=='github'||!selected){setReposLoading(false);return;}
    let live=true;
    setReposLoading(true);setError('');
    void (async()=>{
      try{
        const all:Array<{fullName:string;defaultBranch:string;private:boolean;canPush:boolean}>=[];
        for(let page=1;page<=10;page++){
          const data=await listIDEGithubRepos(account,page);
          if(!live)return;
          all.push(...data.repositories);
          if(data.truncated||(page===10&&data.nextPage))throw Error('GitHub returned more than 1,000 repositories. Narrow your connected account.');
          if(!data.nextPage)break;
        }
        if(live)setRepos(all);
      }catch(e){if(live)setError(e instanceof Error?e.message:String(e));}
      finally{if(live)setReposLoading(false);}
    })();
    return ()=>{live=false;};
  },[source,selected,account,repoRefresh]);
  useEffect(()=>{
    if(source!=='github'||!selected||!repository)return;
    let live=true;
    setBranches([]);
    void (async()=>{
      try {
        const all:Array<{name:string;protected:boolean}>=[];
        for(let page=1;page<=10;page++){
          const result=await listIDEGithubBranches(account,repository,page);
          all.push(...result.branches);
          if(result.truncated)throw Error('Too many branches; narrow the GitHub repository.');
          if(!result.nextPage)break;
        }
        if(live)setBranches(all);
      }catch(e){if(live)setError(e instanceof Error?e.message:String(e));}
    })();
    return ()=>{live=false;};
  },[source,selected,account,repository]);
  useEffect(()=>{
    if(source!=='r2'||!selected){
      setBucketsLoading(false);
      return;
    }
    let live=true;
    setBucketsLoading(true);
    setError('');
    void (async()=>{
      const all=new Map<string,{name:string;jurisdiction:string}>();
      const cursors=new Set<string>();
      let cursor='';
      try{
        do {
          const page=await listIDER2Buckets(account,cursor);
          if(!live)return;
          for(const item of page.buckets)all.set(r2BucketId(item),item);
          cursor=page.cursor||'';
          if(cursor && cursors.has(cursor))throw Error('Cloudflare repeated a bucket cursor.');
          if(cursor)cursors.add(cursor);
        } while(cursor);
        setBuckets([...all.values()]);
      }catch(e){
        if(live)setError(e instanceof Error?e.message:String(e));
      }finally{
        if(live)setBucketsLoading(false);
      }
    })();
    return ()=>{live=false;};
  },[source,selected,account,bucketRefresh]);
  // Account OAuth and remote I/O stay in the host's connection/backend adapters.
  // The canonical AgentSamFilesystem only receives an authorized FileWorkspace.
  const workspaceId = remote?.documentScope || (source === 'docker' && dockerSelection
    ? ['docker',dockerSelection.context,dockerSelection.container,dockerSelection.root].join(':')
    : source === 'container' && selectedRuntimeConnection ? ['runtime',selectedRuntimeConnection.id].join(':')
    : [source,account,repository,branch,bucket].join(':'));
  const workspaceLabel = source === 'docker' ? 'Docker · '+dockerSelection?.container
    : source === 'container' ? [selectedRuntimeConnection?.provider,selectedRuntimeConnection?.name].filter(Boolean).join(' · ')
    : source === 'drive' ? 'Google Drive · '+account
    : source === 'github' ? 'GitHub · '+repository
    : 'R2 · '+(buckets.find(item=>r2BucketId(item)===bucket)?.name || '');
  const filesystemSources: AgentSamFilesystemSource[] = sources.map(item => item.id === source ? {
    ...item,
    workspace: monacoReady && !monacoFailure ? remote : null,
    workspaceId,
    workspaceLabel,
    context: {
      accountRef: account || undefined,
      repository: source === 'github' ? repository : undefined,
      branch: source === 'github' ? githubBranch || undefined : undefined,
      bucket: source === 'r2' ? buckets.find(item=>r2BucketId(item)===bucket)?.name : undefined,
      root: source === 'docker' ? dockerSelection?.root : source === 'container' ? selectedRuntimeConnection?.default_root ?? undefined : undefined,
      runtimeConnectionId: source === 'container' ? selectedRuntimeConnection?.id : undefined,
      runtimeProvider: source === 'container' ? selectedRuntimeConnection?.provider : undefined,
    },
    reconnect: source === 'docker'
      ? () => setDockerSelection(null) : source==='container' ? () => void refresh() : source==='r2'&&selected ? undefined : () => void connect(),
  } : item);
  return <div className="work-files-stage flex h-full min-h-0 flex-col">
    <AgentSamFilesystem
      sources={filesystemSources} sourceId={source} onSourceSelect={onSelect}
      palette={palette} showHostModes renderMarkdown={renderIDEWorkspaceMarkdown}
      toolbarContext={toolbarContext} toolbarActions={toolbarActions} hideSourceRail={hideSourceRail} explorerSide={explorerSide}
      editorStateKey={editorStateKey} onNewTab={onNewTab}
      error={error || monacoFailure || undefined}
      onContextChange={context => { if(active)window.dispatchEvent(new CustomEvent('agentsam:filesystem-context', {detail:context})); }}
      setup={<div className="min-w-0 text-xs">
        {remote&&!monacoReady?<p role="status">Initializing editor…</p>:null}
      <div className="mx-auto flex max-w-lg flex-col gap-4">
        <div><h2 className="text-base font-semibold">{sources.find(s=>s.id===source)?.label}</h2>
          <p className="mt-1 text-muted-foreground">{info[source]}</p></div>
        {source==='docker'?<DockerConnectionPanel onOpenWorkspace={setDockerSelection}/>:source==='container'?<div className="space-y-3">
          <div className="flex gap-2"><select aria-label="Container runtime connection" className="min-w-0 flex-1 rounded border border-border bg-background p-2" value={runtimeConnectionId} onChange={e=>setRuntimeConnectionId(e.target.value)}>
            <option value="">Choose a connected remote or sandbox runtime</option>
            {containerConnections.map(connection=><option key={connection.id} value={connection.id}>{connection.name} · {connection.provider||'Provider'} · {connection.execution_lane}</option>)}
          </select><button className="rounded border border-border px-3" disabled={loading} onClick={()=>void refresh()}>Refresh</button></div>
          {!containerConnections.length?<div className="space-y-2 text-muted-foreground"><p>No connected remote or sandbox runtime with filesystem access was found.</p><p>Connect a remote machine through agentsamd, or create/connect a container through an installed AgentSam provider plugin. Files will use that plugin's existing connection and permissions; no second OAuth setup is needed.</p><a className="underline" href="/admin/settings/plugins">Open AgentSam Plugins</a></div>:null}
          {selectedRuntimeConnection?<p className="text-muted-foreground">Using {selectedRuntimeConnection.provider||'provider'} through its existing AgentSam plugin installation. Supported operations: {selectedRuntimeConnection.operations.join(', ')}.</p>:null}
        </div>:(source==='drive'||source==='r2'||source==='github')?<>
          <div className="flex gap-2">
            <select aria-label="Connected provider account" className="min-w-0 flex-1 rounded border border-border bg-background p-2"
              value={selected?account:''} onChange={e=>{setAccount(e.target.value);setBucket('');setBuckets([]);setRepos([]);setRepository('');}}>
              <option value="">Choose connected account</option>
              {accounts.map(a=><option key={a.account} value={a.account}>{a.label||a.account}</option>)}
            </select>
            <button className="rounded border border-border px-3" disabled={loading || bucketsLoading}
              onClick={()=>{void refresh();if(source==='r2')setBucketRefresh(n=>n+1);}}>Refresh</button>
          </div>
          <div className="flex flex-wrap gap-2">
            {!(source==='r2'&&selected)&&<button className="rounded border border-border px-3 py-2" onClick={()=>void connect()}>
              {source==='drive'?'Connect Google Drive':source==='github'?'Connect GitHub':'Connect Cloudflare'}</button>}
            {source==='github'&&selected?<button className="rounded border border-border px-3 py-2" disabled={reposLoading} onClick={()=>setRepoRefresh(n=>n+1)}>{reposLoading?'Loading repositories…':'Refresh repositories'}</button>:null}
          </div>
          {!loading&&!accounts.length?<p className="text-muted-foreground">No authorized account found.</p>:null}
          {source==='drive'?<p className="text-muted-foreground">Drive's drive.file scope only exposes files this app is authorized to access. Files open as read-only text while conditional writes are being verified.</p>:null}
          {source==='github'&&selected&&!reposLoading&&!error&&!repos.length?<p role="status">No repositories available for this connection.</p>:null}
          {source==='github'&&repos.length?<label className="flex items-center gap-2">Repository
            <select className="min-w-0 flex-1 rounded border border-border bg-background p-2" value={repository} onChange={e=>{setRepository(e.target.value);setBranch('');setBranches([]);}}>
              <option value="">Choose a repository</option>
              {repos.map(repo=><option key={repo.fullName} value={repo.fullName}>{repo.fullName} · {repo.defaultBranch}{repo.canPush?'':' (read only)'}</option>)}
            </select></label>:null}
          {source==='github'&&repository?<label className="flex items-center gap-2">Branch
            <select className="min-w-0 flex-1 rounded border border-border bg-background p-2"
              value={branches.some(item=>item.name===branch)?branch:repos.find(item=>item.fullName===repository)?.defaultBranch||''}
              onChange={e=>setBranch(e.target.value)}>
              {repos.find(item=>item.fullName===repository)?.defaultBranch &&
                <option value={repos.find(item=>item.fullName===repository)!.defaultBranch}>Default · {repos.find(item=>item.fullName===repository)!.defaultBranch}</option>}
              {branches.filter(item=>item.name!==repos.find(repo=>repo.fullName===repository)?.defaultBranch)
                .map(item=><option key={item.name} value={item.name}>{item.name}{item.protected?' (protected)':''}</option>)}
            </select>
          </label>:null}
          {source==='r2'&&selected&&bucketsLoading?<p role="status">Loading R2 buckets…</p>:null}
          {source==='r2'&&selected&&!bucketsLoading&&!error&&!buckets.length?<p>No R2 buckets found for this account.</p>:null}
          {source==='r2'&&selected&&buckets.length?<label className="flex items-center gap-2">Bucket
            <select className="min-w-0 flex-1 rounded border border-border bg-background p-2" value={bucket}
              onChange={e=>setBucket(e.target.value)}><option value="">Choose bucket</option>
              {buckets.map(b=><option key={r2BucketId(b)} value={r2BucketId(b)}>{b.name}{b.jurisdiction==='default'?'':' ('+b.jurisdiction+')'}</option>)}
            </select></label>:null}
        </>:<p className="text-muted-foreground">Dockerize CLI creates and packages images; direct filesystem browsing requires a selected Docker host/container and an authorized root.</p>}
      </div>
          </div>
      }
    />
  </div>;
}
