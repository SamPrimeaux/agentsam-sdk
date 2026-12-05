import { createIndexedDbContentStorage } from "@inneranimalmedia/agentsam-content";
import type { WorkProjectContextFile } from "@inneranimalmedia/agentsam-work/contracts";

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
const CONVERTIBLE_VISION_IMAGES = new Set([...ACCEPTED_VISION_IMAGES, "image/avif", "image/svg+xml"]);
const VISION_IMAGE_EXTENSIONS: Record<string, string> = { avif: "image/avif", svg: "image/svg+xml" };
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
  "image/*", ".avif", "video/*", "audio/*", "application/pdf",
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
function visionImageMime(file: Pick<File, "name" | "type">): string | null {
  const mime = file.type.toLowerCase().split(";", 1)[0]?.trim() || "";
  if (CONVERTIBLE_VISION_IMAGES.has(mime)) return mime;
  if (!mime || mime === "application/octet-stream") {
    const extension = file.name.split(".").pop()?.toLowerCase() || "";
    return VISION_IMAGE_EXTENSIONS[extension] || null;
  }
  return null;
}

export function isVisionChatImage(file: Pick<File, "name" | "type" | "size">): boolean {
  return Boolean(visionImageMime(file)) && file.size > 0 && file.size <= MAX_CHAT_IMAGE_BYTES;
}

