import path from 'node:path';
import sharp from 'sharp';
import opentype from 'opentype.js';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, safeSlug, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';
import { sanitizeSvg } from './svg-prepare.js';

export const FORMAT_PRESETS = Object.freeze({
  'instagram-post': { width: 1080, height: 1080 },
  'instagram-portrait': { width: 1080, height: 1350 },
  'instagram-story': { width: 1080, height: 1920 },
  'og-image': { width: 1200, height: 630 },
  'twitter-header': { width: 1500, height: 500 },
  'linkedin-banner': { width: 1584, height: 396 },
  'youtube-thumbnail': { width: 1280, height: 720 },
  'facebook-cover': { width: 1640, height: 624 },
  'a4-portrait': { width: 1240, height: 1754 },
  'business-card': { width: 1050, height: 600 },
  'square': { width: 1000, height: 1000 },
});

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const MAX_LAYERS = 60;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const round = (value, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

function validateBox(box, where) {
  if (!box || ![box.x, box.y, box.w, box.h].every(Number.isFinite) || box.w <= 0 || box.h <= 0 || box.x < 0 || box.y < 0 || box.x + box.w > 1.0001 || box.y + box.h > 1.0001) throw fail(`layout_box_invalid:${where}`);
  return box;
}

function validateColor(value, where) {
  if (!HEX.test(value ?? '')) throw fail(`layout_color_invalid:${where}`);
  return value;
}

function resolveFormats(formats) {
  if (!Array.isArray(formats) || formats.length < 1 || formats.length > 12) throw fail('layout_formats_invalid');
  return formats.map(format => {
    if (typeof format === 'string') {
      if (!Object.hasOwn(FORMAT_PRESETS, format)) throw fail(`layout_format_unknown:${format}`);
      return { id: format, ...FORMAT_PRESETS[format] };
    }
    const id = safeSlug(format?.id, 'format_id');
    if (!Number.isInteger(format.width) || !Number.isInteger(format.height) || format.width < 16 || format.height < 16 || format.width > 8192 || format.height > 8192) throw fail(`layout_format_size_invalid:${id}`);
    return { id, width: format.width, height: format.height };
  });
}

function fitText(font, text, box, size, align, letterSpacing) {
  // Largest size whose outlined text fits the box (width and height), then align inside it.
  const probe = font.getPath(text, 0, 0, 100, { kerning: true, letterSpacing });
  const bb = probe.getBoundingBox();
  const scale = Math.min(box.w / (bb.x2 - bb.x1), box.h / (bb.y2 - bb.y1));
  const fontSize = size ? Math.min(size, 100 * scale) : 100 * scale;
  const p = font.getPath(text, 0, 0, fontSize, { kerning: true, letterSpacing });
  const b = p.getBoundingBox();
  const w = b.x2 - b.x1;
  const h = b.y2 - b.y1;
  const x = align === 'left' ? box.x : align === 'right' ? box.x + box.w - w : box.x + (box.w - w) / 2;
  const y = box.y + (box.h - h) / 2;
  const placed = font.getPath(text, x - b.x1, y - b.y1, fontSize, { kerning: true, letterSpacing });
  return placed.toPathData(2);
}

async function layerMarkup(layer, index, canvas, ctx) {
  const where = `${index}:${layer.type}`;
  const variant = ctx.variants?.[ctx.format.id]?.[layer.id ?? String(index)] ?? {};
  const merged = { ...layer, ...variant, box: variant.box ?? layer.box };
  if (merged.hidden) return '';
  const n = validateBox(merged.box, where);
  const box = { x: n.x * canvas.width, y: n.y * canvas.height, w: n.w * canvas.width, h: n.h * canvas.height };
  if (merged.type === 'rect') {
    const radius = Math.max(0, Math.min(0.5, merged.radius ?? 0)) * Math.min(box.w, box.h);
    return `<rect x="${round(box.x)}" y="${round(box.y)}" width="${round(box.w)}" height="${round(box.h)}" rx="${round(radius)}" fill="${validateColor(merged.fill, where)}"${merged.opacity != null ? ` opacity="${Math.max(0, Math.min(1, merged.opacity))}"` : ''}/>`;
  }
  if (merged.type === 'text') {
    if (!ctx.font) throw fail('layout_font_required');
    const text = String(merged.text ?? '').trim();
    if (!text || text.length > 200) throw fail(`layout_text_invalid:${where}`);
    const missing = [...new Set([...text].filter(char => char.trim() && ctx.font.charToGlyph(char).index === 0))];
    if (missing.length) throw fail(`layout_font_missing_glyphs:${missing.join('')}`);
    return `<path d="${fitText(ctx.font, text, box, merged.maxSize ? merged.maxSize * canvas.height / 1000 : null, merged.align ?? 'center', merged.letterSpacing ?? 0)}" fill="${validateColor(merged.fill ?? '#111111', where)}"/>`;
  }
  if (merged.type === 'svg' || merged.type === 'image') {
    const file = await readProjectFile(ctx.projectRoot, merged.path, 32 * 1024 * 1024);
    if (merged.type === 'svg') {
      const clean = sanitizeSvg(file.bytes.toString('utf8')).svg;
      const open = clean.match(/<svg\b([^>]*)>([\s\S]*)<\/svg\s*>/i);
      const vb = open?.[1].match(/viewBox\s*=\s*"([^"]+)"/i)?.[1];
      if (!open || !vb) throw fail(`layout_svg_viewbox_missing:${where}`);
      const paint = ['fill', 'stroke', 'stroke-width', 'color'].map(name => open[1].match(new RegExp(`\\s${name}\\s*=\\s*"([^"]*)"`, 'i'))).filter(Boolean).map(found => found[0]).join('');
      const tint = merged.color ? ` color="${validateColor(merged.color, where)}" fill="${merged.color}"` : '';
      return `<svg x="${round(box.x)}" y="${round(box.y)}" width="${round(box.w)}" height="${round(box.h)}" viewBox="${esc(vb)}" preserveAspectRatio="${merged.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'}"${tint || paint}>${open[2]}</svg>`;
    }
    const meta = await sharp(file.bytes).metadata();
    if (!meta.format || !['png', 'jpeg', 'webp'].includes(meta.format)) throw fail(`layout_image_format_invalid:${where}`);
    const mime = meta.format === 'jpeg' ? 'image/jpeg' : `image/${meta.format}`;
    return `<image x="${round(box.x)}" y="${round(box.y)}" width="${round(box.w)}" height="${round(box.h)}" preserveAspectRatio="${merged.fit === 'cover' ? 'xMidYMid slice' : 'xMidYMid meet'}" href="data:${mime};base64,${file.bytes.toString('base64')}"/>`;
  }
  throw fail(`layout_layer_type_invalid:${where}`);
}

