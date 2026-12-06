import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, safeSlug, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';
import { removeBackgroundBuffer } from './raster-transform.js';
import { loadFont, pngDataUri } from './sheet.js';
import { textPath, wrapLines } from './text.js';

export const COMPANION_DEFAULT_STATES = Object.freeze([
  { id: 'idle', label: 'Idle', description: 'Neutral, alert, breathing (top of mind / ready).' },
  { id: 'working', label: 'Working', description: 'Actively building, configuring or reviewing work.' },
  { id: 'thinking', label: 'Thinking', description: 'Processing, analyzing and planning a solution.' },
  { id: 'attention', label: 'Attention', description: 'Notices something important (look toward, ears up, ready).' },
  { id: 'success', label: 'Success', description: 'Task complete, positive result, progress achieved.' },
  { id: 'signature', label: 'Signature', description: 'The companion\'s unique signature action.' },
  { id: 'waiting', label: 'Waiting', description: 'Patient standby, calm and attentive.' },
  { id: 'error', label: 'Error', description: 'Issue or block (confused, concerned, or cannot proceed).' },
  { id: 'resting', label: 'Resting', description: 'Relaxed, low-energy, rest and recover.' },
  { id: 'blinking', label: 'Blinking', description: 'Quick blink cycle, usable in other states too.' },
]);

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const STATIONARY = new Set(['idle', 'waiting', 'blinking', 'thinking', 'attention']);

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

const clip = (value, max, code) => {
  const text = String(value ?? '').trim();
  if (!text || text.length > max || /[\u0000-\u001f]/.test(text)) throw fail(code);
  return text;
};
const list = (value, max, each, code) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > max) throw fail(code);
  return value.map(item => clip(item, each, code));
};

export const frameName = (id, state, index) => `${id}_${state}_${String(index).padStart(2, '0')}.png`;

export function normalizeCompanionSpec(input) {
  const id = safeSlug(input?.id, 'companion_id');
  const frame = { size: input?.frame?.size ?? 512, perState: input?.frame?.perState ?? 4 };
  if (!Number.isInteger(frame.size) || frame.size < 64 || frame.size > 2048) throw fail('companion_frame_size_invalid');
  if (!Number.isInteger(frame.perState) || frame.perState < 1 || frame.perState > 24) throw fail('companion_frames_per_state_invalid');
  const states = (input?.states?.length ? input.states : COMPANION_DEFAULT_STATES).map(state => ({
    id: safeSlug(state?.id, 'state_id'),
    label: clip(state?.label ?? state?.id, 40, 'companion_state_label_invalid'),
    description: clip(state?.description ?? state?.label ?? state?.id, 200, 'companion_state_description_invalid'),
  }));
  if (states.length < 1 || states.length > 24 || new Set(states.map(state => state.id)).size !== states.length) throw fail('companion_states_invalid');
  return {
    schema: 'primetech.companion.v1',
    id,
    name: clip(input?.name ?? id, 60, 'companion_name_invalid'),
    species: clip(input?.species, 80, 'companion_species_invalid'),
    role: clip(input?.role, 100, 'companion_role_invalid'),
    personality: clip(input?.personality, 240, 'companion_personality_invalid'),
    tagline: input?.tagline ? clip(input.tagline, 320, 'companion_tagline_invalid') : null,
    traits: list(input?.traits, 8, 40, 'companion_traits_invalid'),
    useCases: list(input?.useCases, 6, 40, 'companion_use_cases_invalid'),
    contexts: list(input?.contexts, 6, 40, 'companion_contexts_invalid'),
    appearance: input?.appearance ? clip(input.appearance, 600, 'companion_appearance_invalid') : null,
    referencePath: input?.referencePath ?? null,
    heroPath: input?.heroPath ?? null,
    frame, states,
  };
}

const dirOf = (id, override) => override ?? `brand/companions/${id}`;

