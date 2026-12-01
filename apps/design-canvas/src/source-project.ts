import type { CodeDocument, CodeFile, CodeLanguage } from './creative-model';

export type SourceProjectBoard = {
  id: string; filename: string; family: string; title: string; category: string;
  page: string; width: number; height: number; x: number; y: number;
  interactive: boolean; stock_asset_id?: string; flex?: boolean; source_sha256?: string;
};
export type SourceProject = {
  schema: 'agentsam.source-project.v1';
  collectionId: string;
  templateId: string;
  packageSha256: string;
  boards: SourceProjectBoard[];
  notes: Record<string, string>;
};
export type SourceProjectDocument = CodeDocument & { sourceProject: SourceProject };
const MAX_BYTES = 1_800_000;
const MAX_FILES = 256;
const HEX = /^[a-f0-9]{64}$/;
const decoder = new TextDecoder('utf-8', { fatal: true });
const pathSafe = (name: string) => name.length <= 240 && !name.includes('\\') && !name.startsWith('/') &&
  name.split('/').every(part => /^[a-zA-Z0-9_.-]+$/.test(part) && part !== '.' && part !== '..');
export const isSourceProject = (data: unknown): data is SourceProjectDocument => {
  const value = data as SourceProjectDocument | undefined;
  return !!value && value.sourceProject?.schema === 'agentsam.source-project.v1' &&
    Array.isArray(value.sourceProject.boards) && Array.isArray(value.files);
};
async function hash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes.slice().buffer);
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
function language(name: string): CodeLanguage {
  const extension = name.split('.').pop()?.toLowerCase();
  const values: Record<string, CodeLanguage> = { html: 'html', css: 'css', js: 'javascript', mjs: 'javascript', json: 'json', md: 'markdown', svg: 'svg' };
  if (!extension || !values[extension]) throw new Error('Unsupported source file: ' + name);
  return values[extension];
}
/** The source ZIP stays the canonical R2 payload. Decode only bounded, ordinary
 * UTF-8 ZIP entries. Reject encrypted archives, traversal, duplicate paths,
 * mismatched headers and compressed/uncompressed size inconsistencies. */
