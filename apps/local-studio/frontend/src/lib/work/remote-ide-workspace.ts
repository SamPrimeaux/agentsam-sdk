/** Remote sources use the shared IDE's FileWorkspace contract, not a new editor. */
import { toWorkspaceChanges, mediaKindForPath, mimeTypeForPath, isTextPath, type FileWorkspace, type WorkspaceEntry, type WorkspaceFile, type WorkspaceGitStatus, type WorkspaceGitDiff } from '@inneranimalmedia/agentsam-ide/workspace';
import { languageFromPath } from '../utils.ts';
import { createRemoteLocatorCodec, type RemoteIDESelection } from './remote-workspace-locator.ts';
export type { RemoteIDESelection } from './remote-workspace-locator.ts';

export type IDESourceDiscovery = {
  ok: true;
  googleDrive: Array<{account:string;label:string}>;
  github: Array<{account:string;label:string}>;
  cloudflare: Array<{account:string;label:string;scopes:string[]}>;
  connectionPlugins: { googleDrive: string|null; github: string|null; cloudflare: string|null };
};
type RemoteEntry = {id:string; name:string; kind:'file'|'folder'; mimeType?:string; size?:number; version?:string; sha?:string; readonly?:boolean; canEdit?:boolean};
type RemoteListing = {ok:true;entries:RemoteEntry[];nextPageToken?:string|null;cursor?:string|null;truncated?:boolean};
type RemoteFile = {ok:true;file:{id:string;name:string;content:string;version:string;readonly:boolean;mimeType?:string;note?:string}};
type Repositories = {ok:true;repositories:Array<{fullName:string;defaultBranch:string;private:boolean;canPush:boolean}>;nextPage?:number|null;truncated?:boolean};
type GithubBranches = {ok:true;branches:Array<{name:string;protected:boolean}>;nextPage?:number|null;truncated?:boolean};
type GithubChanges = {ok:true;base:string;branch:string;ahead?:number;behind?:number;files:Array<{path:string;status:string;previous_path?:string|null;sha?:string|null;additions?:number|null;deletions?:number|null}>};
type GithubDiff = {ok:true;base:string;branch:string;file:{path:string;status:string;previous_path?:string|null;additions?:number|null;deletions?:number|null;patch:string|null;binary:boolean;originalText:string|null;modifiedText:string|null}};
type Buckets = {ok:true;buckets:Array<{name:string;jurisdiction:string}>;cursor?:string|null};
type Containers = {ok:true;applications:Array<{id:string;name:string;instances?:unknown}>;filesystemAvailable:false;note:string};
export type IDEPluginRuntimeConnection = {id:string;name:string;execution_lane:'local'|'remote'|'sandbox';provider:string|null;provider_product:string|null;substrate:string|null;runtime_adapter:string;transport:string;status:string;health_status:string;default_root:string|null;operations:string[]};
type ErrorResponse = {ok:false;error:string};

export async function remoteIdeRequest<T>(url:string,method:'GET'|'POST'|'PUT'='GET',payload?:unknown):Promise<T> {
  if(!url.startsWith('/api/work/ide/'))throw Error('remote_ide_path_invalid');
  const response=await fetch(url,{method,credentials:'same-origin',headers:{accept:'application/json',...(payload?{'content-type':'application/json'}:{})},...(payload?{body:JSON.stringify(payload)}:{})});
  const body=await response.json().catch(()=>({ok:false,error:'ide_remote_invalid_response'})) as T & ErrorResponse;
  if(!response.ok||body.ok===false)throw Error(body.error||'ide_remote_unavailable');
  return body;
}
export function discoverIDESources(){return remoteIdeRequest<IDESourceDiscovery>('/api/work/ide/sources');}
export function listIDEGithubRepos(account:string,page=1) {
  return remoteIdeRequest<Repositories>('/api/work/ide/github/repos?'+new URLSearchParams({account,page:String(page)}));
}
export function listIDEGithubBranches(account:string,repo:string,page=1) {
  return remoteIdeRequest<GithubBranches>('/api/work/ide/github/branches?'+new URLSearchParams({account,repo,page:String(page)}));
}
export function listIDER2Buckets(account:string,cursor='') {
  const params=new URLSearchParams({account});
  if(cursor)params.set('cursor',cursor);
  return remoteIdeRequest<Buckets>('/api/work/ide/r2/buckets?'+params);
}
export function listIDEContainers(account:string) {
  return remoteIdeRequest<Containers>('/api/work/ide/containers/applications?account='+encodeURIComponent(account));
}

