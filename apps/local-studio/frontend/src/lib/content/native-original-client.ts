import { DeviceOriginalUnavailableError, type ChatAttachmentReference } from './chat-attachment-custody.ts';

type Bridge = (request: Record<string, unknown>) => Promise<Record<string, unknown>>;
export type NativeOriginalEntry = { ref: string; accountId: string; name: string; bytes: number; mime?: string; sha256: string };
const CHUNK_BYTES = 512 * 1024;
const shaPattern = /^[a-f0-9]{64}$/;

export function nativeOriginalBridge(): Bridge | undefined {
  if (typeof window === 'undefined') return undefined;
  const core = (window as Window & {__TAURI__?: {core?: {invoke?: (command: string, args: unknown) => Promise<unknown>}}}).__TAURI__?.core;
  if (!core?.invoke) return undefined;
  return async payload => {
    const result = JSON.parse(String(await core.invoke!('local_content_bridge', {requestJson: JSON.stringify(payload)})));
    if (result?.ok !== true) {
      if (result?.error === 'native_original_unavailable') throw new DeviceOriginalUnavailableError();
      throw new Error(String(result?.error || 'native_original_request_failed'));
    }
    return result;
  };
}

/** null only means the native picker capability is absent, not a failed selection. */
export async function pickNativeOriginalEntries(accountId: string, maxFiles: number, bridge = nativeOriginalBridge(), maxBytes = 50 * 1024 * 1024): Promise<NativeOriginalEntry[] | null> {
  if (!bridge) return null;
  const status = await bridge({op:'status'});
  if (status.persistentOriginalRefs !== true) return null;
  if (!accountId) throw new Error('Select an account before attaching native originals.');
  const result = await bridge({op:'pick_originals',accountId,maxFiles,maxBytes});
  if (!Array.isArray(result.entries)) throw new Error('Invalid native picker receipt.');
  return result.entries.map(entry => {
    if (entry?.accountId !== accountId || !/^localoriginal_[A-Za-z0-9]{32}$/.test(entry.ref) ||
        typeof entry.name !== 'string' || !Number.isSafeInteger(entry.bytes) || entry.bytes <= 0 ||
        !shaPattern.test(entry.sha256)) throw new Error('Invalid native original receipt.');
    return entry as NativeOriginalEntry;
  });
}

export async function probeNativeOriginal(ref: ChatAttachmentReference, accountId: string, bridge = nativeOriginalBridge()): Promise<void> {
  if (ref.source.type !== 'blob' || ref.source.storage !== 'native' || !accountId ||
      ref.source.accountId !== accountId || !ref.sha256) throw new Error('Native original account or version mismatch.');
  if (!bridge) throw new DeviceOriginalUnavailableError();
  const receipt = await bridge({op:'read_original_range',accountId,ref:ref.source.blobId,offset:0,limit:1});
  if (receipt.ref !== ref.source.blobId || receipt.accountId !== accountId || receipt.sha256 !== ref.sha256 ||
      receipt.totalBytes !== ref.size || receipt.offset !== 0 || receipt.bytes !== 1) {
    throw new Error('Native original version mismatch.');
  }
}

export async function readNativeOriginalRange(ref: ChatAttachmentReference, accountId: string, offset: number, limit: number, signal?: AbortSignal, bridge = nativeOriginalBridge()): Promise<Uint8Array<ArrayBuffer>> {
  if (ref.source.type !== 'blob' || ref.source.storage !== 'native' || !accountId ||
      ref.source.accountId !== accountId || !ref.sha256 || !shaPattern.test(ref.sha256)) {
    throw new Error('Native original account or version mismatch.');
  }
  if (!bridge) throw new DeviceOriginalUnavailableError();
  if (!Number.isSafeInteger(offset) || offset<0 || offset>ref.size || !Number.isSafeInteger(limit) || limit<=0 || limit>CHUNK_BYTES)
    throw new Error('Invalid native original range.');
  signal?.throwIfAborted();
  const expected = Math.min(limit,ref.size-offset);
  const receipt = await bridge({op:'read_original_range',accountId,ref:ref.source.blobId,offset,limit});
  if (receipt.ref !== ref.source.blobId || receipt.accountId !== accountId || receipt.sha256 !== ref.sha256 ||
      receipt.totalBytes !== ref.size || receipt.offset !== offset || receipt.bytes !== expected || typeof receipt.data !== 'string') {
    throw new Error('Native original range receipt mismatch.');
  }
  const bytes=Uint8Array.from(atob(receipt.data),c=>c.charCodeAt(0));
  if (bytes.length !== expected) throw new Error('Native original range size mismatch.');
  signal?.throwIfAborted();
  return bytes;
}

export async function readNativeOriginal(ref: ChatAttachmentReference, accountId: string, signal?: AbortSignal, bridge = nativeOriginalBridge()): Promise<Blob> {
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  for (let offset=0; offset<ref.size; offset+=CHUNK_BYTES) {
    chunks.push(await readNativeOriginalRange(ref,accountId,offset,Math.min(CHUNK_BYTES,ref.size-offset),signal,bridge));
  }
  signal?.throwIfAborted();
  return new Blob(chunks,{type:ref.mimeType});
}
