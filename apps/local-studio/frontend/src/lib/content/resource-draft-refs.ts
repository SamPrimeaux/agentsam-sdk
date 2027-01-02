import type { ChatAttachmentReference } from './chat-attachment-custody.ts';

/** Persist versioned logical references only; temporary preview URLs and
 * unscoped historical handles are not restart-safe draft leases. */
export function persistedDraftReferences(input: unknown): Record<string, ChatAttachmentReference[]> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return {};
  const result: Record<string, ChatAttachmentReference[]> = {};
  for (const [target, refs] of Object.entries(input)) {
    if (!Array.isArray(refs)) continue;
    const valid = refs.filter(ref => ref && typeof ref.id==='string' && typeof ref.name==='string' &&
      typeof ref.mimeType==='string' && Number.isSafeInteger(ref.size) && ref.size>0 &&
      (ref.kind==='file'||ref.kind==='image') && ref.lifetime==='conversation' &&
      typeof ref.source?.accountId==='string' && ref.source.accountId &&
      (ref.source.type==='remote' ? typeof ref.source.attachmentId==='string' && ref.source.attachmentId :
        ref.source.type==='blob' && typeof ref.source.blobId==='string' && ref.source.blobId))
      .map((ref: ChatAttachmentReference) => ({
        id:ref.id,name:ref.name,mimeType:ref.mimeType,size:ref.size,kind:ref.kind,lifetime:ref.lifetime,
        ...(ref.sha256?{sha256:ref.sha256}:{}),
        source:ref.source.type==='remote'
          ? {type:'remote' as const,attachmentId:ref.source.attachmentId,accountId:ref.source.accountId}
          : {type:'blob' as const,blobId:ref.source.blobId,accountId:ref.source.accountId,
            ...(ref.source.storage==='native'?{storage:'native' as const}:{})},
      }) as ChatAttachmentReference);
    if(valid.length) Object.defineProperty(result,target,{value:valid,enumerable:true,configurable:true,writable:true});
  }
  return result;
}
