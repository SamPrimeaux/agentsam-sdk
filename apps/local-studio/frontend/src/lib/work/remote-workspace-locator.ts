/**
 * Reconstructible tree/document references. A workspace path is an internal
 * identity, not the display label or a bearer capability. The Worker still
 * authorizes every operation against the selected provider connection.
 */
export type RemoteIDESelection = {source:'drive'|'r2'|'github';account:string;bucket?:string;jurisdiction?:string;repository?:string;branch?:string;baseBranch?:string;canPush?:boolean};
type Kind = 'file'|'folder';
export type RemoteLocator = {path:string;id:string;kind:Kind;name:string;parents:string[]};

export function remoteWorkspaceIdentity(selection:RemoteIDESelection):string {
  const scope=selection.source==='github'
    ? [selection.source,selection.account,selection.repository||'',selection.branch||'']
    : selection.source==='r2'
      ? [selection.source,selection.account,selection.bucket||'',selection.jurisdiction||'default']
      : [selection.source,selection.account];
  return JSON.stringify(scope);
}
function scopeTag(scope:string) {
  // Exact, reversible namespace (not a shortened hash or an authorization
  // token). Do not expose this in filenames or external provider requests.
  const bytes=new TextEncoder().encode(scope);
  return 'r1-'+btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')+'~';
}
const invalid=()=>Error('This file reference is no longer valid for the selected provider workspace. Select it again from Files.');
const driveIdOk=(id:string)=>/^[A-Za-z0-9_-]{1,180}$/.test(id);
function segment(kind:Kind,value:string) {
  return (kind==='folder'?'d':'f')+'~'+encodeURIComponent(value);
}
function validName(name:string) {
  return Boolean(name&&name!=='.'&&name!=='..'&&!name.includes('/')&&!name.includes('\0'));
}
export function createRemoteLocatorCodec(selection:RemoteIDESelection) {
  const scope=remoteWorkspaceIdentity(selection);
  const prefix=scopeTag(scope);
  function resolve(path:string, expectedKind?:Kind):RemoteLocator {
    if(typeof path!=='string'||!path.startsWith(prefix)||path.length>4096)throw invalid();
    const parts=path.slice(prefix.length).split('/');
    const values:string[]=[];
    let kind:Kind='folder';
    for(const [i,part] of parts.entries()){
      if(!/^[df]~.+$/.test(part))throw invalid();
      kind=part.startsWith('d~')?'folder':'file';
      if(kind==='file'&&i!==parts.length-1)throw invalid();
      let value:string;
      try{value=decodeURIComponent(part.slice(2));}catch{throw invalid();}
      if(segment(kind,value)!==part)throw invalid();
      if(selection.source==='drive'?!driveIdOk(value):!validName(value)||selection.source==='github'&&value.includes('\\'))throw invalid();
      values.push(value);
    }
    if(expectedKind&&kind!==expectedKind)throw invalid();
    const id=selection.source==='drive'?values.at(-1)!:values.join('/')+(selection.source==='r2'&&kind==='folder'?'/':'');
    return {path,id,kind,name:selection.source==='drive'?'':values.at(-1)!,parents:parts.slice(0,-1).map((_,i)=>prefix+parts.slice(0,i+1).join('/'))};
  }
  function child(parent:string,item:{id:string;name:string;kind:Kind}):RemoteLocator {
    const folder=parent?resolve(parent,'folder'):null;
    let value:string;
    if(selection.source==='drive'){
      if(!driveIdOk(item.id))throw invalid();
      value=item.id;
    }else{
      if(!validName(item.name))throw invalid();
      const expected=(folder?folder.id.replace(/\/$/,'')+'/':'')+item.name+(selection.source==='r2'&&item.kind==='folder'?'/':'');
      if(item.id!==expected)throw invalid();
      value=item.name;
    }
    return resolve((parent?parent+'/':prefix)+segment(item.kind,value),item.kind);
  }
  function providerFilePath(id:string):string {
    if(selection.source==='drive')throw invalid();
    const parts=id.split('/');
    if(parts.some(part=>!validName(part)))throw invalid();
    const path=prefix+parts.map((part,i)=>segment(i===parts.length-1?'file':'folder',part)).join('/');
    return resolve(path,'file').path;
  }
  function displayPath(path:string, cachedName:(path:string)=>string|undefined=()=>undefined):string {
    try{
      const located=resolve(path);
      const all=[...located.parents,path];
      return all.map(candidate=>{
        const ref=resolve(candidate);
        return cachedName(candidate)||ref.name||(ref.kind==='folder'?'Provider folder':'Provider file');
      }).join('/');
    }catch{return 'Provider file';}
  }
  return {scope,resolve,child,providerFilePath,displayPath};
}
