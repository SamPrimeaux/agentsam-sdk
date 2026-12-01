/**
 * Local PDF extraction adapter. Poppler is an optional host dependency.
 * No network, embedding, provider upload, or database writes occur here.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { promises as fs, constants } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findTesseract, createTesseractOcrEngine } from './tesseract-ocr.js';

const exec = promisify(execFile);
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_PAGES = 200;
const sha = value => createHash('sha256').update(value).digest('hex');
const tools = ['pdfinfo', 'pdftotext', 'pdftoppm'];
const json = value => JSON.stringify(value, null, 2) + '\n';
const env = () => ({ PATH: process.env.PATH || '', HOME: process.env.HOME || '', LC_ALL: 'C' });

async function run(executable, args, cwd, timeout = 30000) {
  try {
    return await exec(executable, args, { cwd, timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true, env: env() });
  } catch (e) {
    throw new Error(e.code === 'ENOENT' ? 'pdf_tool_unavailable:' + executable :
      e.killed ? 'pdf_tool_timeout:' + executable : 'pdf_tool_failed:' + executable);
  }
}

export async function discoverPdfRuntime() {
  const available = {};
  for (const tool of tools) {
    let result = false;
    try { await run(tool, ['-v'], os.tmpdir(), 4000); result = true; } catch {}
    available[tool] = result;
  }
  const tesseract = findTesseract();
  return { native: available.pdfinfo && available.pdftotext, render: available.pdftoppm, ocr: Boolean(tesseract), tools: available };
}

async function withSnapshot(source, fn) {
  const original = path.resolve(source);
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'agentsam-pdf-'));
  let handle;
  try {
    handle = await fs.open(original, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 5 || stat.size > MAX_BYTES) throw new Error('pdf_source_invalid_or_oversized');
    // Read at most the validated size, even if the file grows concurrently.
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error('pdf_source_changed');
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) throw new Error('pdf_source_changed');
    if (!bytes.subarray(0, 1024).includes(Buffer.from('%PDF-'))) throw new Error('pdf_header_invalid');
    const snapshot = path.join(temp, 'source.pdf');
    await fs.writeFile(snapshot, bytes, { mode: 0o600, flag: 'wx' });
    return await fn({ temp, snapshot, bytes: stat.size, sourceHash: sha(bytes), filename: path.basename(original) });
  } finally {
    await handle?.close();
    await fs.rm(temp, { recursive: true, force: true });
  }
}

async function metadata(snapshot, temp) {
  const { stdout } = await run('pdfinfo', [snapshot], temp);
  const pages = Number(/^Pages:\s+(\d+)\s*$/m.exec(stdout)?.[1]);
  if (!Number.isSafeInteger(pages) || pages < 1) throw new Error('pdf_page_count_unavailable');
  const encrypted = /^Encrypted:\s+yes\b/im.test(stdout);
  if (encrypted) throw new Error('pdf_encrypted_unsupported');
  return { pageCount: pages, encrypted, title: /^Title:\s*(.+)$/m.exec(stdout)?.[1]?.trim() || null };
}

export async function inspectPdf(source) {
  return withSnapshot(source, async s => {
    const info = await metadata(s.snapshot, s.temp);
    return { schema: 'agentsam.pdf.inspection.v1', sourceHash: s.sourceHash, filename: s.filename,
      bytes: s.bytes, ...info, runtime: await discoverPdfRuntime(), securityDisposition: 'not_scanned' };
  });
}

// Parse only Poppler's known XHTML output, not arbitrary user-supplied XML.
// The native layout coordinates are in PDF points, top-left origin.
function decodeXml(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (match, key) => {
    const named = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
    if (key in named) return named[key];
    const n = key.startsWith('#x') ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return Number.isInteger(n) && n >= 0 && n <= 0x10ffff ? String.fromCodePoint(n) : match;
  });
}
function attr(tag, key) {
  return Number(new RegExp('\\b' + key + '="([^"]+)"').exec(tag)?.[1]);
}
function box(tag) {
  const x = attr(tag, 'xMin'), y = attr(tag, 'yMin'), right = attr(tag, 'xMax'), bottom = attr(tag, 'yMax');
  if (![x, y, right, bottom].every(Number.isFinite) || right < x || bottom < y) throw new Error('pdf_layout_coordinates_invalid');
  return { x, y, width: right - x, height: bottom - y };
}
export function parsePopplerPage(xml, pageNumber) {
  const page = /<page\b([^>]*)>([\s\S]*?)<\/page>/.exec(xml);
  if (!page) throw new Error('pdf_layout_page_missing');
  const width = attr(page[1], 'width'), height = attr(page[1], 'height');
  if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) throw new Error('pdf_layout_size_invalid');
  const blocks = [];
  for (const block of page[2].matchAll(/<block\b([^>]*)>([\s\S]*?)<\/block>/g)) {
    const lines = [];
    for (const line of block[2].matchAll(/<line\b([^>]*)>([\s\S]*?)<\/line>/g)) {
      const words = [...line[2].matchAll(/<word\b([^>]*)>([\s\S]*?)<\/word>/g)].map(w => ({ text: decodeXml(w[2]), box: box(w[1]) }));
      if (words.length) lines.push({ text: words.map(w => w.text).join(' '), box: box(line[1]), words });
    }
    if (lines.length) blocks.push({ kind: 'text', text: lines.map(l => l.text).join('\n'), box: box(block[1]), lines });
  }
  return { pageNumber, width, height, coordinateSpace: 'pdf_points_top_left', blocks };
}

const key = n => String(n).padStart(6, '0');
async function writeJson(root, ref, data) {
  await fs.writeFile(path.join(root, ref), json(data), { flag: 'wx', mode: 0o600 });
}

/**
 * Extract a bounded page range to a new, explicit output directory.
 * Original bytes and unit files are retained. Partial runs are labeled, never indexed automatically.
 */