export async function unpackSourceCollection(buffer: ArrayBuffer, expectedSha256: string, templateId: string): Promise<SourceProjectDocument> {
  if (buffer.byteLength > MAX_BYTES || buffer.byteLength < 22 || !HEX.test(expectedSha256)) throw new Error('Invalid source package');
  const bytes = new Uint8Array(buffer), view = new DataView(buffer);
  if (await hash(bytes) !== expectedSha256) throw new Error('Source package checksum mismatch');
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  let end = bytes.length - 22;
  for (; end >= Math.max(0, bytes.length - 65_557); end--) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
  }
  if (end < Math.max(0, bytes.length - 65_557) || u16(end + 4) || u16(end + 6) || u16(end + 8) !== u16(end + 10)) throw new Error('Invalid ZIP directory');
  const count = u16(end + 10), start = u32(end + 16), length = u32(end + 12);
  if (!count || count > MAX_FILES || start + length !== end) throw new Error('Invalid ZIP bounds');
  const files: CodeFile[] = [], contents = new Map<string, Uint8Array>();
  let cursor = start, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50) throw new Error('Invalid ZIP entry');
    const flags = u16(cursor + 8), method = u16(cursor + 10), compressed = u32(cursor + 20), size = u32(cursor + 24);
    const nameLength = u16(cursor + 28), extraLength = u16(cursor + 30), commentLength = u16(cursor + 32), local = u32(cursor + 42);
    if (cursor + 46 + nameLength + extraLength + commentLength > end || (flags & 1) || ![0, 8].includes(method) || (total += size) > MAX_BYTES) throw new Error('Unsupported ZIP entry');
    const name = decoder.decode(bytes.slice(cursor + 46, cursor + 46 + nameLength));
    cursor += 46 + nameLength + extraLength + commentLength;
    if (!pathSafe(name) || contents.has(name) || local + 30 > start || u32(local) !== 0x04034b50 || u16(local + 8) !== method) throw new Error('Unsafe ZIP path or header');
    const localNameLength = u16(local + 26), localExtra = u16(local + 28), dataStart = local + 30 + localNameLength + localExtra;
    if (dataStart + compressed > start || decoder.decode(bytes.slice(local + 30, local + 30 + localNameLength)) !== name) throw new Error('Invalid ZIP file bounds');
    const packed = bytes.slice(dataStart, dataStart + compressed);
    let raw: Uint8Array;
    if (method === 0) raw = packed;
    else {
      const reader = new Blob([packed.buffer]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
      const chunks: Uint8Array[] = []; let produced = 0;
      try {
        for (;;) {
          const result = await reader.read();
          if (result.done) break;
          produced += result.value.byteLength;
          if (produced > size) { await reader.cancel(); throw new Error('ZIP entry exceeds declared size'); }
          chunks.push(result.value);
        }
      } finally { reader.releaseLock(); }
      raw = new Uint8Array(produced); let offset = 0;
      for (const chunk of chunks) { raw.set(chunk, offset); offset += chunk.length; }
    }
    if (raw.length !== size) throw new Error('ZIP size mismatch: ' + name);
    contents.set(name, raw);
    files.push({ id: 'file_' + String(i + 1), name, language: language(name), content: decoder.decode(raw) });
  }
  if (cursor !== end) throw new Error('ZIP directory size mismatch');
  const catalogBytes = contents.get('collection.json');
  if (!catalogBytes) throw new Error('Source collection has no catalog');
  const catalog = JSON.parse(decoder.decode(catalogBytes));
  if (catalog.schema !== 'agentsam.design-canvas.collection.v1' || !/^[a-z0-9-]{1,100}$/.test(catalog.id) ||
      !Array.isArray(catalog.boards) || !catalog.boards.length || catalog.boards.length > MAX_FILES) throw new Error('Invalid source collection catalog');
  const boardIds = new Set<string>();
  const boards: SourceProjectBoard[] = [];
  for (const entry of catalog.boards) {
    if (!entry || entry.family !== catalog.id || !pathSafe(entry.filename) || !entry.filename.endsWith('.html') ||
        entry.id !== catalog.id + ':' + entry.filename || boardIds.has(entry.id) ||
        typeof entry.title !== 'string' || typeof entry.category !== 'string' || typeof entry.page !== 'string' ||
        ![entry.width, entry.height].every(v => Number.isInteger(v) && v >= 100 && v <= 10000) ||
        ![entry.x, entry.y].every(Number.isFinite) || !HEX.test(entry.source_sha256 || '')) throw new Error('Invalid source artboard');
    const raw = contents.get(entry.filename);
    if (!raw || await hash(raw) !== entry.source_sha256) throw new Error('Artboard checksum mismatch: ' + entry.filename);
    boardIds.add(entry.id);
    boards.push({ id: entry.id, filename: entry.filename, family: entry.family, title: entry.title, category: entry.category, page: entry.page,
      width: entry.width, height: entry.height, x: entry.x, y: entry.y, interactive: !!entry.interactive, source_sha256: entry.source_sha256 });
  }
  const activeFileId = files.find(f => f.name === boards[0].filename)!.id;
  const result: SourceProjectDocument = { files, activeFileId, previewOpen: true,
    sourceProject: { schema: 'agentsam.source-project.v1', collectionId: catalog.id, templateId, packageSha256: expectedSha256, boards, notes: {} } };
  // Leave headroom for the canvas envelope and subsequent edits.
  if (new TextEncoder().encode(JSON.stringify(result)).length > MAX_BYTES) throw new Error('Source project exceeds workspace document limit');
  return result;
}
export function projectDocuments(project: SourceProjectDocument): Record<string, string> {
  return Object.fromEntries(project.files.map(file => [project.sourceProject.collectionId + '/' + file.name, file.content]));
}
export function inlineProjectScripts(html: string, board: SourceProjectBoard, documents: Record<string, string>): string {
  const folder = board.filename.split('/').slice(0, -1).join('/');
  return html.replace(/<script\b([^>]*?)\bsrc\s*=\s*(["'])(.*?)\2([^>]*)>\s*<\/script\s*>/gi, (tag, before, quote, source, after) => {
    if (/^(?:[a-z]+:|\/)/i.test(source)) return tag;
    const relative = (folder ? folder + '/' : '') + source.replace(/^\.\//, '');
    if (!pathSafe(relative)) throw new Error('Unsafe source dependency');
    const script = documents[board.family + '/' + relative];
    if (typeof script !== 'string') return '<!-- Missing local script: ' + relative + ' -->';
    // Preserve parser-blocking script order without exposing HTML's script tokenizer
    // to JavaScript strings containing comment or script delimiters.
    const bytes = new TextEncoder().encode(script);
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return '<script' + before + ' src="data:text/javascript;base64,' + btoa(binary) + '"' + after + '></script>';
  });
}
export function updateSourceProject(project: SourceProjectDocument, drafts: Record<string, { content: string; width?: number; height?: number }>, notes: Record<string, string>, activeBoardId?: string): SourceProjectDocument {
  const boards = project.sourceProject.boards.map(board => {
    const draft = drafts[board.id];
    return draft ? { ...board, width: draft.width ?? board.width, height: draft.height ?? board.height } : board;
  });
  const changed = new Map(boards.filter(board => drafts[board.id]).map(board => [board.filename, drafts[board.id].content]));
  const activeBoard = boards.find(board => board.id === activeBoardId);
  const activeFileId = project.files.find(file => file.name === activeBoard?.filename)?.id || project.activeFileId;
  return { ...project, activeFileId, files: project.files.map(file => changed.has(file.name) ? { ...file, content: changed.get(file.name)! } : file),
    sourceProject: { ...project.sourceProject, boards, notes } };
}

export function sourceProjectActiveBoardId(project: SourceProjectDocument): string | undefined {
  const file = project.files.find(file => file.id === project.activeFileId);
  return project.sourceProject.boards.find(board => board.filename === file?.name)?.id || project.sourceProject.boards[0]?.id;
}
