import type { ChatAttachmentReference } from '@/lib/content/chat-images';

// The daemon accepts 40 MiB JSON requests and 32 MiB decoded writes.
// Keep base64 plus the request envelope within that transport limit.
const MAX_NATIVE_ATTACHMENT_BYTES = 29 * 1024 * 1024;
const MAX_NATIVE_ATTACHMENT_TOTAL = 128 * 1024 * 1024;

type FileRequest = (route: string, method: string, body: Record<string, unknown>, signal?: AbortSignal) => Promise<Record<string, unknown>>;
type AttachmentReader = (ref: ChatAttachmentReference, accountId: string) => Promise<Blob>;

export function safeAttachmentFilename(name: string): string {
  const safe = name.normalize('NFKC').replace(/[^a-zA-Z0-9_.-]/g, '_').replace(/^\.+/, '').slice(-120);
  return safe || 'attachment';
}

/** Stage original bytes through the existing paired daemon, outside the repository.
 * Paths are generated locally, never accepted from the model or the attachment.
 */
export async function materializeLocalCodeAttachments(
  refs: ChatAttachmentReference[], accountId: string, token: string, signal: AbortSignal,
  deps?: { request: FileRequest; read: AttachmentReader },
) {
  const unique = [...new Map(refs.map(ref=>[ref.id,ref])).values()];
  if (unique.some(ref=>!Number.isSafeInteger(ref.size)||ref.size<=0||ref.size>MAX_NATIVE_ATTACHMENT_BYTES)
      || unique.reduce((sum,ref)=>sum+ref.size,0)>MAX_NATIVE_ATTACHMENT_TOTAL) {
    throw new Error('Local Code attachment transfer exceeds the daemon limit. Select fewer or smaller files.');
  }
  if (unique.some(ref=>ref.source.type==='remote'&&ref.source.accountId!==accountId)) throw new Error('Attachment belongs to a different account.');
  const request:FileRequest=deps?.request??(async (route,method,body,requestSignal)=>{
    const { agentsamdFetch }=await import('./agentsamd-client');
    const response=await agentsamdFetch('/v1/fs/'+route,{method,headers:{'content-type':'application/json'},body:JSON.stringify(body),signal:requestSignal},{token});
    const receipt=await response.json().catch(()=>null);
    if(!response.ok||receipt?.ok!==true)throw new Error('Local attachment '+route+' failed: '+String(receipt?.error?.code||response.status));
    return receipt;
  });
  const read:AttachmentReader=deps?.read??(async(ref,account)=>{const {readChatAttachment}=await import('@/lib/content/chat-images');return readChatAttachment(ref,account);});
  const folder='~/.agentsam/attachment-runs/'+crypto.randomUUID();
  const written: Array<{path:string;sha256:string}>=[];
  const files=new Map<string,{name:string;path:string;mimeType:string;size:number}>();
  if(!unique.length)return {files,cleanup:async()=>{}};
  await request('mkdir','POST',{path:folder,recursive:true,mode:0o700},signal);
  const cleanup=async()=>{
    // Never recursively remove files or overwrite agent-modified attachments.
    for(const item of written)await request('remove','DELETE',{path:item.path,expected_sha256:item.sha256}).catch(()=>{});
    await request('remove','DELETE',{path:folder}).catch(()=>{});
  };
  try{
    for(const [index,ref] of unique.entries()){
      if(signal.aborted)throw new DOMException('Aborted','AbortError');
      const blob=await read(ref,accountId);
      if(blob.size!==ref.size)throw new Error('Original attachment size changed: '+ref.name);
      const bytes=new Uint8Array(await blob.arrayBuffer());
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),byte=>byte.toString(16).padStart(2,'0')).join('');
      // Encode in bounded chunks instead of spreading multi-megabyte buffers.
      let binary='';
      for(let offset=0;offset<bytes.length;offset+=8192)binary+=String.fromCharCode(...bytes.subarray(offset,offset+8192));
      const path=folder+'/'+(index+1)+'-'+safeAttachmentFilename(ref.name);
      const receipt=await request('create','POST',{path,encoding:'base64',content:btoa(binary),mode:0o600},signal);
      if(receipt.sha256===hash)written.push({path,sha256:hash});
      if(receipt.sha256!==hash||receipt.bytes!==ref.size||typeof receipt.path!=='string')throw new Error('Local attachment integrity verification failed: '+ref.name);
      files.set(ref.id,{path:receipt.path,name:ref.name,mimeType:ref.mimeType,size:ref.size});
    }
    return {files,cleanup};
  }catch(error){await cleanup();throw error;}
}
