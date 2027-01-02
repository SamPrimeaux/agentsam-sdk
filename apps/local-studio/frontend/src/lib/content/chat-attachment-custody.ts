export type ChatImageReference = {
  id: string;
  sha256?: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image";
  source: { type: "blob"; blobId: string; accountId?: string; storage?: "native" } | { type: "remote"; attachmentId: string; accountId: string };
  lifetime: "conversation";
};
/** Chat files are account-local references, never content in the message or an unscoped URL. */
export type ChatFileReference = {
  id: string;
  sha256?: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'file';
  source: { type: 'blob'; blobId: string; accountId?: string; storage?: "native" } | { type: 'remote'; attachmentId: string; accountId: string };
  lifetime: 'conversation';
};
export type ChatAttachmentReference = ChatImageReference | ChatFileReference;

type UploadLocal = (input: {name: string; mime: string; bytes: Uint8Array}) => Promise<{ref?: string}>;
type StorageEstimate = () => Promise<{quota?: number; usage?: number}>;
/** Estimates are advisory; the actual write remains the final quota authority.
 * No destination selection, eviction, persistence request or cloud fallback. */
export async function checkDeviceOriginalCapacity(
  bytes: number,
  estimate: StorageEstimate | undefined = typeof navigator !== "undefined" && navigator.storage?.estimate
    ? () => navigator.storage.estimate() : undefined,
): Promise<void> {
  if (!estimate) return;
  let state: Awaited<ReturnType<StorageEstimate>>;
  try { state = await estimate(); } catch { return; }
  const {quota, usage} = state;
  if (typeof quota !== "number" || typeof usage !== "number" ||
      !Number.isFinite(quota) || !Number.isFinite(usage) || quota < 0 || usage < 0) return;
  if (bytes > Math.max(0, quota - usage)) {
    throw new Error("Not enough estimated device storage for this original. Free space or remove the attachment; no storage destination was changed.");
  }
}

type DurableOriginal = { id: string; accountId: string; name: string; size: number; mimeType: string; sha256: string };
const shaPattern = /^[a-f0-9]{64}$/;

export async function attachmentDigest(bytes: BufferSource): Promise<string> {
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
}

/** Selection owns no cloud side effects. Local storage errors never trigger an upload. */
export async function stageDeviceOriginal<K extends "file" | "image">(
  file: File, accountId: string, kind: K, mimeType: string, uploadLocal: UploadLocal,
): Promise<Extract<ChatAttachmentReference, {kind: K}>> {
  if (!accountId) throw new Error("Select an account before staging an original.");
  await checkDeviceOriginalCapacity(file.size);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = await attachmentDigest(bytes);
  const stored = await uploadLocal({name: file.name, mime: mimeType, bytes});
  if (!stored.ref) throw new Error("Original could not be staged on this device.");
  return {
    id: crypto.randomUUID(), name: file.name, size: bytes.length, mimeType, sha256, kind,
    source: {type: "blob", blobId: stored.ref, accountId}, lifetime: "conversation",
  } as Extract<ChatAttachmentReference, {kind: K}>;
}

/** Explicit opt-in to durable storage. Do not change the logical attachment identity. */
export async function promoteDeviceOriginal(
  ref: ChatAttachmentReference, accountId: string,
  read: (ref: ChatAttachmentReference, accountId: string, signal?: AbortSignal) => Promise<Blob>,
  persist: (file: File, accountId: string, signal?: AbortSignal) => Promise<DurableOriginal | undefined>,
  signal?: AbortSignal,
): Promise<ChatAttachmentReference> {
  if (!accountId || (ref.source.accountId && ref.source.accountId !== accountId)) {
    throw new Error("Attachment belongs to a different account.");
  }
  if (ref.source.type === "remote") return ref;
  signal?.throwIfAborted();
  const blob = await read(ref, accountId, signal);
  if (blob.size !== ref.size) throw new Error("Original attachment size changed.");
  const sha256 = await attachmentDigest(await blob.arrayBuffer());
  if (ref.sha256 && ref.sha256 !== sha256) throw new Error("Original attachment integrity verification failed.");
  signal?.throwIfAborted();
  const saved = await persist(new File([blob], ref.name, {type: ref.mimeType}), accountId, signal);
  if (!saved?.id || saved.accountId !== accountId || saved.size !== ref.size ||
      !shaPattern.test(saved.sha256) || saved.sha256 !== sha256) {
    throw new Error("Durable attachment did not return a verified account-owned original.");
  }
  return {
    ...ref, sha256,
    source: {type: "remote", attachmentId: saved.id, accountId},
  };
}

/** Missing device bytes are recoverable for historical references, not integrity failures. */
export class DeviceOriginalUnavailableError extends Error {
  readonly code = "device_original_unavailable";
  constructor() {
    super("Original is unavailable on this device. Reattach it or use a durable original.");
    this.name = "DeviceOriginalUnavailableError";
  }
}
export function isDeviceOriginalUnavailable(error: unknown): boolean {
  return error instanceof DeviceOriginalUnavailableError;
}