export function companionPrompts(spec) {
  const identity = `${spec.name}, a ${spec.species} (${spec.role}). ${spec.appearance ? `${spec.appearance} ` : ''}Keep the exact same character design, proportions, colors, costume and rendering style as the attached reference image.`;
  return spec.states.map(state => ({
    state: state.id,
    frames: Array.from({ length: spec.frame.perState }, (_, index) => frameName(spec.id, state.id, index + 1)),
    prompt: `${identity} Pose set: ${state.label} — ${state.description} Draw ${spec.frame.perState} sequential animation frames in one horizontal row of equal square cells, ${spec.frame.perState} columns by 1 row. Plain flat uniform background, no shadows on the background, no text, no labels, no borders. Character centered in each cell at the same scale with the same ground line; only the pose changes between frames.`,
  }));
}

/** Write the canonical companion spec (profile, states, frame names and generation prompts) as the single data file. */
export async function planCompanion({ projectRoot, spec, companionDir = null } = {}) {
  const normalized = normalizeCompanionSpec(spec);
  const dir = dirOf(normalized.id, companionDir);
  await ensureProjectDirectory(projectRoot, dir);
  const prompts = companionPrompts(normalized);
  const record = { ...normalized, totalFrames: normalized.states.length * normalized.frame.perState, prompts };
  const rel = `${dir}/companion.json`;
  await writeJsonAtomic(resolveProjectPath(projectRoot, rel), record);
  return { ok: true, companionDir: dir, specPath: rel, id: normalized.id, stateCount: normalized.states.length, totalFrames: record.totalFrames, prompts };
}

async function loadSpec(projectRoot, dir) {
  const file = await readProjectFile(projectRoot, `${dir}/companion.json`, 2 * 1024 * 1024);
  let parsed;
  try { parsed = JSON.parse(file.bytes.toString('utf8')); } catch { throw fail('companion_spec_unreadable'); }
  return normalizeCompanionSpec(parsed);
}

async function inkBox(buffer, threshold = 16) {
  const { data, info } = await sharp(buffer).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1, area = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[(y * info.width + x) * 4 + 3] > threshold) { area += 1; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  return area ? { x0, y0, x1: x1 + 1, y1: y1 + 1, area, width: info.width, height: info.height } : null;
}

/**
 * Cut a generated strip or grid for one state into frames: remove a uniform background, crop every frame by the
 * same window (so motion is preserved), scale uniformly, align to a shared ground line, and write named square PNGs.
 */
