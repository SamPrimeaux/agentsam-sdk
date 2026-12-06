import path from 'node:path';
import sharp from 'sharp';
import opentype from 'opentype.js';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, safeSlug, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';
import { textPath, wrapLines } from './text.js';

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const DEFAULT_THEME = Object.freeze({ background: '#e9ebf1', panel: '#ffffff', text: '#161b26', muted: '#5f6b84', checkerA: '#c3c8d4', checkerB: '#e2e5ec' });

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

export async function loadFont(projectRoot, fontPath) {
  if (!fontPath) throw fail('sheet_font_required');
  const file = await readProjectFile(projectRoot, fontPath, 32 * 1024 * 1024);
  try { return opentype.parse(file.bytes.buffer.slice(file.bytes.byteOffset, file.bytes.byteOffset + file.bytes.byteLength)); } catch { throw fail('sheet_font_unreadable'); }
}

export async function pngDataUri(projectRoot, relativePath, size) {
  const file = await readProjectFile(projectRoot, relativePath, 64 * 1024 * 1024);
  const png = await sharp(file.bytes, { density: 384 }).resize(size, size, { fit: 'inside' }).png().toBuffer();
  const meta = await sharp(png).metadata();
  return { uri: `data:image/png;base64,${png.toString('base64')}`, width: meta.width, height: meta.height };
}

/**
 * Render a labeled grid board (title, column headings, one row per item, one cell per column) from data.
 * Cells reference project images; a cell backdrop can be a hex color, "checker" for transparency inspection, or "none".
 */
export async function renderSheet({ projectRoot, name, title, subtitle = '', columns = [], rows, fontPath, cell = 140, theme = {}, footer = '', outputDir = null } = {}) {
  const slug = safeSlug(name, 'sheet_name');
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 40) throw fail('sheet_rows_invalid');
  if (!Number.isInteger(cell) || cell < 48 || cell > 400) throw fail('sheet_cell_invalid');
  const colors = { ...DEFAULT_THEME, ...theme };
  for (const [key, value] of Object.entries(colors)) if (!HEX.test(value)) throw fail(`sheet_theme_color_invalid:${key}`);
  const cellCount = Math.max(...rows.map(row => row.cells?.length ?? 0), columns.length);
  if (cellCount < 1 || cellCount > 8) throw fail('sheet_cells_invalid');
  const font = await loadFont(projectRoot, fontPath);

  const pad = 40;
  const labelW = 250;
  const gap = 28;
  const headH = (subtitle ? 78 : 56) + (columns.length ? 56 : 0);
  const rowH = cell + 36;
  const rowGap = 12;
  const width = pad * 2 + labelW + cellCount * cell + (cellCount - 1) * gap + 24;
  const footerLines = footer ? wrapLines(font, footer, 13, width - pad * 2, 3) : [];
  const height = pad + headH + rows.length * (rowH + rowGap) + (footerLines.length ? footerLines.length * 20 + 16 : 0) + pad - rowGap;

  const parts = [`<defs><pattern id="chk" width="24" height="24" patternUnits="userSpaceOnUse"><rect width="24" height="24" fill="${colors.checkerB}"/><rect width="12" height="12" fill="${colors.checkerA}"/><rect x="12" y="12" width="12" height="12" fill="${colors.checkerA}"/></pattern></defs>`];
  parts.push(`<rect width="${width}" height="${height}" fill="${colors.background}"/>`);
  parts.push(textPath(font, title ?? '', { x: pad, y: pad + 24, size: 26, fill: colors.text }));
  if (subtitle) parts.push(textPath(font, subtitle, { x: pad, y: pad + 50, size: 14, fill: colors.muted }));
  const gridX = pad + labelW;
  columns.forEach((column, index) => {
    const cx = gridX + index * (cell + gap) + cell / 2;
    parts.push(textPath(font, column.label ?? '', { x: cx, y: pad + headH - 30, size: 15, fill: colors.text, anchor: 'middle' }));
    if (column.caption) parts.push(textPath(font, column.caption, { x: cx, y: pad + headH - 12, size: 11, fill: colors.muted, anchor: 'middle' }));
  });
  let y = pad + headH;
  for (const row of rows) {
    parts.push(`<rect x="${pad - 12}" y="${y}" width="${width - pad * 2 + 24}" height="${rowH}" rx="14" fill="${colors.panel}"/>`);
    parts.push(textPath(font, row.label ?? '', { x: pad + 8, y: y + rowH / 2 - 2, size: 19, fill: colors.text }));
    if (row.caption) parts.push(textPath(font, row.caption, { x: pad + 8, y: y + rowH / 2 + 20, size: 12, fill: colors.muted }));
    for (const [index, item] of (row.cells ?? []).entries()) {
      const x = gridX + index * (cell + gap);
      const top = y + (rowH - cell) / 2;
      const backdrop = item.backdrop ?? 'none';
      if (backdrop === 'checker') parts.push(`<rect x="${x}" y="${top}" width="${cell}" height="${cell}" rx="8" fill="url(#chk)"/>`);
      else if (backdrop !== 'none') {
        if (!HEX.test(backdrop)) throw fail('sheet_backdrop_invalid');
        parts.push(`<rect x="${x}" y="${top}" width="${cell}" height="${cell}" rx="8" fill="${backdrop}"/>`);
      }
      const image = await pngDataUri(projectRoot, item.path, cell * 2);
      const w = image.width / 2;
      const h = image.height / 2;
      parts.push(`<image x="${x + (cell - w) / 2}" y="${top + (cell - h) / 2}" width="${w}" height="${h}" href="${image.uri}"/>`);
    }
    y += rowH + rowGap;
  }
  footerLines.forEach((line, index) => parts.push(textPath(font, line, { x: pad, y: y + 8 + index * 20, size: 13, fill: colors.muted })));

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
  const svgBytes = Buffer.from(svg);
  const png = await sharp(svgBytes).png().toBuffer();
  const relRoot = outputDir ?? `.agentsam/primetech/sheets/${slug}`;
  const root = await ensureProjectDirectory(projectRoot, relRoot);
  await writeFileAtomic(path.join(root, `${slug}.svg`), svgBytes, 0o644);
  await writeFileAtomic(path.join(root, `${slug}.png`), png, 0o644);
  const manifest = { schema: 'primetech.sheet.v1', name: slug, width, height, rows: rows.length, columns: cellCount, svg: { path: `${relRoot}/${slug}.svg`, sha256: sha256(svgBytes) }, png: { path: `${relRoot}/${slug}.png`, sha256: sha256(png) } };
  await writeJsonAtomic(resolveProjectPath(projectRoot, `${relRoot}/${slug}.json`), manifest);
  return { ok: true, outputDir: relRoot, manifestPath: `${relRoot}/${slug}.json`, ...manifest };
}
