import { createIndexedDbContentStorage } from "@inneranimalmedia/agentsam-content";

export type ChatImageReference = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: "image";
  source: { type: "blob"; blobId: string };
  lifetime: "conversation";
};
/** Chat files are account-local references, never content in the message or an unscoped URL. */
export type ChatFileReference = {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  kind: 'file';
  source: { type: 'blob'; blobId: string };
  lifetime: 'conversation';
};
export type ChatAttachmentReference = ChatImageReference | ChatFileReference;
export type ChatImagePayload = { mimeType: string; dataUrl: string };

const TEXT_FILE_PATTERN = /\.(txt|text|md|markdown|mdx|csv|tsv|json|jsonl|ipynb|yaml|yml|toml|ini|cfg|conf|properties|env|log|lock|diff|patch|html?|xml|svg|css|scss|sass|less|tsx?|jsx?|mjs|cjs|vue|svelte|astro|graphql|gql|proto|py|pyi|rs|go|sql|sh|zsh|bash|ps1|bat|cmd|java|kt|kts|swift|c|h|cc|cpp|hpp|m|mm|rb|php|pl|r|lua|ex|exs|erl|hrl|clj|cljs|scala|dart|elm|sol|tf|hcl|gradle)$/i;
const TEXT_BASENAME_PATTERN = /^(dockerfile|containerfile|dockerignore|makefile|gemfile|procfile|justfile|readme|license|changelog)(\..*)?$/i;
const TEXT_DOTFILE_PATTERN = /^\.(env|gitignore|gitattributes|editorconfig|npmrc|nvmrc|prettierrc|eslintrc|dockerignore)(\..*)?$/i;
const ACCEPTED_VISION_IMAGES = new Set(["image/png", "image/jpeg", "image/webp"]);
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif|avif|bmp|ico|tiff?|heic|heif|svg)$/i;
const VIDEO_FILE_PATTERN = /\.(mp4|webm|mov|m4v|avi|mkv|mpeg|mpg|ogv|3gp)$/i;
const AUDIO_FILE_PATTERN = /\.(mp3|wav|m4a|aac|oga|ogg|flac|opus|mid|midi)$/i;

export const MAX_CHAT_ATTACHMENTS_PER_MESSAGE = 20;
export const MAX_CHAT_IMAGES_PER_MESSAGE = 10;
export const MAX_CHAT_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_CHAT_VIDEO_BYTES = 50 * 1024 * 1024;
export const MAX_CHAT_AUDIO_BYTES = 25 * 1024 * 1024;
export const MAX_CHAT_IMAGE_BYTES = 5 * 1024 * 1024;
export const CHAT_ATTACHMENT_ACCEPT = [
  "image/*", "video/*", "audio/*", "application/pdf",
  ".doc", ".docx", ".docm", ".odt", ".rtf", ".pages",
  ".ppt", ".pptx", ".pptm", ".odp", ".key",
  ".xls", ".xlsx", ".xlsm", ".ods", ".numbers",
  ".txt", ".text", ".md", ".markdown", ".mdx", ".csv", ".tsv",
  ".json", ".jsonl", ".ipynb", ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".properties", ".env", ".gitignore", ".gitattributes", ".editorconfig", ".npmrc", ".nvmrc", ".prettierrc", ".eslintrc", ".dockerignore", ".log", ".lock", ".diff", ".patch", ".dockerfile", ".makefile",
  ".html", ".htm", ".xml", ".svg", ".css", ".scss", ".sass", ".less",
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".svelte", ".astro",
  ".graphql", ".gql", ".proto", ".py", ".pyi", ".rs", ".go", ".sql", ".sh", ".zsh", ".bash", ".ps1", ".bat", ".cmd",
  ".java", ".kt", ".kts", ".swift", ".c", ".h", ".cc", ".cpp", ".hpp", ".m", ".mm",
  ".rb", ".php", ".pl", ".r", ".lua", ".ex", ".exs", ".erl", ".hrl", ".clj", ".cljs", ".scala", ".dart", ".elm", ".sol",
  ".tf", ".hcl", ".gradle", ".service", ".desktop", ".plist", ".zip", ".tar", ".gz", ".7z",
  ".glb", ".gltf", ".obj", ".fbx", ".stl", ".blend",
].join(",");