export async function sliceCompanionFrames({ projectRoot, companionDir, id = null, state, sourcePath, cols = null, rows = 1, inset = 0, tolerance = 28, margin = 0.06, align = 'bottom', scale = null } = {}) {
  const dir = companionDir ?? dirOf(safeSlug(id, 'companion_id'));
  const spec = await loadSpec(projectRoot, dir);
  const stateId = safeSlug(state, 'state_id');
  if (!spec.states.some(item => item.id === stateId)) throw fail(`companion_state_unknown:${stateId}`);
  const columns = cols ?? Math.ceil(spec.frame.perState / rows);
  if (!Number.isInteger(columns) || !Number.isInteger(rows) || columns < 1 || rows < 1 || columns * rows < spec.frame.perState) throw fail('companion_grid_too_small');
  if (!(margin >= 0 && margin <= 0.3) || !(inset >= 0 && inset <= 200) || !['bottom', 'center'].includes(align)) throw fail('companion_slice_options_invalid');
  const source = await readProjectFile(projectRoot, sourcePath, 64 * 1024 * 1024);
  const base = await sharp(source.bytes).rotate().ensureAlpha().png().toBuffer();
  const meta = await sharp(base).metadata();
  const cellW = Math.floor(meta.width / columns);
  const cellH = Math.floor(meta.height / rows);
  if (cellW < 32 || cellH < 32) throw fail('companion_source_too_small');
  const cells = [];
  for (let index = 0; index < spec.frame.perState; index += 1) {
    const r = Math.floor(index / columns);
    const c = index % columns;
    let cell = await sharp(base).extract({ left: c * cellW + inset, top: r * cellH + inset, width: cellW - inset * 2, height: cellH - inset * 2 }).png().toBuffer();
    const corner = await sharp(cell).ensureAlpha().raw().toBuffer();
    const opaqueCorner = corner[3] > 200;
    if (opaqueCorner) cell = await removeBackgroundBuffer(cell, { color: 'auto', tolerance, feather: 14 });
    const box = await inkBox(cell);
    if (!box) throw fail(`companion_cell_empty:${index + 1}`);
    cells.push({ cell, box });
  }
  const union = cells.reduce((acc, { box }) => ({ x0: Math.min(acc.x0, box.x0), y0: Math.min(acc.y0, box.y0), x1: Math.max(acc.x1, box.x1), y1: Math.max(acc.y1, box.y1) }), { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });
  const uw = union.x1 - union.x0;
  const uh = union.y1 - union.y0;
  const target = spec.frame.size * (1 - margin * 2);
  const factor = scale ?? Math.min(target / uw, target / uh);
  const outW = Math.max(1, Math.round(uw * factor));
  const outH = Math.max(1, Math.round(uh * factor));
  if (outW > spec.frame.size || outH > spec.frame.size) throw fail('companion_scale_exceeds_frame');
  const left = Math.round((spec.frame.size - outW) / 2);
  const top = align === 'bottom' ? Math.round(spec.frame.size * (1 - margin)) - outH : Math.round((spec.frame.size - outH) / 2);
  const framesDir = `${dir}/frames`;
  const root = await ensureProjectDirectory(projectRoot, framesDir);
  const written = [];
  for (const [index, { cell }] of cells.entries()) {
    const crop = await sharp(cell).extract({ left: union.x0, top: union.y0, width: uw, height: uh }).resize(outW, outH, { kernel: 'lanczos3' }).png().toBuffer();
    const frame = await sharp({ create: { width: spec.frame.size, height: spec.frame.size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).composite([{ input: crop, left, top }]).png().toBuffer();
    const name = frameName(spec.id, stateId, index + 1);
    await writeFileAtomic(path.join(root, name), frame, 0o644);
    written.push({ path: `${framesDir}/${name}`, sha256: sha256(frame), bytes: frame.length });
  }
  const record = { schema: 'primetech.companion-slice.v1', companion: spec.id, state: stateId, source: { path: sourcePath, sha256: sha256(source.bytes), width: meta.width, height: meta.height, originalPreserved: true }, grid: { cols: columns, rows }, scale: round(factor), align, frames: written };
  await writeJsonAtomic(path.join(root, `${spec.id}_${stateId}.slice.json`), record);
  return { ok: true, ...record, recordPath: `${framesDir}/${spec.id}_${stateId}.slice.json` };
}

const round = (value, places = 4) => Math.round(value * 10 ** places) / 10 ** places;

/** Check every expected frame exists at the right size with transparency, margins and steady scale and ground line. */
export async function validateCompanion({ projectRoot, companionDir = null, id = null, driftTolerance = 0.12 } = {}) {
  const dir = companionDir ?? dirOf(safeSlug(id, 'companion_id'));
  const spec = await loadSpec(projectRoot, dir);
  const size = spec.frame.size;
  const findings = [];
  const states = [];
  let missing = 0;
  for (const state of spec.states) {
    const metrics = [];
    for (let index = 1; index <= spec.frame.perState; index += 1) {
      const rel = `${dir}/frames/${frameName(spec.id, state.id, index)}`;
      let file;
      try { file = await readProjectFile(projectRoot, rel, 32 * 1024 * 1024); } catch { missing += 1; findings.push({ severity: 'fail', code: 'frame_missing', state: state.id, frame: index }); continue; }
      const meta = await sharp(file.bytes).metadata();
      if (meta.format !== 'png' || meta.width !== size || meta.height !== size) { findings.push({ severity: 'fail', code: 'frame_size_invalid', state: state.id, frame: index, found: `${meta.width}x${meta.height} ${meta.format}` }); continue; }
      const { data, info } = await sharp(file.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      if (data[3] > 8 || data[(info.width - 1) * 4 + 3] > 8) findings.push({ severity: 'fail', code: 'frame_not_transparent', state: state.id, frame: index });
      const box = await inkBox(file.bytes);
      if (!box || box.area < size * size * 0.01) { findings.push({ severity: 'fail', code: 'frame_empty', state: state.id, frame: index }); continue; }
      if (box.x0 <= 1 || box.y0 <= 1 || box.x1 >= size - 1 || box.y1 >= size - 1) findings.push({ severity: 'warn', code: 'frame_touches_edge', state: state.id, frame: index });
      metrics.push({ frame: index, cx: (box.x0 + box.x1) / 2 / size, bottom: box.y1 / size, area: box.area });
    }
    const summary = { id: state.id, frames: metrics.length };
    if (metrics.length >= 2 && STATIONARY.has(state.id)) {
      const spread = key => Math.max(...metrics.map(item => item[key])) - Math.min(...metrics.map(item => item[key]));
      const areaRatio = Math.max(...metrics.map(item => item.area)) / Math.min(...metrics.map(item => item.area));
      Object.assign(summary, { centerDrift: round(spread('cx')), groundDrift: round(spread('bottom')), areaRatio: round(areaRatio, 2) });
      if (spread('cx') > driftTolerance || spread('bottom') > driftTolerance) findings.push({ severity: 'warn', code: 'frame_position_drift', state: state.id, centerDrift: round(spread('cx')), groundDrift: round(spread('bottom')) });
      if (areaRatio > 1.7) findings.push({ severity: 'warn', code: 'frame_scale_drift', state: state.id, areaRatio: round(areaRatio, 2) });
    }
    states.push(summary);
  }
  const status = findings.some(item => item.severity === 'fail') ? 'fail' : findings.length ? 'review' : 'pass';
  const record = { schema: 'primetech.companion-validation.v1', companion: spec.id, status, expected: { states: spec.states.length, perState: spec.frame.perState, size, total: spec.states.length * spec.frame.perState }, missing, states, findings };
  await writeJsonAtomic(resolveProjectPath(projectRoot, `${dir}/validation.json`), record);
  return { ok: status !== 'fail', ...record, recordPath: `${dir}/validation.json` };
}

const DEFAULT_THEME = Object.freeze({ background: '#0e1512', panel: '#131d18', stroke: '#2b4a34', text: '#f1f5ee', muted: '#9fb3a4', accent: '#7be04a', chip: '#1a2a21' });

/** Render the production sheet (profile, traits, metadata, naming and the full state-by-frame map) from the spec and frames. */
export async function renderCompanionSheet({ projectRoot, companionDir = null, id = null, fontPath, theme = {}, brandLine = '', outputDir = null } = {}) {
  const dir = companionDir ?? dirOf(safeSlug(id, 'companion_id'));
  const spec = await loadSpec(projectRoot, dir);
  const colors = { ...DEFAULT_THEME, ...theme };
  for (const [key, value] of Object.entries(colors)) if (!HEX.test(value)) throw fail(`companion_theme_color_invalid:${key}`);
  const font = await loadFont(projectRoot, fontPath);
  const W = 1122;
  const leftX = 24;
  const leftW = 386;
  const rightX = 424;
  const rightW = W - rightX - 24;
  const rowH = 100;
  const thumb = 84;
  const parts = [];
  const T = (text, opts) => textPath(font, text, { fill: colors.text, ...opts });
  const panel = (x, y, w, h) => parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="16" fill="${colors.panel}" stroke="${colors.stroke}" stroke-width="1.5"/>`);

  // Left column
  let y = 24;
  if (brandLine) { parts.push(T(brandLine, { x: leftX, y: y + 14, size: 13, fill: colors.muted, letterSpacing: 0.12 })); y += 30; }
  parts.push(T(`${spec.name} — ${spec.species} Companion Profile`, { x: leftX, y: y + 30, size: 25, fill: colors.accent }));
  y += 42;
  const tag = wrapLines(font, spec.tagline ?? `${spec.role}.`, 13, leftW, 5);
  tag.forEach((line, index) => parts.push(T(line, { x: leftX, y: y + 16 + index * 18, size: 13, fill: colors.muted })));
  y += tag.length * 18 + 18;
  const heroRel = spec.heroPath ?? `${dir}/frames/${frameName(spec.id, spec.states[0].id, 1)}`;
  const heroH = 300;
  panel(leftX, y, leftW, heroH);
  const hero = await pngDataUri(projectRoot, heroRel, heroH * 2);
  const hw = Math.min(leftW - 24, hero.width / 2 * (heroH - 24) / (hero.height / 2));
  const hh = hw * hero.height / hero.width;
  parts.push(`<image x="${leftX + (leftW - hw) / 2}" y="${y + (heroH - hh) / 2}" width="${hw}" height="${hh}" href="${hero.uri}"/>`);
  y += heroH + 18;

  const kv = [['Companion Name', spec.name], ['Species', spec.species], ['Role', spec.role], ['Personality', spec.personality]];
  const kvLines = kv.map(([key, value]) => [key, wrapLines(font, value, 13, leftW - 160, 3)]);
  const kvH = 52 + kvLines.reduce((sum, [, lines]) => sum + Math.max(1, lines.length) * 17 + 14, 0);
  panel(leftX, y, leftW, kvH);
  parts.push(T('Companion Profile', { x: leftX + 18, y: y + 30, size: 17, fill: colors.accent }));
  let ky = y + 54;
  for (const [key, lines] of kvLines) {
    parts.push(T(key, { x: leftX + 18, y: ky, size: 12, fill: colors.muted }));
    lines.forEach((line, index) => parts.push(T(line, { x: leftX + 160, y: ky + index * 17, size: 13 })));
    ky += Math.max(1, lines.length) * 17 + 14;
  }
  y += kvH + 14;

  const chipRow = (label, items, top) => {
    if (!items.length) return top;
    parts.push(T(label, { x: leftX + 18, y: top + 14, size: 14, fill: colors.accent }));
    let cx = leftX + 18;
    let cy = top + 26;
    for (const item of items) {
      const w = font.getAdvanceWidth(item, 12) + 24;
      if (cx + w > leftX + leftW - 18) { cx = leftX + 18; cy += 32; }
      parts.push(`<rect x="${cx}" y="${cy}" width="${w}" height="26" rx="13" fill="${colors.chip}" stroke="${colors.stroke}"/>`);
      parts.push(T(item, { x: cx + 12, y: cy + 18, size: 12 }));
      cx += w + 8;
    }
    return cy + 26 + 12;
  };
  const metaStart = y;
  const reserveH = 330;
  panel(leftX, y, leftW, reserveH);
  let cy = chipRow('Core Use Cases', spec.useCases, y + 6);
  cy = chipRow('Brand Traits', spec.traits, cy + 4);
  cy = chipRow('Recommended Contexts', spec.contexts, cy + 4);
  const metaRows = [['State Count', `${spec.states.length} states`], ['Frames per State', `${spec.frame.perState} frames`], ['Total Frames', `${spec.states.length * spec.frame.perState} frames`], ['Frame Size', `${spec.frame.size} × ${spec.frame.size} px, transparent PNG`], ['Naming', `${spec.id}_${spec.states[0].id}_01.png`]];
  parts.push(T('Production Metadata', { x: leftX + 18, y: cy + 22, size: 15, fill: colors.accent }));
  let my = cy + 46;
  for (const [key, value] of metaRows) {
    parts.push(T(key, { x: leftX + 18, y: my, size: 12, fill: colors.muted }));
    parts.push(T(value, { x: leftX + 160, y: my, size: 12 }));
    my += 22;
  }
  const leftBottom = Math.max(metaStart + reserveH, my + 12);

  // Right column: state map
  const mapH = 78 + spec.states.length * (rowH + 8) + 8;
  panel(rightX, 24, rightW, mapH);
  parts.push(T(`Animation State Map — ${spec.name}`, { x: rightX + 22, y: 58, size: 17 }));
  parts.push(T(`${spec.states.length} states × ${spec.frame.perState} frames = ${spec.states.length * spec.frame.perState} frames`, { x: rightX + 22, y: 78, size: 12, fill: colors.muted }));
  const thumbX = rightX + rightW - spec.frame.perState * (thumb + 8) - 8;
  for (let f = 0; f < spec.frame.perState; f += 1) parts.push(T(`F${f + 1}`, { x: thumbX + f * (thumb + 8) + thumb / 2, y: 98, size: 11, fill: colors.muted, anchor: 'middle' }));
  let ry = 108;
  for (const [index, state] of spec.states.entries()) {
    parts.push(`<rect x="${rightX + 12}" y="${ry}" width="${rightW - 24}" height="${rowH}" rx="12" fill="${colors.chip}" stroke="${colors.stroke}"/>`);
    parts.push(`<circle cx="${rightX + 36}" cy="${ry + 26}" r="14" fill="${colors.accent}"/>`);
    parts.push(textPath(font, String(index + 1), { x: rightX + 36, y: ry + 31, size: 14, fill: colors.background, anchor: 'middle' }));
    parts.push(T(state.label, { x: rightX + 62, y: ry + 30, size: 17 }));
    wrapLines(font, state.description, 11, thumbX - rightX - 80, 4).forEach((line, li) => parts.push(T(line, { x: rightX + 62, y: ry + 50 + li * 14, size: 11, fill: colors.muted })));
    for (let f = 0; f < spec.frame.perState; f += 1) {
      const rel = `${dir}/frames/${frameName(spec.id, state.id, f + 1)}`;
      const img = await pngDataUri(projectRoot, rel, thumb * 2);
      parts.push(`<rect x="${thumbX + f * (thumb + 8)}" y="${ry + (rowH - thumb) / 2}" width="${thumb}" height="${thumb}" rx="8" fill="${colors.background}"/>`);
      parts.push(`<image x="${thumbX + f * (thumb + 8)}" y="${ry + (rowH - thumb) / 2}" width="${thumb}" height="${thumb}" href="${img.uri}"/>`);
    }
    ry += rowH + 8;
  }
  const H = Math.max(leftBottom, 24 + mapH) + 24;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="${colors.background}"/>${parts.join('')}</svg>`;
  const svgBytes = Buffer.from(svg);
  const png = await sharp(svgBytes).png().toBuffer();
  const relRoot = outputDir ?? dir;
  const root = await ensureProjectDirectory(projectRoot, relRoot);
  await writeFileAtomic(path.join(root, `${spec.id}-production-sheet.svg`), svgBytes, 0o644);
  await writeFileAtomic(path.join(root, `${spec.id}-production-sheet.png`), png, 0o644);
  const record = { schema: 'primetech.companion-sheet.v1', companion: spec.id, width: W, height: H, svg: { path: `${relRoot}/${spec.id}-production-sheet.svg`, sha256: sha256(svgBytes) }, png: { path: `${relRoot}/${spec.id}-production-sheet.png`, sha256: sha256(png) } };
  await writeJsonAtomic(path.join(root, `${spec.id}-production-sheet.json`), record);
  return { ok: true, ...record };
}
