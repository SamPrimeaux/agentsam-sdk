import { createLocalCodeLease, reconcileLocalCodeLeases } from './local-code-lease.ts';
import type { ChatAttachmentReference } from '@/lib/content/chat-images';
import { isDeviceOriginalUnavailable } from '../content/chat-attachment-custody.ts';

// Compatibility fallback for older daemons that only accept JSON writes.
// Binary-capable daemons enforce destination capacity independently.
const MAX_NATIVE_ATTACHMENT_BYTES = 29 * 1024 * 1024;
const MAX_NATIVE_ATTACHMENT_TOTAL = 128 * 1024 * 1024;

type FileRequest = (route: string, method: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>;
type BinaryCreate = (path: string, blob: Blob, sha256: string, signal: AbortSignal) => Promise<Record<string, unknown>>;
type AttachmentReader = (ref: ChatAttachmentReference, accountId: string, signal?: AbortSignal) => Promise<Blob>;

export function safeAttachmentFilename(name: string): string {
  const safe = name.normalize('NFKC').replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/^\.+/, '').slice(-120);
  return safe || 'attachment';
}

/** Stage original bytes through the existing paired daemon, outside the repository.
 * Paths are generated locally, never accepted from the model or the attachment.
 */
export async function materializeLocalCodeAttachments(
  refs: ChatAttachmentReference[], accountId: string, token: string, signal: AbortSignal,
  deps?: { request: FileRequest; read: AttachmentReader; binaryCreate?: BinaryCreate },
  options?: { optionalMissing?: ReadonlySet<string> },
) {
  const unique = [...new Map(refs.map(ref=>[ref.id,ref])).values()];
  if (unique.length && !accountId) throw new Error('Select an account before staging attachments.');
  if (unique.some(ref=>ref.source.accountId&&ref.source.accountId!==accountId)) throw new Error('Attachment belongs to a different account.');
  if (unique.some(ref=>!Number.isSafeInteger(ref.size)||ref.size<=0)) throw new Error('Invalid original attachment size.');
  if (!unique.length) return {files:new Map<string,{name:string;path:string;mimeType:string;size:number}>(),missing:new Set<string>(),cleanup:async()=>{}};
  // Discover the negotiated capability before staging anything. A failed or
  // interrupted binary write is never retried via a different transport.
  let binaryCreate=deps?.binaryCreate;
  if (!deps) {
    const {agentsamdFetch}=await import('./agentsamd-client');
    const capabilities=await agentsamdFetch('/v1/fs/capabilities',{signal},{token});
    if (capabilities.ok && (await capabilities.json()).binary_create===true) {
      binaryCreate=async(path,blob,sha256,requestSignal)=>{
        const query=new URLSearchParams({path,bytes:String(blob.size),sha256});
        const response=await agentsamdFetch('/v1/fs/create?'+query,{method:'POST',headers:{'content-type':'application/octet-stream'},body:blob,signal:requestSignal},{token});
        const receipt=await response.json().catch(()=>null);
        if(!response.ok||receipt?.ok!==true)throw new Error('Local binary attachment transfer failed: '+String(receipt?.error?.code||response.status));
        return receipt;
      };
    } else if (!capabilities.ok && capabilities.status!==404) {
      throw new Error('Could not discover local filesystem transfer capabilities.');
    }
  }
  if (!binaryCreate && (unique.some(ref=>ref.size>MAX_NATIVE_ATTACHMENT_BYTES)
      || unique.reduce((sum,ref)=>sum+ref.size,0)>MAX_NATIVE_ATTACHMENT_TOTAL)) {
    throw new Error('Local Code attachment transfer exceeds the legacy daemon limit. Update the machine runtime to use binary transfers.');
  }
  const request:FileRequest=deps?.request??(async (route,method,body,requestSignal)=>{
    const { agentsamdFetch }=await import('./agentsamd-client');
    const response=await agentsamdFetch('/v1/fs/'+route,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:requestSignal},{token});
    const receipt=await response.json().catch(()=>null);
    if(!response.ok||receipt?.ok!==true)throw Object.assign(new Error('Local attachment '+route+' failed: '+String(receipt?.error?.code||response.status)),{status:response.status});
    return receipt;
  });
  const read:AttachmentReader=deps?.read??(async(ref,account,readSignal)=>{const {readChatAttachment}=await import('@/lib/content/chat-images');return readChatAttachment(ref,account,readSignal);});
  const runId=crypto.randomUUID();
  const folder='~/.agentsam/attachment-runs/'+runId;
  const io = deps ? null : {
    write: (route:string,method:string,body:Record<string,unknown>)=>request(route,method,body),
    get: async(route:string,query:Record<string,string>)=>{
      const {agentsamdFetch}=await import('./agentsamd-client');
      const response=await agentsamdFetch('/v1/fs/'+route+'?'+new URLSearchParams(query),{signal},{token});
      const result=await response.json().catch(()=>null);
      if(!response.ok||result?.ok!==true)throw Object.assign(Error('lease_read_failed'),{status:response.status});
      return result;
    },
  };
  if(io)await reconcileLocalCodeLeases(accountId,token,io);
  const written: Array<{path:string;sha256:string}>=[];
  const files=new Map<string,{name:string;path:string;mimeType:string;size:number}>();
  const missing=new Set<string>();
  await request('mkdir','POST',{path:folder,recursive:true,mode:0o700},signal);
  const lease=io?await createLocalCodeLease(accountId,token,runId,io):null;
  const cleanup=async()=>{
    if(lease){await lease.release().catch(()=>{});return;}
    // Never recursively remove files or overwrite agent-modified attachments.
    for(const item of written)await request('remove','DELETE',{path:item.path,expected_sha256:item.sha256}).catch(()=>{});
    await request('remove','DELETE',{path:folder}).catch(()=>{});
  };
  try{
    for(const [index,ref] of unique.entries()){
      if(signal.aborted)throw new DOMException('Aborted','AbortError');
      let blob: Blob;
      try { blob=await read(ref,accountId,signal); }
      catch (error) {
        if (!options?.optionalMissing?.has(ref.id) || !isDeviceOriginalUnavailable(error)) throw error;
        missing.add(ref.id);
        continue;
      }
      if(blob.size!==ref.size)throw new Error('Original attachment size changed: '+ref.name);
      // Remote refs already carry the original digest. Let the native data
      // plane verify it while streaming, without another full JS byte buffer.
      const bytes=binaryCreate&&ref.sha256?null:new Uint8Array(await blob.arrayBuffer());
      const hash=bytes?Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join(''):ref.sha256!;
      if(ref.sha256&&ref.sha256!==hash)throw new Error('Original attachment digest changed: '+ref.name);
      const name=(index+1)+'-'+safeAttachmentFilename(ref.name);
      const path=folder+'/'+name;
      if(lease)await lease.register(name,hash);
      let receipt:Record<string,unknown>;
      if(binaryCreate){
        // The path is generated for this invocation. Register an exact-hash
        // cleanup candidate before the request in case its receipt is lost.
        written.push({path,sha256:hash});
        receipt=await binaryCreate(path,blob,hash,signal);
      }else{
        // Compatibility path; do not negotiate this after a binary write.
        let binary='';
        for(let offset=0;offset<bytes!.length;offset+=8192)binary+=String.fromCharCode(...bytes!.subarray(offset,offset+8192));
        receipt=await request('create','POST',{path,encoding:'base64',content:btoa(binary),mode:0o600},signal);
        if(receipt.sha256===hash)written.push({path,sha256:hash});
      }
      if(receipt.sha256!==hash||receipt.bytes!==ref.size||typeof receipt.path!=='string')throw new Error('Local attachment integrity verification failed: '+ref.name);
      files.set(ref.id,{path:receipt.path,name:ref.name,mimeType:ref.mimeType,size:ref.size});
    }
    return {files,missing,cleanup};
  }catch(error){await cleanup();throw error;}
}