export function isTextChatFile(name: string, mime: string): boolean {
  const basename = name.split(/[\\/]/).pop() || name;
  return TEXT_FILE_PATTERN.test(basename) || TEXT_BASENAME_PATTERN.test(basename) || TEXT_DOTFILE_PATTERN.test(basename)
    || /^(text\/|application\/(json|xml|javascript|x-javascript|yaml|x-yaml|toml|x-toml|x-sh|x-python)$)/.test(mime.toLowerCase());
}
export function isChatImageFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.toLowerCase().startsWith("image/") || IMAGE_FILE_PATTERN.test(file.name);
}
export function isVisionChatImage(file: Pick<File, "type" | "size">): boolean {
  return ACCEPTED_VISION_IMAGES.has(file.type.toLowerCase()) && file.size > 0 && file.size <= MAX_CHAT_IMAGE_BYTES;
}
export function maxChatFileBytes(file: Pick<File, "name" | "type">): number {
  const mime = file.type.toLowerCase();
  if (mime.startsWith("video/") || VIDEO_FILE_PATTERN.test(file.name)) return MAX_CHAT_VIDEO_BYTES;
  if (mime.startsWith("audio/") || AUDIO_FILE_PATTERN.test(file.name)) return MAX_CHAT_AUDIO_BYTES;
  return MAX_CHAT_FILE_BYTES;
}
export function acceptsChatFile(name: string, mime: string): boolean {
  // Preserve the original file as an account-local blob. Type-specific size
  // limits are enforced by stageChatFile; unknown project formats stay attachable.
  return Boolean(name.trim() || mime.trim());
}
export async function stageChatFile(file: File, accountId: string): Promise<ChatFileReference> {
  if (!accountId) throw new Error('Sign in before attaching a file.');
  if (!acceptsChatFile(file.name, file.type)) throw new Error('Unsupported file type: ' + file.name);
  const maxBytes = maxChatFileBytes(file);
  if (!file.size || file.size > maxBytes) throw new Error(`File must be ${Math.round(maxBytes / (1024 * 1024))} MB or smaller.`);
  const mimeType = file.type || 'application/octet-stream';
  const { provider } = createIndexedDbContentStorage(accountId);
  const uploaded = await provider.upload({
    name: file.name, mime: mimeType, bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!uploaded.ref) throw new Error('File could not be stored on this device.');
  return { id: crypto.randomUUID(), name: file.name, mimeType, size: file.size,
    kind: 'file', source: { type: 'blob', blobId: uploaded.ref }, lifetime: 'conversation' };
}

/** Verify the persisted reference before reading; never accept arbitrary model-provided URLs. */
export async function readChatAttachment(ref: ChatAttachmentReference, accountId: string): Promise<Blob> {
  if (!accountId || ref.source?.type !== 'blob' || !ref.source.blobId)
    throw new Error('Sign in to reopen this attached file.');
  const { provider } = createIndexedDbContentStorage(accountId);
  const head = await provider.head(ref.source.blobId);
  if (!head || !head.bytes || head.bytes !== ref.size || head.mime !== ref.mimeType)
    throw new Error('File bytes are unavailable or changed. Reattach the original file.');
  const url = provider.deliveryUrl(ref.source.blobId);
  if (!url) throw new Error('The original attachment is unavailable on this device.');
  const response = await fetch(url);
  if (!response.ok) throw new Error('Could not read the stored attachment.');
  return response.blob();
}

/** Text references are resolved only at the model boundary, with a hard content limit. */
export async function resolveChatFileContext(refs: ChatAttachmentReference[], accountId: string): Promise<string> {
  const parts: string[] = [];
  for (const ref of refs.filter((item): item is ChatFileReference => item.kind === 'file')) {
    const label = ref.name.replace(/[\r\n\[\]`]/g, '_').slice(0, 180);
    if (!isTextChatFile(ref.name, ref.mimeType) || ref.size > 1_000_000) {
      parts.push(`[Attached file: ${label} (${ref.mimeType}). Original bytes are available in Files, but this chat model cannot inspect this binary file directly.]`);
      continue;
    }
    const blob = await readChatAttachment(ref, accountId);
    const body = (await blob.text()).slice(0, 12000).replaceAll('```','``\u200b`');
    parts.push(`[Attached text file: ${label}\n${body}\n${blob.size > 12000 ? '(content excerpt truncated)' : ''}]`);
  }
  return parts.join('\n\n').slice(0, 42000);
}


export async function stageChatImage(file: File, accountId: string): Promise<ChatImageReference> {
  if (!accountId) throw new Error("Sign in before attaching images.");
  if (!isVisionChatImage(file)) throw new Error("Use a PNG, JPEG, or WebP image no larger than 5 MB.");
  const { provider } = createIndexedDbContentStorage(accountId);
  const uploaded = await provider.upload({
    name: file.name,
    mime: file.type,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!uploaded.ref) throw new Error("Image could not be stored on this device.");
  return {
    id: crypto.randomUUID(),
    name: file.name,
    mimeType: file.type,
    size: file.size,
    kind: "image",
    source: { type: "blob", blobId: uploaded.ref },
    lifetime: "conversation",
  };
}

export async function resolveChatImages(
  refs: ChatAttachmentReference[], accountId: string,
): Promise<ChatImagePayload[]> {
  const imageRefs = refs.filter((item): item is ChatImageReference => item.kind === "image");
  if (!imageRefs.length) return [];
  if (!accountId) throw new Error("Sign in to reopen this image attachment.");
  if (imageRefs.length > MAX_CHAT_IMAGES_PER_MESSAGE) throw new Error("Send up to 10 images per message.");
  const { provider } = createIndexedDbContentStorage(accountId);
  const resolved: ChatImagePayload[] = [];
  for (const ref of imageRefs) {
    if (ref.source?.type !== "blob" || !ACCEPTED_VISION_IMAGES.has(ref.mimeType)) {
      throw new Error("Unsupported attachment. Select a PNG, JPEG, or WebP image.");
    }
    const head = await provider.head(ref.source.blobId);
    if (!head || head.bytes !== ref.size || !head.bytes || head.bytes > MAX_CHAT_IMAGE_BYTES || head.mime !== ref.mimeType) {
      throw new Error("Image bytes are unavailable or changed. Reattach the original screenshot.");
    }
    const url = provider.deliveryUrl(ref.source.blobId);
    if (!url) throw new Error("Image bytes are unavailable. Reattach the screenshot.");
    const response = await fetch(url);
    if (!response.ok) throw new Error("Could not read the stored screenshot.");
    const blob = await response.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not prepare screenshot for the model."));
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(blob);
    });
    if (!dataUrl.startsWith("data:" + ref.mimeType + ";base64,")) throw new Error("Image encoding did not match its MIME type.");
    resolved.push({ mimeType: ref.mimeType, dataUrl });
  }
  return resolved;
}
