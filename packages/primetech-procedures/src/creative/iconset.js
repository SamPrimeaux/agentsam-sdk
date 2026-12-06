import path from 'node:path';
import sharp from 'sharp';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, safeSlug, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';
import { sanitizeSvg } from './svg-prepare.js';
import { renderSheet } from './sheet.js';

export const ICONSET_SHAPES = Object.freeze(['bare', 'circle', 'squircle', 'square']);
export const ICONSET_DEFAULT_SIZES = Object.freeze([1024, 512, 256, 128, 64, 32, 16]);
const HEX_ANY = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})\b/gi;
const HEX_OK = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function normalizeHex(value) {
  let hex = value.toLowerCase();
  if (hex.length === 4 || hex.length === 5) hex = `#${[...hex.slice(1, 4)].map(char => char + char).join('')}`;
  return hex.slice(0, 7);
}

function parseMark(svgText) {
  const clean = sanitizeSvg(svgText).svg;
  const match = clean.match(/<svg\b([^>]*)>([\s\S]*)<\/svg\s*>/i);
  if (!match) throw fail('iconset_mark_not_svg');
  const vb = match[1].match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1];
  const box = vb?.trim().split(/[\s,]+/).map(Number);
  if (!box || box.length !== 4 || box.some(value => !Number.isFinite(value)) || box[2] <= 0 || box[3] <= 0) throw fail('iconset_mark_viewbox_required');
  if (!match[2].trim()) throw fail('iconset_mark_empty');
  const paint = ['fill', 'stroke', 'stroke-width', 'stroke-linejoin', 'stroke-linecap', 'color'].map(name => [name, match[1].match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, 'i'))?.[1]]).filter(([, value]) => value != null);
  const inner = `<g${paint.map(([name, value]) => ` ${name}="${value}"`).join('')}>${match[2]}</g>`;
  const slots = [];
  for (const found of inner.match(HEX_ANY) ?? []) {
    const hex = normalizeHex(found);
    if (!slots.includes(hex)) slots.push(hex);
  }
  const themeable = !slots.length;
  return { inner, viewBox: box.join(' '), slots, themeable };
}

function recolor(mark, colorway) {
  const foreground = colorway.foreground;
  if (mark.themeable) {
    const color = colorway.facets?.[0] ?? foreground;
    if (!HEX_OK.test(color ?? '')) throw fail(`iconset_colorway_color_required:${colorway.id}`);
    const hasPaint = /currentColor/i.test(mark.inner);
    const body = hasPaint ? mark.inner.replace(/currentColor/gi, color) : mark.inner.replace(/^<g/, `<g fill="${color}"`);
    return body;
  }
  let targets;
  if (colorway.facets) {
    if (!Array.isArray(colorway.facets) || colorway.facets.length !== mark.slots.length) throw fail(`iconset_facet_count_mismatch:${colorway.id}:expected_${mark.slots.length}`);
    targets = colorway.facets;
  } else {
    targets = mark.slots.map(() => foreground);
  }
  if (targets.some(value => !HEX_OK.test(value ?? ''))) throw fail(`iconset_colorway_color_required:${colorway.id}`);
  const map = new Map(mark.slots.map((slot, index) => [slot, targets[index]]));
  return mark.inner.replace(HEX_ANY, found => map.get(normalizeHex(found)) ?? found);
}

function variantSvg(mark, colorway, shape, size) {
  const inner = recolor(mark, colorway);
  if (shape === 'bare') {
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${mark.viewBox}" preserveAspectRatio="xMidYMid meet">${inner}</svg>`;
  }
  const background = colorway.background;
  if (!HEX_OK.test(background ?? '')) throw fail(`iconset_colorway_background_required:${colorway.id}`);
  const inset = Number(colorway.markInset ?? 0.18);
  if (!(inset >= 0.05 && inset <= 0.35)) throw fail(`iconset_mark_inset_invalid:${colorway.id}`);
  const markSize = Math.round(size * (1 - inset * 2));
  const offset = Math.round((size - markSize) / 2);
  const tile = shape === 'circle'
    ? `<circle cx="${size / 2}" cy="${size / 2}" r="${Math.round(size * 0.465)}" fill="${background}"/>`
    : shape === 'square'
      ? `<rect width="${size}" height="${size}" fill="${background}"/>`
      : `<rect x="${Math.round(size * 0.035)}" y="${Math.round(size * 0.035)}" width="${Math.round(size * 0.93)}" height="${Math.round(size * 0.93)}" rx="${Math.round(size * 0.205)}" fill="${background}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${tile}<svg x="${offset}" y="${offset}" width="${markSize}" height="${markSize}" viewBox="${mark.viewBox}" preserveAspectRatio="xMidYMid meet">${inner}</svg></svg>`;
}

/**
 * Build a full icon set from one master mark: any number of colorways, each with a color per facet
 * (facets are the mark's distinct colors in document order), in bare, circle, squircle and square shapes,
 * as SVG and PNG, with an optional labeled board when a font is supplied.
 */
