//! Durable leases for disposable Local Code execution copies. Only the existing
//! app-owned scratch directory is used; user originals are never candidates.
const ROOT='~/.agentsam/attachment-runs';
const MANIFEST='.agentsam-lease.json';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH=/^[a-f0-9]{64}$/;
const CANDIDATE=/^\d+-[A-Za-z0-9_.-]{1,120}$/;
type Candidate={name:string;sha256:string};
type Lease={schema:'agentsam.attachment-lease.v1';accountId:string;runId:string;state:'active'|'released';files:Candidate[]};
type Io={
  write(route:string,method:string,body:Record<string,unknown>):Promise<Record<string,unknown>>;
  get(route:string,query:Record<string,string>):Promise<Record<string,unknown>>;
};
const encoder=new TextEncoder();
const hex=(bytes:BufferSource)=>Array.from(new Uint8Array(bytes as ArrayBuffer),b=>b.toString(16).padStart(2,'0')).join('');
async function digest(value:string){return hex(await crypto.subtle.digest('SHA-256',encoder.encode(value)));}
async function hmac(token:string){return crypto.subtle.importKey('raw',await crypto.subtle.digest('SHA-256',encoder.encode('agentsam-local-code-lease-v1\0'+token)),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);}
const validFile=(file:Candidate)=>file && typeof file.name==='string' && CANDIDATE.test(file.name) && HASH.test(file.sha256);
const pathFor=(runId:string)=>ROOT+'/'+runId;
function payload(lease:Lease){return JSON.stringify(lease);}
async function signed(lease:Lease,key:CryptoKey){
  const body=payload(lease);
  return JSON.stringify({body,signature:hex(await crypto.subtle.sign('HMAC',key,encoder.encode(body)))});
}
async function verified(content:string,accountId:string,runId:string,key:CryptoKey):Promise<Lease|null>{
  try{
    const record=JSON.parse(content);
    if(typeof record.body!=='string'||!HASH.test(record.signature))return null;
    const sig=Uint8Array.from(record.signature.match(/.{2}/g), (pair:string)=>parseInt(pair,16));
    if(!await crypto.subtle.verify('HMAC',key,sig,encoder.encode(record.body)))return null;
    const lease=JSON.parse(record.body) as Lease;
    if(lease.schema!=='agentsam.attachment-lease.v1'||lease.accountId!==accountId||lease.runId!==runId||
      !['active','released'].includes(lease.state)||!Array.isArray(lease.files)||lease.files.length>64||!lease.files.every(validFile))return null;
    return lease;
  }catch{return null;}
}
const notFound=(error:unknown)=>(error as {status?:number})?.status===404;

async function disposeReleased(io:Io,lease:Lease,manifestHash:string){
  if(lease.state!=='released')return false;
  const folder=pathFor(lease.runId);
  // Do not enter symlinked scratch roots or run directories, nor delete a
  // candidate that has become a symlink/directory or otherwise changed.
  let listing:Record<string,unknown>;
  try{
    for(const path of [ROOT,folder]){
      const result=await io.get('stat',{path});
      const entry=result.entry as {kind?:string;is_symlink?:boolean}|undefined;
      if(entry?.kind!=='directory'||entry.is_symlink)return false;
    }
    listing=await io.get('list',{path:folder,depth:'1',limit:'128'});
  }catch{return false;}
  if(!Array.isArray(listing.entries)||listing.truncated===true)return false;
  const entries=listing.entries;
  if(!entries.some(entry=>entry.name===MANIFEST&&entry.kind==='file'&&!entry.is_symlink))return false;
  let complete=true;
  for(const file of lease.files){
    const entry=entries.find(item=>item.name===file.name);
    if(entry && (entry.kind!=='file'||entry.is_symlink)){complete=false;continue;}
    try{await io.write('remove','DELETE',{path:folder+'/'+file.name,expected_sha256:file.sha256});}
    catch(error){if(!notFound(error))complete=false;}
  }
  if(!complete)return false;
  // Only remove our exact signed journal; never recursively delete a directory.
  try{await io.write('remove','DELETE',{path:folder+'/'+MANIFEST,expected_sha256:manifestHash});}
  catch(error){if(!notFound(error))return false;}
  await io.write('remove','DELETE',{path:folder}).catch(()=>{});
  return true;
}

export async function createLocalCodeLease(accountId:string,token:string,runId:string,io:Io){
  if(!accountId||!token||!UUID.test(runId))throw Error('invalid_local_code_lease');
  const key=await hmac(token);
  const lease:Lease={schema:'agentsam.attachment-lease.v1',accountId,runId,state:'active',files:[]};
  const folder=pathFor(runId);
  const manifest=folder+'/'+MANIFEST;
  let previous:string|undefined;
  async function save(){
    const content=await signed(lease,key), checksum=await digest(content);
    const receipt=await io.write(previous?'write':'create',previous?'PUT':'POST',{path:manifest,content,encoding:'text',mode:0o600,...(previous?{expected_sha256:previous}:{})});
    if(receipt.sha256!==checksum)throw Error('local_code_lease_receipt_invalid');
    previous=checksum;
  }
  await save();
  return {
    async register(name:string,sha256:string){
      if(lease.state!=='active'||!validFile({name,sha256})||lease.files.length>=64)throw Error('invalid_local_code_lease_candidate');
      lease.files.push({name,sha256});
      await save(); // journal before bytes are sent; lost receipts are recoverable.
    },
    async release(){
      // Only call on a terminal execution receipt or a pre-execution failure.
      // A crash or pending approval leaves an active journal, never age-evicted.
      if(lease.state==='released')return;
      lease.state='released';await save();
      if(previous)await disposeReleased(io,lease,previous);
    },
  };
}

/** Bounded restart reconciliation. Never trusts an unverified/malformed or
 * active manifest. Rotation of the machine credential conservatively retains
 * old journals rather than deleting data on unverifiable authority. */
export async function reconcileLocalCodeLeases(accountId:string,token:string,io:Io){
  if(!accountId||!token)return;
  const key=await hmac(token);
  let listing:Record<string,unknown>;
  try{
    const root=await io.get('stat',{path:ROOT});
    const entry=root.entry as {kind?:string;is_symlink?:boolean}|undefined;
    if(entry?.kind!=='directory'||entry.is_symlink)return;
    listing=await io.get('list',{path:ROOT,depth:'1',limit:'128'});
  }
  catch{return;}
  const dirs=Array.isArray(listing.entries)?listing.entries.filter(entry=>entry?.kind==='directory'&&UUID.test(entry.name)).slice(0,32):[];
  for(const entry of dirs){
    try{
      const file=await io.get('read',{path:pathFor(entry.name)+'/'+MANIFEST,max_bytes:'65536',encoding:'text'});
      if(typeof file.content!=='string'||typeof file.sha256!=='string'||await digest(file.content)!==file.sha256)continue;
      const lease=await verified(file.content,accountId,entry.name,key);
      if(lease?.state==='released')await disposeReleased(io,lease,file.sha256);
    }catch{/* Retain unreadable or unverified scratch state. */}
  }
}
