import { normalizeWorkspacePath, type FileWorkspace, type WorkspaceFile, type WorkspaceEntry } from '@inneranimalmedia/agentsam-ide/workspace';
type TemplateInput = {name:string; content:string; language?:string};
type Draft = {title:string; files:WorkspaceFile[]};
const prefix='agentsam:local-template-draft:';
export function localTemplateDraftEnabled(){return ['localhost','127.0.0.1','::1'].includes(location.hostname);}
export function saveTemplateDraft(id:string,title:string,files:TemplateInput[]){
 if(!localTemplateDraftEnabled()||!/^[-a-zA-Z0-9_]{1,160}$/.test(id)||!files.length||files.length>200)return false;
 const mapped=files.map(f=>({path:normalizeWorkspacePath(f.name),content:f.content,language:f.language,version:crypto.randomUUID()}));
 if(new Set(mapped.map(f=>f.path)).size!==mapped.length)throw Error('Duplicate template file paths');
 const record=JSON.stringify({title,files:mapped});if(record.length>4_000_000)throw Error('Template exceeds local draft storage limit');
 sessionStorage.setItem(prefix+id,record);return true;
}
export function readTemplateDraft(id:string):Draft|null{
 if(!localTemplateDraftEnabled()||!/^[-a-zA-Z0-9_]{1,160}$/.test(id))return null;
 try{const raw=sessionStorage.getItem(prefix+id);return raw?JSON.parse(raw) as Draft:null;}catch{return null;}
}
export function createTemplateDraftWorkspace(id:string):FileWorkspace{
 const load=()=>{const d=readTemplateDraft(id);if(!d)throw Error('Template draft no longer exists in this browser tab');return d;};
 const persist=(d:Draft)=>sessionStorage.setItem(prefix+id,JSON.stringify(d));
 const unsupported=async()=>{throw Error('This operation is not available for a local template draft');};
 return {
  configuration:{manualSave:true,capabilities:{create:false,rename:false,delete:false,search:true,history:false,restore:false,changes:false,snapshot:false}},
  async list(directory=''){
    const dir=directory?normalizeWorkspacePath(directory,'folder')+'/':'';
    const entries=new Map<string,WorkspaceEntry>();
    for(const f of load().files){if(!f.path.startsWith(dir))continue;const rest=f.path.slice(dir.length);if(!rest)continue;const head=rest.split('/')[0];const path=dir+head;entries.set(path,rest.includes('/')?{path,kind:'folder'}:{path,kind:'file',language:f.language});}
    return [...entries.values()];
  },
  async read(path){const file=load().files.find(f=>f.path===normalizeWorkspacePath(path));if(!file)throw Error('Template file not found');return {...file};},
  async write(path,content,expectedVersion,options){
    const d=load();const i=d.files.findIndex(f=>f.path===normalizeWorkspacePath(path));if(i<0)return {ok:false,code:'unavailable',message:'Open a repository to create new files'};
    const old=d.files[i];if(!options?.overwrite&&expectedVersion!==old.version)return {ok:false,code:'version_conflict',message:'Template draft changed',current:old};
    const file={...old,content,version:crypto.randomUUID()};d.files[i]=file;persist(d);return {ok:true,file};
  },
  create:unsupported,rename:unsupported,delete:unsupported,history:unsupported,restore:unsupported,
  async search(query){const q=query.toLowerCase();if(!q)return [];return load().files.flatMap(f=>f.content.split('\n').flatMap((line,i)=>{const c=line.toLowerCase().indexOf(q);return c<0?[]:[{path:f.path,line:i+1,column:c+1,preview:line.slice(0,240)}]})).slice(0,200);}
 };
}