export async function extractPdf(source, { outputDir, startPage = 1, endPage, ocr = 'auto', render = false, language = 'eng' } = {}) {
  if (!outputDir || !['auto', 'off', 'required'].includes(ocr)) throw new Error('pdf_output_or_ocr_option_invalid');
  if (!Number.isSafeInteger(startPage) || startPage < 1 || (endPage != null && (!Number.isSafeInteger(endPage) || endPage < startPage))) throw new Error('pdf_page_range_invalid');
  return withSnapshot(source, async s => {
    const info = await metadata(s.snapshot, s.temp);
    const last = endPage ?? info.pageCount;
    if (last > info.pageCount || last < startPage || last - startPage + 1 > MAX_PAGES) throw new Error('pdf_page_range_exceeds_limit');
    const runtime = await discoverPdfRuntime();
    if (!runtime.native || ((render || ocr === 'required') && !runtime.render)) throw new Error('pdf_runtime_unavailable');
    const executable = ocr !== 'off' && runtime.ocr ? findTesseract() : null;
    const recognize = executable ? createTesseractOcrEngine({ executable }) : null;
    if (ocr === 'required' && !recognize) throw new Error('pdf_ocr_runtime_unavailable');
    const root = path.resolve(outputDir);
    await fs.mkdir(root, { mode: 0o700 }); // fail if target already exists; never overwrite.
    for (const dir of ['units', 'previews', 'segments']) await fs.mkdir(path.join(root, dir), { mode: 0o700 });
    await fs.copyFile(s.snapshot, path.join(root, 'source.pdf'), constants.COPYFILE_EXCL);
    const sourceSnapshotId = 'snap_' + s.sourceHash;
    const objectId = 'doc_' + s.sourceHash;
    const unitRefs = [], segmentRefs = [], failures = [], warnings = [];
    for (let pageNumber = startPage; pageNumber <= last; pageNumber++) {
      try {
        const { stdout } = await run('pdftotext', ['-f', String(pageNumber), '-l', String(pageNumber), '-bbox-layout', '-enc', 'UTF-8', s.snapshot, '-'], s.temp);
        const page = parsePopplerPage(stdout, pageNumber);
        const nativeText = page.blocks.map(b => b.text).join('\n\n');
        const needOcr = ocr === 'required' || (ocr === 'auto' && nativeText.trim().length < 30);
        let previewKey = null, recognized = null;
        if (render || (needOcr && recognize)) {
          if (!runtime.render) throw new Error('pdf_renderer_unavailable');
          const prefix = path.join(s.temp, 'page-' + key(pageNumber));
          await run('pdftoppm', ['-f', String(pageNumber), '-l', String(pageNumber), '-singlefile', '-scale-to', '1800', '-png', s.snapshot, prefix], s.temp);
          previewKey = 'previews/' + key(pageNumber) + '.png';
          await fs.copyFile(prefix + '.png', path.join(root, previewKey), constants.COPYFILE_EXCL);
          if (needOcr && recognize) {
            try { recognized = await recognize({ bytes: await fs.readFile(prefix + '.png'), mimeType: 'image/png', language }); }
            catch (error) { if (ocr === 'required') throw error; warnings.push({ pageNumber, code: 'ocr_failed' }); }
          }
          await fs.unlink(prefix + '.png');
        }
        const text = nativeText.trim() ? nativeText : (recognized?.text || '');
        const method = recognized ? (nativeText.trim() ? 'hybrid' : 'ocr') : 'native';
        const needsReview = Boolean((needOcr && !recognized) || !text.trim() || (recognized && nativeText.trim()));
        if (needOcr && !recognized) warnings.push({ pageNumber, code: 'ocr_needed_unavailable' });
        if (recognized && nativeText.trim()) warnings.push({ pageNumber, code: 'hybrid_text_requires_review' });
        if (ocr === 'off' && !nativeText.trim()) warnings.push({ pageNumber, code: 'no_native_text' });
        const unitKey = 'units/' + key(pageNumber) + '.json';
        await writeJson(root, unitKey, { ...page, extractionMethod: method,
          textDensity: nativeText.length / (page.width * page.height),
          text, previewKey, ocr: recognized ? { ...recognized, coordinateSpace: 'rendered_image_pixels' } : null,
          needsReview, images: [], tables: [], limitations: ['embedded_images_and_tables_not_structurally_extracted'] });
        unitRefs.push({ pageNumber, unitKey, needsReview });
        // Page-level segmentation is deliberately conservative. Preserve canonical units independently.
        if (text.trim()) {
          const contentHash = sha(text);
          const segmentId = 'seg_' + sha(sourceSnapshotId + ':poppler-v1:' + pageNumber + ':' + contentHash);
          const segmentKey = 'segments/' + key(pageNumber) + '.json';
          await writeJson(root, segmentKey, { schema: 'agentsam.pdf.segment.v1', segment_id: segmentId,
            source_snapshot_id: sourceSnapshotId, knowledge_object_id: objectId,
            ordinal: pageNumber - 1, content: text, content_hash: contentHash,
            artifact_key: unitKey, needsReview,
            grounding: [{ kind: 'pdf_page', sourceSnapshotId, knowledgeObjectId: objectId, segmentId,
              pageStart: pageNumber, pageEnd: pageNumber, artifactKey: unitKey, sourceKey: 'source.pdf', extractionMethod: method }] });
          segmentRefs.push({ pageNumber, segmentId, segmentKey, needsReview });
        }
      } catch (error) {
        failures.push({ pageNumber, error: error.message });
      }
    }
    await writeJson(root, 'units/index.json', unitRefs);
    await writeJson(root, 'segments/index.json', segmentRefs);
    const status = failures.length ? (unitRefs.length ? 'partial' : 'failed') :
      unitRefs.some(u => u.needsReview) ? 'needs_review' : 'complete';
    const manifest = { schema: 'agentsam.pdf.extraction.v1', status, objectId, sourceSnapshotId,
      family: 'document', sourceHash: 'sha256:' + s.sourceHash, sourceKey: 'source.pdf', filename: s.filename,
      title: info.title, pageCount: info.pageCount, range: { startPage, endPage: last }, coverage: startPage === 1 && last === info.pageCount ? 'full_document' : 'page_range',
      unitCount: unitRefs.length, unitManifestKey: 'units/index.json', segmentManifestKey: 'segments/index.json',
      artifactPrefix: '.', adapter: { id: 'poppler-local', version: '1' }, failures, warnings,
      securityDisposition: 'not_scanned', indexing: 'not_requested' };
    await writeJson(root, 'manifest.json', manifest);
    return { outputDir: root, ...manifest };
  });
}