export async function listIDERuntimeConnections(lane?:string) {
  const params=new URLSearchParams();if(lane)params.set('lane',lane);
  const query=params.toString();
  const result=await remoteIdeRequest<{ok:true;connections:IDEPluginRuntimeConnection[]}>('/api/work/ide/runtime/connections'+(query?'?'+query:''));
  return result.connections;
}

async function invokeIDERuntime(connection:IDEPluginRuntimeConnection,operation:string,input:Record<string,unknown>={}) {
  const response=await remoteIdeRequest<{ok:true;result:Record<string,any>}>('/api/work/ide/runtime/operation','POST',{
    lane:connection.execution_lane,connection_id:connection.id,operation,input,
  });
  const result=response.result;
  if(!result||result.ok===false)throw Error(String(result?.error?.code||result?.error||'runtime_operation_failed'));
  return result;
}

function runtimeRelativePath(value:string,root:string|null) {
  let normalized=String(value||'').replace(/\\/g,'/');
  const base=String(root||'').replace(/\\/g,'/').replace(/\/+$/,'');
  if(base&&normalized.startsWith(base+'/'))normalized=normalized.slice(base.length+1);
  normalized=normalized.replace(/^\/+|\/+$/g,'');
  if(!normalized||normalized.split('/').some(part=>!part||part==='.'||part==='..'))throw Error('runtime_filesystem_path_invalid');
  return normalized;
}

