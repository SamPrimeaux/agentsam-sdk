import path from 'node:path';
import sharp from 'sharp';
import { optimize } from 'svgo';
import { ensureProjectDirectory, readProjectFile, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';

const MAX_SVG_BYTES = 8 * 1024 * 1024;
const PROBE_PX = 1024;
const INK_ALPHA = 8;
const PREVIEW_SIZES = Object.freeze([256, 32, 16]);
const COLOR_HEX = /(?:fill|stroke|stop-color|flood-color|lighting-color|color)\s*[:=]\s*["']?\s*(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3}))\b/gi;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

const round = (value, places = 3) => Math.round(value * 10 ** places) / 10 ** places;

function rootTagOf(svg) {
  const match = svg.match(/<svg\b[^>]*>/i);
  if (!match) throw fail('svg_root_missing');
  return match[0];
}

function rootAttr(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  return match ? (match[1] ?? match[2]) : null;
}

function unitless(value) {
  const match = String(value ?? '').trim().match(/^(\d*\.?\d+)(?:px)?$/i);
  return match ? Number(match[1]) : null;
}

function resolveViewBox(tag) {
  const declared = rootAttr(tag, 'viewBox');
  if (declared) {
    const box = declared.trim().split(/[\s,]+/).map(Number);
    if (box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0) return box;
    throw fail('svg_viewbox_invalid');
  }
  const width = unitless(rootAttr(tag, 'width'));
  const height = unitless(rootAttr(tag, 'height'));
  if (width > 0 && height > 0) return [0, 0, width, height];
  throw fail('svg_viewbox_unresolvable');
}

function withRootAttrs(svg, attrs, drop = []) {
  return svg.replace(/<svg\b([^>]*?)(\s*\/)?>/i, (_, rest, selfClose = '') => {
    let next = rest;
    for (const key of [...Object.keys(attrs), ...drop]) {
      next = next.replace(new RegExp(`\\s${key}\\s*=\\s*(?:"[^"]*"|'[^']*')`, 'i'), '');
    }
    for (const [key, value] of Object.entries(attrs)) next += ` ${key}="${value}"`;
    return `<svg${next}${selfClose}>`;
  });
}

// Sanitize by removal and report exactly what was removed; an LLM-made master should be usable, not rejected.
function sanitize(source) {
  const removed = [];
  let svg = source;
  const strip = (code, pattern, replacement = '', { silent = false } = {}) => {
    const matches = svg.match(pattern);
    if (!matches?.length) return;
    if (!silent) removed.push({ code, count: matches.length });
    svg = svg.replace(pattern, replacement);
  };
  strip('doctype', /<!DOCTYPE[^>[]*(?:\[[\s\S]*?\])?\s*>/gi, '', { silent: true }); // editor exports carry one; entities are never honored
  strip('script_element', /<script\b[\s\S]*?<\/script\s*>/gi);
  strip('foreign_object', /<foreignObject\b[\s\S]*?<\/foreignObject\s*>/gi);
  strip('event_handler', /\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*')/gi);
  strip('javascript_uri', /\s(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi);
  strip('external_image', /<image\b[^>]*\bhref\s*=\s*(?:"https?:[^"]*"|'https?:[^']*')[^>]*?(?:\/>|>[\s\S]*?<\/image\s*>)/gi);
  strip('external_reference', /\s(?:xlink:)?href\s*=\s*(?:"https?:[^"]*"|'https?:[^']*')/gi);
  strip('external_url_function', /url\(\s*['"]?https?:[^)]*\)/gi, 'none');
  return { svg, removed };
}

export const sanitizeSvg = sanitize;

async function probeInk(svg, viewBox) {
  const [minX, minY, vbW, vbH] = viewBox;
  const scale = PROBE_PX / Math.max(vbW, vbH);
  const sized = withRootAttrs(svg, { width: Math.max(1, Math.round(vbW * scale)), height: Math.max(1, Math.round(vbH * scale)) });
  const { data, info } = await sharp(Buffer.from(sized)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let x0 = info.width, y0 = info.height, x1 = -1, y1 = -1, ink = 0;
  for (let y = 0; y < info.height; y += 1) {
    for (let x = 0; x < info.width; x += 1) {
      if (data[(y * info.width + x) * 4 + 3] > INK_ALPHA) {
        ink += 1;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (!ink) throw fail('svg_renders_empty');
  const alphaAt = (x, y) => data[(y * info.width + x) * 4 + 3];
  const corners = [alphaAt(0, 0), alphaAt(info.width - 1, 0), alphaAt(0, info.height - 1), alphaAt(info.width - 1, info.height - 1)];
  const sx = info.width / vbW;
  const sy = info.height / vbH;
  return {
    box: { x0: minX + x0 / sx, y0: minY + y0 / sy, x1: minX + (x1 + 1) / sx, y1: minY + (y1 + 1) / sy },
    fullBleed: corners.every(alpha => alpha >= 250),
  };
}

function normalizeBox({ x0, y0, x1, y1 }, padding, square) {
  const inkW = x1 - x0;
  const inkH = y1 - y0;
  const pad = padding * Math.max(inkW, inkH);
  if (!square) return [x0 - pad, y0 - pad, inkW + 2 * pad, inkH + 2 * pad].map(value => round(value));
  const side = Math.max(inkW, inkH) + 2 * pad;
  return [(x0 + x1) / 2 - side / 2, (y0 + y1) / 2 - side / 2, side, side].map(value => round(value));
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map(index => parseInt(hex.slice(index, index + 2), 16) / 255)
    .map(channel => (channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function extractPalette(svg) {
  const counts = new Map();
  for (const match of svg.matchAll(COLOR_HEX)) {
    let hex = match[1].slice(1).toLowerCase();
    if (hex.length <= 4) hex = [...hex].map(char => char + char).join('');
    counts.set(`#${hex.slice(0, 6)}`, (counts.get(`#${hex.slice(0, 6)}`) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([hex, count]) => {
    const lum = luminance(hex);
    return { hex, count, contrastOnWhite: round(1.05 / (lum + 0.05), 2), contrastOnBlack: round((lum + 0.05) / 0.05, 2) };
  });
}

async function renderPreview(svg, viewBox, size) {
  const aspect = viewBox[2] / viewBox[3];
  const width = aspect >= 1 ? size : Math.max(1, Math.round(size * aspect));
  const height = aspect >= 1 ? Math.max(1, Math.round(size / aspect)) : size;
  const image = sharp(Buffer.from(withRootAttrs(svg, { width, height }))).ensureAlpha();
  const [{ data, info }, png] = await Promise.all([
    image.clone().raw().toBuffer({ resolveWithObject: true }),
    image.clone().png({ compressionLevel: 9 }).toBuffer(),
  ]);
  let alpha = 0;
  for (let index = 3; index < data.length; index += 4) alpha += data[index];
  return { png, size, inkRatio: round(alpha / 255 / (info.width * info.height), 4) };
}

export async function prepareSvg({ projectRoot, sourceSvgPath, outputDir = '.agentsam/primetech/svg-prepare', padding = 0.08, square = true } = {}) {
  if (!(padding >= 0 && padding <= 0.4)) throw fail('svg_padding_invalid');
  const source = await readProjectFile(projectRoot, sourceSvgPath, MAX_SVG_BYTES);
  const sourceText = source.bytes.toString('utf8');
  if (!/<svg\b/i.test(sourceText)) throw fail('svg_root_missing');

  const sanitized = sanitize(sourceText);
  let optimized;
  let pathDataKept = false;
  const runSvgo = overrides => optimize(sanitized.svg, {
    multipass: true,
    plugins: [{ name: 'preset-default', params: { overrides: { removeViewBox: false, removeTitle: false, ...overrides } } }, 'removeScriptElement'],
  }).data;
  try {
    optimized = runSvgo({});
  } catch {
    // svgo's path rewriter can crash on valid but unusual path data (seen on font outlines); keep the paths as written.
    try {
      optimized = runSvgo({ convertPathData: false });
      pathDataKept = true;
    } catch (cause) {
      throw Object.assign(fail('svg_parse_failed'), { cause });
    }
  }

  const originalBox = resolveViewBox(rootTagOf(optimized));
  const ink = await probeInk(withRootAttrs(optimized, { viewBox: originalBox.join(' ') }), originalBox);
  const box = normalizeBox(ink.box, padding, square);
  let prepared = withRootAttrs(optimized, { viewBox: box.join(' ') }, ['width', 'height']);
  if (!/\sxmlns\s*=/.test(rootTagOf(prepared))) prepared = withRootAttrs(prepared, { xmlns: 'http://www.w3.org/2000/svg' });
  // A mark that declares no color at all can never be recolored downstream; make it themeable without changing how it renders.
  const rootBody = prepared.replace(/<svg\b[^>]*>/i, '');
  const themeable = !rootAttr(rootTagOf(prepared), 'fill') && !/\s(?:fill|stroke|style|class)\s*=|<style\b|currentColor/i.test(rootBody);
  if (themeable) prepared = withRootAttrs(prepared, { fill: 'currentColor' });
  const preparedBytes = Buffer.from(`${prepared.trim()}\n`);

  const previews = await Promise.all(PREVIEW_SIZES.map(size => renderPreview(prepared, box, size)));
  const ink16 = previews.find(preview => preview.size === 16).inkRatio;
  const ink32 = previews.find(preview => preview.size === 32).inkRatio;
  const palette = extractPalette(prepared);
  const features = {
    text: /<text\b/i.test(prepared),
    embeddedRaster: /<image\b/i.test(prepared),
    gradients: /<(?:linearGradient|radialGradient)\b/i.test(prepared),
    filters: /<filter\b/i.test(prepared),
    currentColor: /currentColor/i.test(prepared),
    fullBleedBackground: ink.fullBleed,
  };

  const findings = [];
  const note = (severity, code, message) => findings.push({ severity, code, message });
  if (sanitized.removed.length) note('warn', 'svg_unsafe_content_removed', `Removed unsafe or external content: ${sanitized.removed.map(item => `${item.code}×${item.count}`).join(', ')}. Review the source's origin.`);
  if (features.text) note('warn', 'svg_text_not_outlined', 'Contains live <text>; rendering depends on installed fonts. Convert wordmark text to outlines before approving the master.');
  if (features.embeddedRaster) note('warn', 'svg_embedded_raster', 'Embeds a raster <image>; it will not scale as a vector mark.');
  if (features.fullBleedBackground) note('warn', 'svg_full_bleed_background', 'Artwork fills the canvas with an opaque background; shape variants (circle, squircle) will double the background. Provide the mark without its own background.');
  if (ink16 < 0.05) note('warn', 'svg_sparse_at_16px', `Only ${(ink16 * 100).toFixed(1)}% of the 16px canvas is inked; fine detail will disappear. Provide a simplified small-size master.`);
  if (preparedBytes.length > 200 * 1024) note('warn', 'svg_heavy_for_icon', `Prepared master is ${Math.round(preparedBytes.length / 1024)} KB; consider simplifying paths.`);
  if (pathDataKept) note('info', 'svg_path_data_unoptimized', 'Path data was kept as written because the optimizer could not rewrite it safely. Rendering is unchanged.');
  if (themeable) note('info', 'svg_made_themeable', 'The mark declared no colors; set fill="currentColor" on the root so icon and lockup builders can recolor it. Rendering is unchanged.');
  if (features.gradients || features.filters) note('info', 'svg_gradients_or_filters', 'Gradients or filters present; monochrome and small-size variants may need a simplified master.');
  if (palette.length > 6) note('info', 'svg_many_colors', `${palette.length} distinct colors; a brand mark usually needs fewer.`);
  const grew = ink.box.x1 - ink.box.x0 < originalBox[2] * 0.9 || ink.box.y1 - ink.box.y0 < originalBox[3] * 0.9;
  if (grew) note('info', 'svg_viewbox_fitted', `ViewBox fitted from ${originalBox.map(value => round(value, 2)).join(' ')} to ${box.join(' ')} with ${Math.round(padding * 100)}% padding.`);

  const root = await ensureProjectDirectory(projectRoot, outputDir);
  const outputs = [];
  const record = (relative, contentType, bytes) => outputs.push({ path: relative, contentType, bytes: bytes.length, sha256: sha256(bytes) });
  await writeFileAtomic(path.join(root, 'prepared.svg'), preparedBytes);
  record('prepared.svg', 'image/svg+xml', preparedBytes);
  for (const preview of previews) {
    const relative = `preview/${preview.size}.png`;
    await writeFileAtomic(path.join(root, relative), preview.png);
    record(relative, 'image/png', preview.png);
  }

  const status = findings.some(finding => finding.severity === 'warn') ? 'review' : 'pass';
  const manifest = {
    schema: 'primetech.svg-prepare.v1',
    status,
    source: { path: sourceSvgPath, bytes: source.bytes.length, sha256: sha256(source.bytes), originalPreserved: true },
    prepared: { path: 'prepared.svg', bytes: preparedBytes.length, sha256: sha256(preparedBytes), viewBox: box, sourceViewBox: originalBox, square },
    sanitize: { removed: sanitized.removed },
    palette,
    features,
    legibility: { ink16, ink32, sparseAt16: ink16 < 0.05 },
    findings,
    outputs,
  };
  await writeJsonAtomic(path.join(root, 'manifest.json'), manifest);
  return { ok: true, status, outputDir, manifestPath: path.join(outputDir, 'manifest.json'), ...manifest };
}