/**
 * Render one design document into many formats ("magic resize"). Layers use normalized boxes (0..1),
 * images and SVGs fit inside their boxes, text is outlined and auto-fitted, and a `variants` map can
 * override any layer's box (or hide it) for a specific format so wide and tall layouts stay deliberate.
 */
export async function renderLayout({ projectRoot, name, document, formats, fontPath = null, outputDir = null } = {}) {
  const slug = safeSlug(name, 'layout_name');
  if (!document || !Array.isArray(document.layers) || document.layers.length < 1 || document.layers.length > MAX_LAYERS) throw fail('layout_document_invalid');
  const resolved = resolveFormats(formats);
  const background = validateColor(document.background ?? '#ffffff', 'background');
  const font = fontPath ? opentype.parse((await (async () => { const f = await readProjectFile(projectRoot, fontPath, 32 * 1024 * 1024); return f.bytes.buffer.slice(f.bytes.byteOffset, f.bytes.byteOffset + f.bytes.byteLength); })())) : null;
  const relRoot = outputDir ?? `.agentsam/primetech/layouts/${slug}`;
  const root = await ensureProjectDirectory(projectRoot, relRoot);
  const outputs = [];
  for (const format of resolved) {
    const canvas = { width: format.width, height: format.height };
    const pieces = [];
    for (const [index, layer] of document.layers.entries()) pieces.push(await layerMarkup(layer, index, canvas, { projectRoot, font, format, variants: document.variants }));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${canvas.width}" height="${canvas.height}" viewBox="0 0 ${canvas.width} ${canvas.height}"><rect width="${canvas.width}" height="${canvas.height}" fill="${background}"/>${pieces.join('')}</svg>`;
    const svgBytes = Buffer.from(svg);
    const png = await sharp(svgBytes).png().toBuffer();
    await writeFileAtomic(path.join(root, `${format.id}.svg`), svgBytes, 0o644);
    await writeFileAtomic(path.join(root, `${format.id}.png`), png, 0o644);
    outputs.push({ format: format.id, width: canvas.width, height: canvas.height, svg: { path: `${relRoot}/${format.id}.svg`, sha256: sha256(svgBytes), bytes: svgBytes.length }, png: { path: `${relRoot}/${format.id}.png`, sha256: sha256(png), bytes: png.length } });
  }
  const manifest = { schema: 'primetech.layout.v1', name: slug, background, layers: document.layers.length, font: fontPath ? { path: fontPath } : null, outputs };
  await writeJsonAtomic(resolveProjectPath(projectRoot, `${relRoot}/manifest.json`), manifest);
  return { ok: true, outputDir: relRoot, manifestPath: `${relRoot}/manifest.json`, ...manifest };
}