export function createProviderRuntimeIDEWorkspace(connection:IDEPluginRuntimeConnection):FileWorkspace {
  const operations=new Set(connection.operations||[]);
  const base=connection.default_root||undefined;
  const knownKinds=new Map<string,'file'|'folder'>();
  const writable=operations.has('filesystem.write');
  const canCreate=operations.has('filesystem.create');
  const canRename=operations.has('filesystem.rename');
  const canDelete=operations.has('filesystem.remove');
  const canSearch=operations.has('filesystem.search');
  const canGitStatus=operations.has('git.status');
  const canGitDiff=operations.has('git.diff');
  const unavailable=()=>{throw Error('runtime_operation_unsupported');};
  const list=async(directory?:string):Promise<WorkspaceEntry[]>=>{
    const folder=directory&&directory!=='.'?runtimeRelativePath(directory,null):'';
    const result=await invokeIDERuntime(connection,'filesystem.list',{path:folder||'.',base,depth:5,limit:500});
    const listedRoot=typeof result.root==='string'?result.root.replace(/\\/g,'/').replace(/\/+$/,''):null;
    const entries=Array.isArray(result.entries)?result.entries:[];
    return entries.flatMap((item:any)=>{
      const kind=item.kind==='directory'||item.kind==='folder'?'folder':item.kind==='file'?'file':null;
      if(!kind||!item.path)return [];
      let filePath:string;
      try{
        const entryPath=String(item.path).replace(/\\/g,'/');
        if(listedRoot!==null&&entryPath.startsWith(listedRoot+'/')){
          const child=runtimeRelativePath(entryPath,listedRoot);
          filePath=folder?folder+'/'+child:child;
        }else{
          filePath=runtimeRelativePath(entryPath,base||null);
        }
      }catch{return [];}
      knownKinds.set(filePath,kind);
      return [{path:filePath,kind,size:Number(item.bytes??item.size)||0,readonly:kind==='file'?!writable:!canCreate,canRename,canDelete,language:kind==='file'?languageFromPath(filePath):undefined}];
    });
  };
  const read=async(filePath:string):Promise<WorkspaceFile>=>{
    const safe=runtimeRelativePath(filePath,null);
    const result=await invokeIDERuntime(connection,'filesystem.read',{path:safe,base,encoding:'text',max_bytes:16*1024*1024});
    const content=typeof result.content==='string'?result.content:typeof result.text==='string'?result.text:null;
    const version=String(result.sha256||result.version||'');
    if(content===null||!version)throw Error('runtime_file_version_or_content_missing');
    return {path:safe,content,version,language:languageFromPath(safe),readonly:!writable,canRename,canDelete};
  };
  return {
    list,read,
    async preview(filePath) {
      if(!operations.has('filesystem.preview'))return null;
      const result=await invokeIDERuntime(connection,'filesystem.preview',{path:runtimeRelativePath(filePath,null),base});
      const encoded=result.content_base64??result.base64??(result.encoding==='base64'?result.content:null);
      if(typeof encoded!=='string')return null;
      const bytes=Uint8Array.from(atob(encoded),char=>char.charCodeAt(0));
      const contentType=String(result.content_type||result.mime_type||mimeTypeForPath(filePath)||'application/octet-stream');
      const kind=mediaKindForPath(filePath,contentType)||'binary';
      const url=URL.createObjectURL(new Blob([bytes],{type:contentType}));
      return {kind,url,contentType,size:Number(result.bytes)||bytes.byteLength,version:String(result.sha256||''),release:()=>URL.revokeObjectURL(url)};
    },
    async write(filePath,content,expectedVersion) {
      if(!writable)return {ok:false,code:'readonly',message:'This provider connection is read-only.'};
      try{
        const result=await invokeIDERuntime(connection,'filesystem.write',{path:runtimeRelativePath(filePath,null),base,content,expected_sha256:expectedVersion});
        const version=String(result.sha256||result.version||'');
        if(!version)throw Error('runtime_file_version_missing');
        return {ok:true,file:{path:filePath,content,version,language:languageFromPath(filePath)}};
      }catch(error){const code=error instanceof Error?error.message:'runtime_write_failed';return {ok:false,code,message:code==='version_conflict'?'The remote file changed since it was opened. Reload before saving.':code};}
    },
    async create(filePath,kind) {
      if(!canCreate)return unavailable();
      const safe=runtimeRelativePath(filePath,null);
      await invokeIDERuntime(connection,'filesystem.create',{path:safe,base,kind:kind==='folder'?'directory':'file'});
      knownKinds.set(safe,kind);
      return {path:safe,kind,readonly:!writable,canRename,canDelete,size:0};
    },
    async rename(filePath,destination) {
      if(!canRename)return unavailable();
      const source=runtimeRelativePath(filePath,null),target=runtimeRelativePath(destination,null);
      const kind=knownKinds.get(source)||'file';
      await invokeIDERuntime(connection,'filesystem.rename',{path:source,new_path:target,base});
      knownKinds.delete(source);knownKinds.set(target,kind);
      return {path:target,kind,readonly:!writable,canRename,canDelete};
    },
    async delete(filePath,expectedVersion) {
      if(!canDelete)return unavailable();
      const safe=runtimeRelativePath(filePath,null);
      await invokeIDERuntime(connection,'filesystem.remove',{path:safe,base,expected_sha256:expectedVersion});
      knownKinds.delete(safe);
    },
    async search(query) {
      if(!canSearch)return unavailable();
      const result=await invokeIDERuntime(connection,'filesystem.search',{query,base,limit:200});
      return Array.isArray(result.hits)?result.hits:[];
    },
    async history(){return unavailable();},
    async restore(){return unavailable();},
    ...(canGitStatus?{async gitStatus():Promise<WorkspaceGitStatus>{
      const result=await invokeIDERuntime(connection,'git.status',{cwd:base});
      return (result.status||result) as WorkspaceGitStatus;
    }}:{}),
    ...(canGitDiff?{async gitDiff(filePath:string):Promise<WorkspaceGitDiff>{
      const result=await invokeIDERuntime(connection,'git.diff',{cwd:base,path:runtimeRelativePath(filePath,null)});
      return (result.diff||result) as WorkspaceGitDiff;
    }}:{}),
    ...(canGitStatus?{async changes(){const result=await invokeIDERuntime(connection,'git.status',{cwd:base});return result.status?.files||result.files||[];}}:{}),
    configuration:{
      readonly:!writable,
      manualSave:true,
      capabilities:{create:canCreate,rename:canRename,delete:canDelete,search:canSearch,history:false,restore:false,
        changes:canGitStatus,gitStatus:canGitStatus,gitDiff:canGitDiff,snapshot:false},
    },
  };
}

