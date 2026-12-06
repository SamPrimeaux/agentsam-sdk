import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import opentype from 'opentype.js';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, safeSlug, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';
import { prepareSvg } from './svg-prepare.js';

const MAX_CANDIDATES = 12;
const MAX_CANDIDATE_BYTES = 512 * 1024;
const CELL = 256;
const GAP = 24;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

async function exists(target) {
  try { await fs.access(target); return true; } catch { return false; }
}

function rankKey(entry) {
  return [entry.status === 'pass' ? 0 : 1, entry.warnings, -(entry.ink16 ?? 0)];
}

function compareRank(a, b) {
  const x = rankKey(a);
  const y = rankKey(b);
  for (let i = 0; i < x.length; i += 1) if (x[i] !== y[i]) return x[i] - y[i];
  return a.id.localeCompare(b.id);
}

async function contactSheet(root, entries, reference) {
  const columns = entries.length + (reference ? 1 : 0);
  const width = GAP + columns * (CELL + GAP);
  const height = GAP + CELL + GAP + CELL + GAP + 32 + GAP;
  const layers = [];
  let column = 0;
  const x = () => GAP + column * (CELL + GAP);
  const tile = (left, top, fill) => ({
    input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${CELL}" height="${CELL}"><rect width="${CELL}" height="${CELL}" rx="12" fill="${fill}"/></svg>`),
    left, top,
  });
  if (reference) {
    const png = await sharp(reference).resize(CELL, CELL, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
    layers.push(tile(x(), GAP, '#ffffff'), { input: png, left: x(), top: GAP });
    column += 1;
  }
  for (const entry of entries) {
    const left = x();
    const big = await fs.readFile(path.join(root, entry.id, 'preview', '256.png'));
    layers.push(tile(left, GAP, '#ffffff'), tile(left, GAP + CELL + GAP, '#111111'));
    layers.push({ input: big, left, top: GAP });
    layers.push({ input: big, left, top: GAP + CELL + GAP });
    layers.push({ input: await fs.readFile(path.join(root, entry.id, 'preview', '32.png')), left: left + 8, top: GAP + 2 * (CELL + GAP) });
    layers.push({ input: await fs.readFile(path.join(root, entry.id, 'preview', '16.png')), left: left + 56, top: GAP + 2 * (CELL + GAP) + 8 });
    column += 1;
  }
  return sharp({ create: { width, height, channels: 4, background: '#e9e9ec' } }).composite(layers).png().toBuffer();
}

/**
 * Ingest several candidate marks (written by an agent or supplied by the user), prepare each one,
 * and rank them side by side on light and dark backgrounds and at 32px and 16px. Nothing becomes
 * a brand mark until selectMark is called.
 */
export async function proposeMarks({ projectRoot, brand, candidates, referencePath = null, outputDir = null } = {}) {
  const slug = safeSlug(brand, 'brand');
  if (!Array.isArray(candidates) || candidates.length < 1 || candidates.length > MAX_CANDIDATES) throw fail('mark_candidates_invalid');
  const seen = new Set();
  const normalized = candidates.map((candidate, index) => {
    const id = safeSlug(candidate?.id ?? `option-${index + 1}`, 'candidate_id');
    if (seen.has(id)) throw fail('mark_candidate_id_duplicate');
    seen.add(id);
    const svg = String(candidate?.svg ?? '');
    if (!/<svg\b/i.test(svg)) throw fail('mark_candidate_svg_invalid');
    const bytes = Buffer.from(svg);
    if (bytes.length > MAX_CANDIDATE_BYTES) throw fail('mark_candidate_oversized');
    return { id, label: candidate?.label ? String(candidate.label).slice(0, 120) : id, bytes };
  });

  const relRoot = outputDir ?? `.agentsam/primetech/marks/${slug}/${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;
  const root = await ensureProjectDirectory(projectRoot, relRoot);
  const results = [];
  for (const candidate of normalized) {
    const sourceRel = `${relRoot}/${candidate.id}/source.svg`;
    await writeFileAtomic(path.join(root, candidate.id, 'source.svg'), candidate.bytes);
    let entry;
    try {
      const prepared = await prepareSvg({ projectRoot, sourceSvgPath: sourceRel, outputDir: `${relRoot}/${candidate.id}` });
      entry = {
        id: candidate.id, label: candidate.label, ok: true, status: prepared.status,
        warnings: prepared.findings.filter(finding => finding.severity === 'warn').length,
        findings: prepared.findings.map(finding => finding.code),
        ink16: prepared.legibility.ink16, ink32: prepared.legibility.ink32,
        palette: prepared.palette.map(color => color.hex),
        preparedPath: `${relRoot}/${candidate.id}/prepared.svg`,
        preparedSha256: prepared.prepared.sha256,
      };
    } catch (error) {
      entry = { id: candidate.id, label: candidate.label, ok: false, status: 'rejected', warnings: 99, error: error.code ?? error.message, ink16: 0 };
    }
    results.push(entry);
  }

  const usable = results.filter(entry => entry.ok);
  const ranked = [...usable].sort(compareRank);
  let sheetPath = null;
  if (usable.length) {
    const referenceBytes = referencePath ? (await readProjectFile(projectRoot, referencePath, 32 * 1024 * 1024)).bytes : null;
    const sheet = await contactSheet(root, ranked, referenceBytes);
    await writeFileAtomic(path.join(root, 'contact-sheet.png'), sheet);
    sheetPath = `${relRoot}/contact-sheet.png`;
  }
  const manifest = {
    schema: 'primetech.mark-proposal.v1',
    brand: slug,
    reference: referencePath,
    order: ranked.map(entry => entry.id),
    sheetOrder: 'left to right, best first; the reference raster (if any) is the first tile',
    candidates: [...ranked, ...results.filter(entry => !entry.ok)],
    sheet: sheetPath,
    selected: null,
  };
  await writeJsonAtomic(path.join(root, 'proposal.json'), manifest);
  return { ok: usable.length > 0, outputDir: relRoot, manifestPath: `${relRoot}/proposal.json`, ...manifest };
}

/** Promote one prepared candidate to the brand's mark. The source candidate and the previous mark are recorded. */
export async function selectMark({ projectRoot, brand, proposalDir, candidateId, acceptReview = false, brandDir = null } = {}) {
  const slug = safeSlug(brand, 'brand');
  const id = safeSlug(candidateId, 'candidate_id');
  const proposal = JSON.parse((await readProjectFile(projectRoot, `${proposalDir}/proposal.json`, 4 * 1024 * 1024)).bytes.toString('utf8'));
  if (proposal.brand !== slug) throw fail('mark_proposal_brand_mismatch');
  const entry = proposal.candidates.find(candidate => candidate.id === id && candidate.ok);
  if (!entry) throw fail('mark_candidate_not_found');
  if (entry.status !== 'pass' && !acceptReview) throw fail('mark_candidate_needs_review');
  const prepared = await readProjectFile(projectRoot, entry.preparedPath, 8 * 1024 * 1024);
  if (sha256(prepared.bytes) !== entry.preparedSha256) throw fail('mark_candidate_changed_since_proposal');

  const dir = brandDir ?? `brand/${slug}`;
  const root = await ensureProjectDirectory(projectRoot, dir);
  const markRel = `${dir}/${slug}-mark.svg`;
  const markAbs = resolveProjectPath(projectRoot, markRel);
  const previous = (await exists(markAbs)) ? sha256(await fs.readFile(markAbs)) : null;
  await writeFileAtomic(markAbs, prepared.bytes, 0o644);
  const record = {
    schema: 'primetech.brand-mark.v1', brand: slug,
    mark: { path: markRel, sha256: sha256(prepared.bytes), previousSha256: previous },
    selectedFrom: { proposal: `${proposalDir}/proposal.json`, candidate: id, label: entry.label, status: entry.status, findings: entry.findings, acceptedReview: entry.status !== 'pass' },
    palette: entry.palette,
  };
  await writeJsonAtomic(path.join(root, `${slug}-mark.json`), record);
  proposal.selected = { candidate: id, mark: markRel };
  await writeJsonAtomic(resolveProjectPath(projectRoot, `${proposalDir}/proposal.json`), proposal);
  return { ok: true, ...record, recordPath: `${dir}/${slug}-mark.json` };
}

/** Outline text with a supplied font into a real vector wordmark (no live text), then prepare it. */
export async function buildWordmark({ projectRoot, brand, text, fontPath, letterSpacing = 0, outputDir = null } = {}) {
  const slug = safeSlug(brand, 'brand');
  const label = String(text ?? '').trim();
  if (!label || label.length > 80 || /[\u0000-\u001f]/.test(label)) throw fail('wordmark_text_invalid');
  if (!Number.isFinite(letterSpacing) || letterSpacing < -0.2 || letterSpacing > 1) throw fail('wordmark_letter_spacing_invalid');
  const fontFile = await readProjectFile(projectRoot, fontPath, 32 * 1024 * 1024);
  let font;
  try {
    font = opentype.parse(fontFile.bytes.buffer.slice(fontFile.bytes.byteOffset, fontFile.bytes.byteOffset + fontFile.bytes.byteLength));
  } catch { throw fail('wordmark_font_unreadable'); }
  const size = 200;
  const missing = [...new Set([...label].filter(char => char.trim() && font.charToGlyph(char).index === 0))];
  if (missing.length) throw fail(`wordmark_font_missing_glyphs:${missing.join('')}`);

  const glyphPath = font.getPath(label, 0, 0, size, { kerning: true, letterSpacing });
  const box = glyphPath.getBoundingBox();
  if (!(box.x2 > box.x1) || !(box.y2 > box.y1)) throw fail('wordmark_empty');
  const d = glyphPath.toPathData(2);
  const w = round(box.x2 - box.x1);
  const h = round(box.y2 - box.y1);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${round(box.x1)} ${round(box.y1)} ${w} ${h}"><title>${esc(label)}</title><path d="${d}"/></svg>`;
  const relRoot = outputDir ?? `.agentsam/primetech/wordmarks/${slug}`;
  await ensureProjectDirectory(projectRoot, relRoot);
  const sourceRel = `${relRoot}/source.svg`;
  await writeFileAtomic(resolveProjectPath(projectRoot, sourceRel), Buffer.from(svg));
  const prepared = await prepareSvg({ projectRoot, sourceSvgPath: sourceRel, outputDir: relRoot, square: false, padding: 0.04 });
  const meta = { schema: 'primetech.wordmark.v1', brand: slug, text: label, font: { path: fontPath, sha256: sha256(fontFile.bytes), family: font.names?.fontFamily?.en ?? null }, letterSpacing, outlined: true };
  await writeJsonAtomic(resolveProjectPath(projectRoot, `${relRoot}/wordmark.json`), meta);
  return { ...prepared, wordmark: meta, wordmarkPath: `${relRoot}/wordmark.json` };
}
