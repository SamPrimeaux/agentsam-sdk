/** File preview classification shared by the packaged IDE and its authorized source adapters. */
export type PreviewableKind = 'image' | 'video' | 'audio' | 'pdf';
const byExtension:Record<string,PreviewableKind> = Object.freeze({
  png:'image',jpg:'image',jpeg:'image',webp:'image',gif:'image',svg:'image',
  avif:'image',bmp:'image',ico:'image',tif:'image',tiff:'image',heic:'image',heif:'image',
  mp4:'video',webm:'video',mov:'video',m4v:'video',avi:'video',mkv:'video',mpeg:'video',mpg:'video',ogv:'video', '3gp':'video',
  mp3:'audio',wav:'audio',m4a:'audio',aac:'audio',oga:'audio',ogg:'audio',flac:'audio',opus:'audio',mid:'audio',midi:'audio',
  pdf:'pdf',
});
const mimeByExtension:Record<string,string> = Object.freeze({
  png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml',
  avif:'image/avif',bmp:'image/bmp',ico:'image/x-icon',tif:'image/tiff',tiff:'image/tiff',heic:'image/heic',heif:'image/heif',
  mp4:'video/mp4',webm:'video/webm',mov:'video/quicktime',m4v:'video/x-m4v',avi:'video/x-msvideo',mkv:'video/x-matroska',mpeg:'video/mpeg',mpg:'video/mpeg',ogv:'video/ogg','3gp':'video/3gpp',
  mp3:'audio/mpeg',wav:'audio/wav',m4a:'audio/mp4',aac:'audio/aac',oga:'audio/ogg',ogg:'audio/ogg',flac:'audio/flac',opus:'audio/opus',mid:'audio/midi',midi:'audio/midi',pdf:'application/pdf',
});
const textExtensions=new Set([
  'txt','md','markdown','mdx','csv','tsv','json','jsonl','yaml','yml','html','htm','xml',
  'css','scss','sass','less','tsx','ts','jsx','js','mjs','cjs','py','rs','go','sql','sh','zsh',
  'toml','ini','log','java','kt','swift','c','h','cpp','hpp','rb','php','vue','svelte','astro',
]);
function extensionForPath(path:string):string {
  return path.split(/[?#]/,1)[0]?.split('.').at(-1)?.toLowerCase()||'';
}
function normalizedMime(contentType?:string|null):string {
  return String(contentType||'').split(';',1)[0]?.trim().toLowerCase()||'';
}
export function mediaKindForPath(path:string,contentType?:string|null):PreviewableKind|null {
  const mime=normalizedMime(contentType);
  if(mime.startsWith('image/'))return 'image';
  if(mime.startsWith('video/'))return 'video';
  if(mime.startsWith('audio/'))return 'audio';
  if(mime==='application/pdf')return 'pdf';
  return byExtension[extensionForPath(path)]||null;
}
export function mimeTypeForPath(path:string,contentType?:string|null):string {
  const mime=normalizedMime(contentType);
  if(mime.startsWith('image/')||mime.startsWith('video/')||mime.startsWith('audio/')||mime==='application/pdf')return mime;
  return mimeByExtension[extensionForPath(path)]||mime||'application/octet-stream';
}
const textBasenames=new Set([
  'dockerfile','makefile','license','licence','readme','changelog','authors','notice',
  '.gitignore','.gitattributes','.editorconfig','.env.example','.npmrc','.nvmrc',
]);
export function isTextPath(path:string,contentType?:string|null):boolean {
  const mime=normalizedMime(contentType);
  if(mime.startsWith('text/')||/^(application\/(json|xml|javascript|x-javascript|yaml|toml))$/.test(mime))return true;
  const basename=(path.split(/[?#]/,1)[0]?.split('/').at(-1)||'').toLowerCase();
  // Extensionless and dotfile text (Dockerfile, LICENSE, .gitignore) must open
  // directly in Monaco, not round-trip through the binary preview fetch.
  if(textBasenames.has(basename)||basename.startsWith('dockerfile.'))return true;
  return textExtensions.has(extensionForPath(path));
}
/** Conservative byte sniff: unknown files that are not valid UTF-8 text stay binary. */
export function isLikelyTextBytes(bytes:Uint8Array):boolean {
  const sample=bytes.subarray(0,Math.min(bytes.length,64*1024));
  if(sample.includes(0))return false;
  try{
    // Validate the full small-file payload so a text-looking header cannot hide
    // binary bytes later in the file. Large media is classified from its header.
    const checked=bytes.length<=8*1024*1024?bytes:sample;
    const text=new TextDecoder('utf-8',{fatal:true}).decode(checked);
    let controls=0;
    for(const character of text){
      const code=character.charCodeAt(0);
      if(code<32&&code!==9&&code!==10&&code!==12&&code!==13)controls++;
    }
    return controls<=Math.max(1,Math.floor(text.length*0.02));
  }catch{return false;}
}
export function isMarkdownPath(path:string):boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}
export function isHtmlPath(path:string):boolean {
  return /\.(html|htm)$/i.test(path);
}
export const MAX_EDITOR_TEXT_CHARS=500_000;