/** SVG is treated as an image, never injected into the DOM; strip active and external content before rasterizing. */
async function safeSvgImage(blob: Blob): Promise<Blob> {
  const source = await blob.text();
  const document = new DOMParser().parseFromString(source, "image/svg+xml");
  if (document.querySelector("parsererror") || document.documentElement?.localName.toLowerCase() !== "svg") {
    throw new Error("This SVG file is not valid XML.");
  }
  const blockedElements = new Set(["script", "foreignobject", "iframe", "object", "embed", "audio", "video", "animate", "animatetransform", "animatemotion", "set", "link"]);
  for (const element of Array.from(document.querySelectorAll("*"))) {
    if (blockedElements.has(element.localName.toLowerCase())) element.remove();
  }
  for (const element of Array.from(document.querySelectorAll("*"))) {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim();
      const active = name.startsWith("on");
      const externalReference = (name === "href" || name.endsWith(":href") || name === "src") && value && !value.startsWith("#");
      const externalCss = /@import\b|url\(\s*['"]?(?!#)/i.test(value);
      if (active || externalReference || externalCss) element.removeAttribute(attribute.name);
    }
  }
  document.querySelectorAll("style").forEach(node => {
    if (/@import\b|url\(\s*['"]?(?!#)/i.test(node.textContent || "")) node.remove();
  });
  return new Blob([new XMLSerializer().serializeToString(document)], { type: "image/svg+xml" });
}

type DecodedChatImage = { source: CanvasImageSource; width: number; height: number; dispose: () => void };

async function decodeChatImage(blob: Blob): Promise<DecodedChatImage> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, dispose: () => bitmap.close() };
    } catch {
      // Use the browser image decoder fallback below (notably useful for SVG).
    }
  }
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.decoding = "async";
  image.src = url;
  try {
    await image.decode();
    return { source: image, width: image.naturalWidth, height: image.naturalHeight, dispose: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function normalizeVisionImage(blob: Blob, name: string, mimeType: string): Promise<Blob> {
  if (ACCEPTED_VISION_IMAGES.has(mimeType) && blob.size <= MAX_CHAT_IMAGE_BYTES) {
    return new Blob([blob], { type: mimeType });
  }
  const source = mimeType === "image/svg+xml" ? await safeSvgImage(blob) : blob;
  let decoded: DecodedChatImage;
  try {
    decoded = await decodeChatImage(source);
  } catch {
    throw new Error(`Could not decode ${name} for visual context. The original file is still attached; try exporting it as PNG, JPEG or WebP.`);
  }
  try {
    if (!decoded.width || !decoded.height) throw new Error("The image has no readable dimensions.");
    let scale = Math.min(1, 2400 / Math.max(decoded.width, decoded.height));
    let quality = 0.9;
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(decoded.width * scale));
      canvas.height = Math.max(1, Math.round(decoded.height * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare this image for visual context.");
      context.drawImage(decoded.source, 0, 0, canvas.width, canvas.height);
      const candidate = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/webp", quality));
      if (candidate && (candidate.type === "image/webp" || candidate.type === "image/png") && candidate.size <= MAX_CHAT_IMAGE_BYTES) {
        return candidate;
      }
      if (candidate?.type === "image/webp" && quality > 0.66) quality -= 0.08;
      else scale *= 0.8;
    }
  } finally {
    decoded.dispose();
  }
  throw new Error(`Could not convert ${name} into a vision-compatible image under 5 MB.`);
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

export const MAX_PROJECT_CONTEXT_FILES = 20;

/** Store files explicitly selected for a project using the existing account-local content provider. */
export async function stageProjectContextFiles(files: File[], userId: string): Promise<WorkProjectContextFile[]> {
  if (files.length > MAX_PROJECT_CONTEXT_FILES) {
    throw new Error(`A project can include up to ${MAX_PROJECT_CONTEXT_FILES} context files.`);
  }
  const staged: WorkProjectContextFile[] = [];
  try {
    for (const file of files) {
      const reference = isVisionChatImage(file)
        ? await stageChatImage(file, userId)
        : await stageChatFile(file, userId);
      staged.push({ ...reference, lifetime: 'project' });
    }
    return staged;
  } catch (error) {
    await removeProjectContextFiles(staged, userId).catch(() => undefined);
    throw error;
  }
}

export async function removeProjectContextFiles(files: WorkProjectContextFile[], userId: string): Promise<void> {
  if (!userId) throw new Error('Sign in to remove project context files.');
  const { provider } = createIndexedDbContentStorage(userId);
  const results = await Promise.allSettled(files.map(file => provider.delete(file.source.blobId)));
  if (results.some(result => result.status === 'rejected')) {
    throw new Error('Some project context files could not be removed from this device.');
  }
}

export async function downloadProjectContextFile(file: WorkProjectContextFile, userId: string): Promise<void> {
  const attachment: ChatAttachmentReference = { ...file, lifetime: 'conversation' };
  const blob = await readChatAttachment(attachment, userId);
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = file.name;
  anchor.style.display = 'none';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  const mimeType = visionImageMime(file);
  if (!mimeType || !isVisionChatImage(file)) throw new Error("Use a PNG, JPEG, WebP, AVIF or SVG image no larger than 5 MB.");
  const { provider } = createIndexedDbContentStorage(accountId);
  const uploaded = await provider.upload({
    name: file.name,
    mime: mimeType,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
  if (!uploaded.ref) throw new Error("Image could not be stored on this device.");
  return {
    id: crypto.randomUUID(),
    name: file.name,
    mimeType,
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
  const resolved: ChatImagePayload[] = [];
  for (const ref of imageRefs) {
    if (ref.source?.type !== "blob" || !CONVERTIBLE_VISION_IMAGES.has(ref.mimeType)
      || !isVisionChatImage({ name: ref.name, type: ref.mimeType, size: ref.size })) {
      throw new Error("Unsupported image attachment. Use PNG, JPEG, WebP, AVIF or SVG up to 5 MB.");
    }
    const original = await readChatAttachment(ref, accountId);
    const blob = await normalizeVisionImage(original, ref.name, ref.mimeType);
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not prepare image for the model."));
      reader.onload = () => resolve(String(reader.result));
      reader.readAsDataURL(blob);
    });
    if (!dataUrl.startsWith("data:" + blob.type + ";base64,")) throw new Error("Image encoding did not match its MIME type.");
    resolved.push({ mimeType: blob.type, dataUrl });
  }
  return resolved;
}