function disabled():never {throw Error('This provider is read-only until version-safe writes are supported.');}
export function createRemoteIDEWorkspace(selection:RemoteIDESelection):FileWorkspace {
  const codec=createRemoteLocatorCodec(selection);
  // Metadata is an optimization only. Every issued locator carries enough
  // provider identity to read/list/save after this adapter is reconstructed.
  const metadata=new Map<string,{displayName:string;readonly:boolean;mimeType?:string;size?:number;version?:string}>();
  const base = selection.source==='drive'
    ? '/api/work/ide/drive/'
    : selection.source==='github' ? '/api/work/ide/github/' : '/api/work/ide/r2/';
  const displayPath=(path:string)=>codec.displayPath(path,key=>metadata.get(key)?.displayName);
  const providerPath=(path:string)=>codec.resolve(path).id;
  const providerReadonly=()=>selection.source==='r2'||(selection.source==='github'&&!selection.canPush);
  function fileParams(id:string,preview=false) {
    const params=new URLSearchParams({account:selection.account,...(preview?{preview:'1'}:{})});
    if(selection.source==='drive')params.set('id',id);
    else if(selection.source==='github'){
      params.set('repo',selection.repository||'');params.set('branch',selection.branch||'');params.set('path',id);
    }else{
      params.set('bucket',selection.bucket||'');params.set('key',id);
      if(selection.jurisdiction)params.set('jurisdiction',selection.jurisdiction);
    }
    return params;
  }
  async function list(directory?:string):Promise<WorkspaceEntry[]> {
    const parent=directory||'';
    const folder=parent?codec.resolve(parent,'folder'):null;
    const request=(cursor:string)=> {
      if(selection.source==='drive'){
        const params=new URLSearchParams({account:selection.account,folder:folder?.id||'root'});
        if(cursor)params.set('page',cursor);
        return remoteIdeRequest<RemoteListing>(base+'files?'+params);
      }
      if(selection.source==='github')return remoteIdeRequest<RemoteListing>(base+'tree?'+new URLSearchParams({account:selection.account,repo:selection.repository||'',branch:selection.branch||'',path:folder?.id||''}));
      const params=new URLSearchParams({account:selection.account,bucket:selection.bucket||'',prefix:folder?.id||''});
      if(selection.jurisdiction)params.set('jurisdiction',selection.jurisdiction);
      if(cursor)params.set('cursor',cursor);
      return remoteIdeRequest<RemoteListing>(base+'objects?'+params);
    };
    const entries:WorkspaceEntry[]=[];
    const seen=new Set<string>(),cursors=new Set<string>();
    let cursor='';
    for(let page=0;page<10;page++){
      const result=await request(cursor);
      for(const item of result.entries){
        if(!item.id||!item.name || !['file','folder'].includes(item.kind))continue;
        const {path}=codec.child(parent,item);
        if(seen.has(path))continue;
        seen.add(path);
        const readonly=providerReadonly()||(selection.source==='drive'&&item.readonly!==false);
        metadata.set(path,{displayName:item.name,readonly,mimeType:item.mimeType,size:item.size,version:item.version||item.sha});
        entries.push({path,kind:item.kind,displayName:item.name,readonly,language:languageFromPath(item.name),size:item.size});
      }
      cursor=selection.source==='drive'?result.nextPageToken||'':selection.source==='r2'?result.cursor||'':'';
      if(!cursor) return entries;
      if(cursors.has(cursor))throw Error('Provider repeated a directory cursor. Refresh Files and retry.');
      cursors.add(cursor);
    }
    throw Error('Provider folder contains more than 1,000 entries. Narrow your selection; results were not partially loaded.');
  }
  const read=async(path:string):Promise<WorkspaceFile>=>{
    const item=codec.resolve(path,'file');
    const result=await remoteIdeRequest<RemoteFile>(base+'file?'+fileParams(item.id));
    if(result.file.id!==item.id||!result.file.version)throw Error('Provider returned an invalid file identity or version.');
    const displayName=result.file.name||item.name;
    const readonly=result.file.readonly||providerReadonly();
    metadata.set(path,{...metadata.get(path),displayName,readonly,mimeType:result.file.mimeType||metadata.get(path)?.mimeType,version:result.file.version});
    return {path,content:result.file.content,version:result.file.version,
      language:languageFromPath(displayName),displayName,readonly,canRename:false,canDelete:false};
  };
  async function driveMetadata(path:string) {
    const cached=metadata.get(path);
    if(cached)return cached;
    const item=codec.resolve(path,'file');
    const params=fileParams(item.id);params.set('metadata','1');
    const {file}=await remoteIdeRequest<{ok:true;file:{id:string;name:string;mimeType?:string;version?:string;size?:number;readonly:boolean}}>(base+'file?'+params);
    if(file.id!==item.id)throw Error('Provider returned an invalid file identity.');
    const meta={displayName:file.name,readonly:file.readonly,mimeType:file.mimeType,version:file.version,size:file.size};
    metadata.set(path,meta);
    return meta;
  }
  function changePath(path:string) {return codec.providerFilePath(path);}
  function scopedChanges(files:GithubChanges['files']) {
    return toWorkspaceChanges({files}).map(change=>({...change,path:changePath(change.path),
      ...(change.previousPath?{previousPath:changePath(change.previousPath)}:{})}));
  }
  return {
    documentScope:codec.scope,
    displayPath,providerPath,
    list, read,
    async preview(path) {
      const item=codec.resolve(path,'file');
      const meta=selection.source==='drive'?await driveMetadata(path):metadata.get(path);
      const displayName=meta?.displayName||item.name;
      const nativeDoc=meta?.mimeType==='application/vnd.google-apps.document';
      const contentType=nativeDoc?'application/pdf':mimeTypeForPath(displayName,meta?.mimeType);
      const kind=nativeDoc?'pdf':mediaKindForPath(displayName,contentType);
      if(!kind&&isTextPath(displayName,contentType))return null;
      // Unknown extensions get a text-read attempt first. A binary-only provider
      // response then falls through to its authenticated streaming preview route.
      if(!kind){
        try{await read(path);return null;}
        catch(error){
          if(!/binary|415|file_too_large|not.?text|unsupported/i.test(String(error)))throw error;
        }
      }
      const url=base+'file?'+fileParams(item.id,true);
      if(!url.startsWith('/api/work/ide/'))throw Error('remote_ide_path_invalid');
      return {kind:kind||'binary',url,contentType,size:meta?.size,version:meta?.version||item.id,displayName};
    },
    async write(path,content,expectedVersion){
      if(providerReadonly())return {ok:false,code:'readonly',message:'Provider writes are unavailable.'};
      if(!expectedVersion)return {ok:false,code:'missing_version',message:'Select a writable file and save against its last verified provider version.'};
      try{
        const item=codec.resolve(path,'file');
        const meta=selection.source==='drive'?await driveMetadata(path):metadata.get(path);
        if(meta?.readonly)return {ok:false,code:'readonly',message:'This provider file is read-only.'};
        // Keep the original expected version on reconstruction. Never replace it
        // with the metadata cache's latest version, or a stale draft could win.
        const body=selection.source==='drive'
          ? {id:item.id,content,expectedVersion}
          : {path:item.id,branch:selection.branch,content,expectedSha:expectedVersion};
        const result=await remoteIdeRequest<RemoteFile>(base+'file?'+fileParams(item.id),'PUT',body);
        if(result.file.id!==item.id||!result.file.version)throw Error('Provider returned an invalid file identity or version.');
        const displayName=result.file.name||meta?.displayName||item.name;
        const readonly=result.file.readonly||providerReadonly();
        metadata.set(path,{...meta,displayName,readonly,version:result.file.version});
        return {ok:true,file:{path,content,version:result.file.version,language:languageFromPath(displayName),displayName,readonly,canRename:false,canDelete:false}};
      }catch(error){const code=error instanceof Error?error.message:'provider_write_failed';
        return {ok:false,code,message:code==='version_conflict'?'Provider file changed since opening. Compare and reload before saving.':code};}
    },
    ...(selection.source==='github' && selection.baseBranch ? {
      async gitStatus():Promise<WorkspaceGitStatus> {
        const params=new URLSearchParams({
          account:selection.account,repo:selection.repository||'',
          branch:selection.branch||'',base:selection.baseBranch||'',
        });
        const result=await remoteIdeRequest<GithubChanges>(base+'changes?'+params);
        const files=scopedChanges(result.files);
        return {
          scope:'branch_compare',branch:result.branch,base:result.base,upstream:null,
          ahead:Number(result.ahead)||0,behind:Number(result.behind)||0,
          stagedCount:0,unstagedCount:0,untrackedCount:0,
          additions:files.reduce((total,file)=>total+(typeof file.additions==='number'?file.additions:0),0),
          deletions:files.reduce((total,file)=>total+(typeof file.deletions==='number'?file.deletions:0),0),
          files,
        };
      },
      async gitDiff(path:string):Promise<WorkspaceGitDiff> {
        const params=new URLSearchParams({
          account:selection.account,repo:selection.repository||'',
          branch:selection.branch||'',base:selection.baseBranch||'',path:codec.resolve(path,'file').id,
        });
        const result=await remoteIdeRequest<GithubDiff>(base+'changes?'+params);
        const normalized=toWorkspaceChanges({files:[result.file]})[0];
        return {
          path:changePath(result.file.path),status:normalized?.status||'modified',
          previousPath:normalized?.previousPath?changePath(normalized.previousPath):null,staged:false,unstaged:false,
          additions:typeof result.file.additions==='number'?result.file.additions:null,
          deletions:typeof result.file.deletions==='number'?result.file.deletions:null,
          binary:result.file.binary,truncated:false,patch:result.file.patch,
          originalText:result.file.originalText,modifiedText:result.file.modifiedText,
        };
      },
      async changes() {
        const params=new URLSearchParams({account:selection.account,repo:selection.repository||'',branch:selection.branch||'',base:selection.baseBranch||''});
        const result=await remoteIdeRequest<GithubChanges>(base+'changes?'+params);
        return scopedChanges(result.files);
      },
    } : {}),
    async create(){return disabled();},async rename(){return disabled();},async delete(){return disabled();},
    async search(){return disabled();},async history(){return disabled();},async restore(){return disabled();},
    configuration:{
      readonly:selection.source==='r2'||(selection.source==='github'&&!selection.canPush),
      manualSave:selection.source==='drive',
      capabilities:{create:false,rename:false,delete:false,search:false,history:false,restore:false,
        changes:selection.source==='github'&&Boolean(selection.baseBranch),gitStatus:selection.source==='github'&&Boolean(selection.baseBranch),gitDiff:selection.source==='github'&&Boolean(selection.baseBranch),snapshot:false},
    },
  };
}