export async function buildIconSet({ projectRoot, brand, markPath = null, colorways, shapes = ['bare', 'circle', 'squircle'], sizes = ICONSET_DEFAULT_SIZES, outputDir = null, fontPath = null, boardTitle = null } = {}) {
  const slug = safeSlug(brand, 'brand');
  if (!Array.isArray(colorways) || colorways.length < 1 || colorways.length > 24) throw fail('iconset_colorways_invalid');
  if (!Array.isArray(shapes) || !shapes.length || shapes.some(shape => !ICONSET_SHAPES.includes(shape)) || new Set(shapes).size !== shapes.length) throw fail('iconset_shapes_invalid');
  if (!Array.isArray(sizes) || !sizes.length || sizes.length > 12 || sizes.some(size => !Number.isInteger(size) || size < 16 || size > 4096) || new Set(sizes).size !== sizes.length) throw fail('iconset_sizes_invalid');
  const ids = colorways.map(colorway => safeSlug(colorway?.id, 'colorway_id'));
  if (new Set(ids).size !== ids.length) throw fail('iconset_colorway_ids_duplicate');
  const sourceRel = markPath ?? `brand/${slug}/${slug}-mark.svg`;
  const source = await readProjectFile(projectRoot, sourceRel, 8 * 1024 * 1024);
  const mark = parseMark(source.bytes.toString('utf8'));
  const relRoot = outputDir ?? `brand/${slug}/icons`;
  const root = await ensureProjectDirectory(projectRoot, relRoot);
  const outputs = [];
  const findings = [];
  for (const colorway of colorways) {
    const base = `${colorway.id}`;
    for (const shape of shapes) {
      const svg = Buffer.from(variantSvg(mark, colorway, shape, 1024));
      await writeFileAtomic(path.join(root, base, `${shape}.svg`), svg, 0o644);
      outputs.push({ path: `${relRoot}/${base}/${shape}.svg`, contentType: 'image/svg+xml', bytes: svg.length, sha256: sha256(svg), colorway: colorway.id, shape });
      for (const size of sizes) {
        const png = await sharp(Buffer.from(variantSvg(mark, colorway, shape, size)), { density: 384 }).resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
        const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const visible = data.reduce((count, _, index) => (index % 4 === 3 && data[index] > 8 ? count + 1 : count), 0);
        if (visible < Math.max(4, Math.floor(info.width * info.height * 0.002))) throw fail(`iconset_mark_invisible:${colorway.id}/${shape}/${size}`);
        const cornerClear = shape === 'square' ? null : data[3] === 0 && data[(info.width - 1) * 4 + 3] === 0;
        if (cornerClear === false && shape !== 'bare') throw fail(`iconset_corners_not_transparent:${colorway.id}/${shape}/${size}`);
        if (cornerClear === false && shape === 'bare' && size === 1024) findings.push({ severity: 'info', code: 'iconset_bare_mark_touches_corner', colorway: colorway.id });
        const rel = `${relRoot}/${base}/png/${shape}-${size}.png`;
        await writeFileAtomic(path.join(root, base, 'png', `${shape}-${size}.png`), png, 0o644);
        outputs.push({ path: rel, contentType: 'image/png', bytes: png.length, sha256: sha256(png), colorway: colorway.id, shape, size });
      }
    }
  }

  let board = null;
  if (fontPath) {
    const cellSize = sizes.includes(256) ? 256 : Math.max(...sizes);
    const rows = colorways.map(colorway => ({
      label: colorway.label ?? colorway.id,
      caption: colorway.caption ?? colorway.id,
      cells: shapes.map(shape => ({ path: `${relRoot}/${colorway.id}/png/${shape}-${cellSize}.png`, backdrop: shape === 'bare' ? 'checker' : 'none' })),
    }));
    const columns = shapes.map(shape => ({ label: { bare: 'Bare, transparent', circle: 'Circle badge', squircle: 'Squircle app tile', square: 'Square tile' }[shape] }));
    board = await renderSheet({ projectRoot, name: `${slug}-icon-board`, title: boardTitle ?? `${brand} icon families`, subtitle: `${colorways.length} colorways · ${mark.themeable ? 'single-color mark' : `${mark.slots.length} facets`} · ${shapes.length} shapes · transparent SVG and PNG`, columns, rows, fontPath, cell: 132, footer: 'Checkerboard is a transparency inspection aid only; bare icons have no background.', outputDir: relRoot });
  }
  const manifest = {
    schema: 'primetech.iconset.v1', brand: slug,
    source: { path: sourceRel, sha256: sha256(source.bytes), originalPreserved: true, facets: mark.themeable ? 'single-color' : mark.slots },
    colorways: colorways.map(colorway => ({ id: colorway.id, label: colorway.label ?? colorway.id, background: colorway.background ?? null, facets: colorway.facets ?? null, foreground: colorway.foreground ?? null })),
    shapes, sizes, findings, board: board ? board.png : null, outputs,
  };
  await writeJsonAtomic(path.join(root, 'manifest.json'), manifest);
  return { ok: true, outputDir: relRoot, manifestPath: `${relRoot}/manifest.json`, ...manifest, outputCount: outputs.length };
}
