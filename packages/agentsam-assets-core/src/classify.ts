/**
 * One classifier for every attachment: what a file is, how big it may be, and
 * what the platform should do with it. Composers, viewers and agents call this
 * instead of keeping their own extension lists.
 */
import { MEDIA_LIMITS } from "./limits.js";

export type MediaKind = "image" | "video" | "audio" | "archive" | "text" | "document" | "model3d" | "other";

/**
 * send-image: pass to the model as visual context.
 * sample-frames: video, sampled into timecoded frames (media.video.sample_frames).
 * transcribe: audio, transcribed (media.audio.transcribe).
 * open-archive: zip, opened in the viewer.
 * read-text: plain text or code, read directly.
 * convert-document: office/PDF, converted to text.
 * stage-file: keep the original and attach it by reference.
 */
export type MediaAction =
  | "send-image" | "sample-frames" | "transcribe" | "open-archive" | "read-text" | "convert-document" | "stage-file";

const TEXT_FILE_PATTERN = /\.(txt|text|md|markdown|mdx|csv|tsv|json|jsonl|ipynb|yaml|yml|toml|ini|cfg|conf|properties|env|log|lock|diff|patch|html?|xml|svg|css|scss|sass|less|tsx?|jsx?|mjs|cjs|vue|svelte|astro|graphql|gql|proto|py|pyi|rs|go|sql|sh|zsh|bash|ps1|bat|cmd|java|kt|kts|swift|c|h|cc|cpp|hpp|m|mm|rb|php|pl|r|lua|ex|exs|erl|hrl|clj|cljs|scala|dart|elm|sol|tf|hcl|gradle)$/i;
const TEXT_BASENAME_PATTERN = /^(dockerfile|containerfile|dockerignore|makefile|gemfile|procfile|justfile|readme|license|changelog)(\..*)?$/i;
const TEXT_DOTFILE_PATTERN = /^\.(env|gitignore|gitattributes|editorconfig|npmrc|nvmrc|prettierrc|eslintrc|dockerignore)(\..*)?$/i;
const IMAGE_FILE_PATTERN = /\.(png|jpe?g|webp|gif|avif|bmp|ico|tiff?|heic|heif|svg)$/i;
const VISION_FILE_PATTERN = /\.(png|jpe?g|webp|avif|svg)$/i;
const VIDEO_FILE_PATTERN = /\.(mp4|webm|mov|m4v|avi|mkv|mpeg|mpg|ogv|3gp)$/i;
const AUDIO_FILE_PATTERN = /\.(mp3|wav|m4a|aac|oga|ogg|flac|opus|mid|midi)$/i;
const DOCUMENT_FILE_PATTERN = /\.(pdf|docx?|docm|odt|rtf|pages|pptx?|pptm|odp|key|xlsx?|xlsm|ods|numbers)$/i;
const MODEL_FILE_PATTERN = /\.(glb|gltf|obj|fbx|stl|blend)$/i;

export function isTextFile(name: string, mime = ""): boolean {
  const basename = name.split(/[\\/]/).pop() || name;
  return TEXT_FILE_PATTERN.test(basename) || TEXT_BASENAME_PATTERN.test(basename) || TEXT_DOTFILE_PATTERN.test(basename)
    || /^(text\/|application\/(json|xml|javascript|x-javascript|yaml|x-yaml|toml|x-toml|x-sh|x-python)$)/.test(mime.toLowerCase());
}
export function isImageFile(name: string, mime = ""): boolean {
  return mime.toLowerCase().startsWith("image/") || IMAGE_FILE_PATTERN.test(name);
}
export function isVideoFile(name: string, mime = ""): boolean {
  return mime.toLowerCase().startsWith("video/") || VIDEO_FILE_PATTERN.test(name);
}
export function isAudioFile(name: string, mime = ""): boolean {
  return mime.toLowerCase().startsWith("audio/") || AUDIO_FILE_PATTERN.test(name);
}
export function isArchiveFile(name: string, mime = ""): boolean {
  return /\.zip$/i.test(name) || /^application\/(x-)?zip(-compressed)?$/i.test(mime);
}

export interface MediaClassification {
  kind: MediaKind;
  action: MediaAction;
  /** Largest file the platform accepts for this kind. */
  maxBytes: number;
}

export function classifyMedia(input: { name: string; mime?: string }): MediaClassification {
  const name = input.name || "";
  const mime = (input.mime || "").toLowerCase().split(";", 1)[0]?.trim() || "";
  const { file, video, audio, image } = MEDIA_LIMITS;
  if (isArchiveFile(name, mime)) return { kind: "archive", action: "open-archive", maxBytes: file.bytesEach };
  if (isImageFile(name, mime)) {
    const vision = /^image\/(png|jpeg|webp|avif|svg\+xml)$/.test(mime) || VISION_FILE_PATTERN.test(name);
    return vision
      ? { kind: "image", action: "send-image", maxBytes: image.bytesEach }
      : { kind: "image", action: "stage-file", maxBytes: file.bytesEach };
  }
  if (isVideoFile(name, mime)) return { kind: "video", action: "sample-frames", maxBytes: video.bytesEach };
  if (isAudioFile(name, mime)) return { kind: "audio", action: "transcribe", maxBytes: audio.bytesEach };
  if (DOCUMENT_FILE_PATTERN.test(name) || mime === "application/pdf") return { kind: "document", action: "convert-document", maxBytes: file.bytesEach };
  if (MODEL_FILE_PATTERN.test(name)) return { kind: "model3d", action: "stage-file", maxBytes: file.bytesEach };
  if (isTextFile(name, mime)) return { kind: "text", action: "read-text", maxBytes: file.bytesEach };
  return { kind: "other", action: "stage-file", maxBytes: file.bytesEach };
}
