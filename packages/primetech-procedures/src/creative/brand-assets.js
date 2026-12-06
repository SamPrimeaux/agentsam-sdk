import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';
import { ensureProjectDirectory, readProjectFile, resolveProjectPath, safeSlug, sha256, writeFileAtomic, writeJsonAtomic } from './paths.js';
import { prepareSvg } from './svg-prepare.js';

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;
const round = (value, places = 3) => Math.round(value * 10 ** places) / 10 ** places;

function parts(svg) {
  const match = svg.match(/<svg\b([^>]*)>([\s\S]*)<\/svg\s*>/i);
  if (!match) throw fail('lockup_part_not_svg');
  const attr = name => match[1].match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, 'i'));
  const vb = attr('viewBox');
  const box = vb ? (vb[1] ?? vb[2]).trim().split(/[\s,]+/).map(Number) : null;
  if (!box || box.length !== 4 || box.some(value => !Number.isFinite(value)) || box[2] <= 0 || box[3] <= 0) throw fail('lockup_part_viewbox_missing');
  const rootPaint = ['fill', 'stroke', 'stroke-width', 'color'].map(name => [name, attr(name)]).filter(([, found]) => found).map(([name, found]) => ` ${name}="${found[1] ?? found[2]}"`).join('');
  return { box, inner: match[2], rootPaint };
}

function place(part, x, y, width, height) {
  return `<svg x="${round(x)}" y="${round(y)}" width="${round(width)}" height="${round(height)}" viewBox="${part.box.join(' ')}"${part.rootPaint}>${part.inner}</svg>`;
}

const defaultMarkPath = slug => `brand/${slug}/${slug}-mark.svg`;
const defaultWordmarkPath = slug => `.agentsam/primetech/wordmarks/${slug}/prepared.svg`;

/** Compose the brand mark and wordmark into a horizontal or stacked lockup, then prepare it. */
export async function buildLockup({ projectRoot, brand, layout = 'horizontal', markPath = null, wordmarkPath = null, gap = 0.3, wordmarkScale = 0.42, outputDir = null } = {}) {
  const slug = safeSlug(brand, 'brand');
  if (!['horizontal', 'stacked'].includes(layout)) throw fail('lockup_layout_invalid');
  if (!(gap >= 0 && gap <= 1) || !(wordmarkScale >= 0.1 && wordmarkScale <= 1)) throw fail('lockup_proportions_invalid');
  const mark = parts((await readProjectFile(projectRoot, markPath ?? defaultMarkPath(slug), 8 * 1024 * 1024)).bytes.toString('utf8'));
  const word = parts((await readProjectFile(projectRoot, wordmarkPath ?? defaultWordmarkPath(slug), 8 * 1024 * 1024)).bytes.toString('utf8'));
  const markAspect = mark.box[2] / mark.box[3];
  const wordAspect = word.box[2] / word.box[3];
  const unit = 100;
  let body;
  let width;
  let height;
  if (layout === 'horizontal') {
    const markW = unit * markAspect;
    const wordH = unit * wordmarkScale * 1.6;
    const wordW = wordH * wordAspect;
    const space = unit * gap;
    width = markW + space + wordW;
    height = unit;
    body = place(mark, 0, 0, markW, unit) + place(word, markW + space, (unit - wordH) / 2, wordW, wordH);
  } else {
    const markW = unit * markAspect;
    const wordH = unit * wordmarkScale;
    const wordW = wordH * wordAspect;
    const space = unit * gap;
    width = Math.max(markW, wordW);
    height = unit + space + wordH;
    body = place(mark, (width - markW) / 2, 0, markW, unit) + place(word, (width - wordW) / 2, unit + space, wordW, wordH);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${round(width)} ${round(height)}">${body}</svg>`;
  const relRoot = outputDir ?? `brand/${slug}/lockup-${layout}`;
  await ensureProjectDirectory(projectRoot, relRoot);
  const sourceRel = `${relRoot}/source.svg`;
  await writeFileAtomic(resolveProjectPath(projectRoot, sourceRel), Buffer.from(svg));
  const prepared = await prepareSvg({ projectRoot, sourceSvgPath: sourceRel, outputDir: relRoot, square: false, padding: 0.03 });
  const finalRel = `brand/${slug}/${slug}-lockup-${layout}.svg`;
  await writeFileAtomic(resolveProjectPath(projectRoot, finalRel), await fs.readFile(resolveProjectPath(projectRoot, `${relRoot}/prepared.svg`)), 0o644);
  return { ...prepared, lockup: { layout, path: finalRel, mark: markPath ?? defaultMarkPath(slug), wordmark: wordmarkPath ?? defaultWordmarkPath(slug) } };
}

function recolor(svg, color) {
  let out = svg.replace(/(\s(?:fill|stroke|stop-color)\s*=\s*)(["'])(?!none|transparent|currentColor|url)[^"']*\2/gi, `$1"${color}"`);
  out = out.replace(/((?:fill|stroke|stop-color)\s*:\s*)(?!none|transparent|currentColor|url)[^;"'}]+/gi, `$1${color}`);
  const root = out.match(/<svg\b[^>]*>/i)?.[0] ?? '';
  if (!/\sfill\s*=/.test(root) && !/\sfill\s*=|fill\s*:/.test(out.replace(root, ''))) out = out.replace(/<svg\b/i, `<svg fill="${color}"`);
  return out;
}

function icoFromPngs(entries) {
  const header = Buffer.alloc(6);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(entries.length, 4);
  let offset = 6 + entries.length * 16;
  const dir = entries.map(({ size, png }) => {
    const entry = Buffer.alloc(16);
    entry[0] = size >= 256 ? 0 : size;
    entry[1] = size >= 256 ? 0 : size;
    entry.writeUInt16LE(1, 4);
    entry.writeUInt16LE(32, 6);
    entry.writeUInt32LE(png.length, 8);
    entry.writeUInt32LE(offset, 12);
    offset += png.length;
    return entry;
  });
  return Buffer.concat([header, ...dir, ...entries.map(entry => entry.png)]);
}

async function renderOn(svgBytes, size, { background = null, inset = 0, width = size, height = size } = {}) {
  const fitted = await sharp(svgBytes, { density: 384 }).resize(Math.max(1, Math.round(width * (1 - inset * 2))), Math.max(1, Math.round(height * (1 - inset * 2))), { fit: 'inside' }).png().toBuffer();
  const canvas = sharp({ create: { width, height, channels: 4, background: background ?? { r: 0, g: 0, b: 0, alpha: 0 } } });
  return canvas.composite([{ input: fitted, gravity: 'center' }]).png().toBuffer();
}

/**
 * Produce the production asset set from a brand mark (and lockup when present):
 * favicons, ICO, app and maskable icons, social avatar and banners, OG image, mono variants, and a head snippet.
 */
export async function exportBrandAssets({ projectRoot, brand, markPath = null, lockupPath = null, background = '#ffffff', darkBackground = '#0b0b0d', monoDark = '#111111', monoLight = '#ffffff', outputDir = null } = {}) {
  const slug = safeSlug(brand, 'brand');
  for (const [name, value] of Object.entries({ background, darkBackground, monoDark, monoLight })) if (!HEX.test(value)) throw fail(`export_color_invalid:${name}`);
  const markRel = markPath ?? defaultMarkPath(slug);
  const markSvg = (await readProjectFile(projectRoot, markRel, 8 * 1024 * 1024)).bytes;
  let lockup = null;
  const lockupRel = lockupPath ?? `brand/${slug}/${slug}-lockup-horizontal.svg`;
  try { lockup = (await readProjectFile(projectRoot, lockupRel, 8 * 1024 * 1024)).bytes; } catch { lockup = null; }
  const relRoot = outputDir ?? `brand/${slug}/export`;
  const root = await ensureProjectDirectory(projectRoot, relRoot);
  const outputs = [];
  const emit = async (name, bytes, purpose, contentType) => {
    await writeFileAtomic(path.join(root, name), bytes, 0o644);
    outputs.push({ path: `${relRoot}/${name}`, purpose, contentType, bytes: bytes.length, sha256: sha256(bytes) });
  };
  const bg = hex => ({ r: parseInt(hex.slice(1, 3), 16), g: parseInt(hex.slice(3, 5), 16), b: parseInt(hex.slice(5, 7), 16), alpha: 1 });
  const bgFull = hex => bg(HEX.test(hex) && hex.length === 4 ? `#${[...hex.slice(1)].map(char => char + char).join('')}` : hex);

  // Favicons
  await emit('favicon.svg', markSvg, 'favicon', 'image/svg+xml');
  const ico = [];
  for (const size of [16, 32, 48]) {
    const png = await renderOn(markSvg, size, { inset: 0.04 });
    await emit(`favicon-${size}.png`, png, 'favicon', 'image/png');
    ico.push({ size, png });
  }
  await emit('favicon.ico', icoFromPngs(ico), 'favicon', 'image/x-icon');
  await emit('apple-touch-icon.png', await renderOn(markSvg, 180, { background: bgFull(background), inset: 0.14 }), 'ios', 'image/png');
  await emit('icon-192.png', await renderOn(markSvg, 192, { background: bgFull(background), inset: 0.1 }), 'android', 'image/png');
  await emit('icon-512.png', await renderOn(markSvg, 512, { background: bgFull(background), inset: 0.1 }), 'android', 'image/png');
  await emit('icon-maskable-512.png', await renderOn(markSvg, 512, { background: bgFull(background), inset: 0.2 }), 'android-maskable', 'image/png');

  // Social
  await emit('social-avatar-400.png', await renderOn(markSvg, 400, { background: bgFull(background), inset: 0.18 }), 'social', 'image/png');
  const banner = async (name, width, height, source, fill, purpose, inset) => emit(name, await renderOn(source, Math.min(width, height), { background: bgFull(fill), inset, width, height }), purpose, 'image/png');
  const hero = lockup ?? markSvg;
  await banner('og-image-1200x630.png', 1200, 630, hero, background, 'open-graph', 0.18);
  await banner('og-image-dark-1200x630.png', 1200, 630, hero, darkBackground, 'open-graph', 0.18);
  await banner('twitter-header-1500x500.png', 1500, 500, hero, background, 'social', 0.2);
  await banner('linkedin-banner-1584x396.png', 1584, 396, hero, background, 'social', 0.22);

  // Mono variants
  await emit(`${slug}-mark-mono-dark.svg`, Buffer.from(recolor(markSvg.toString('utf8'), monoDark)), 'mono-for-light-backgrounds', 'image/svg+xml');
  await emit(`${slug}-mark-mono-light.svg`, Buffer.from(recolor(markSvg.toString('utf8'), monoLight)), 'mono-for-dark-backgrounds', 'image/svg+xml');

  const head = [
    '<link rel="icon" href="/favicon.ico" sizes="48x48">',
    '<link rel="icon" href="/favicon.svg" type="image/svg+xml">',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<meta property="og:image" content="/og-image-1200x630.png">',
    '<meta property="og:image:width" content="1200"><meta property="og:image:height" content="630">',
  ].join('\n');
  await emit('head.html', Buffer.from(`${head}\n`), 'html-snippet', 'text/html');
  const icons = [
    { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ];
  await emit('manifest-icons.json', Buffer.from(`${JSON.stringify({ icons }, null, 2)}\n`), 'pwa-icons', 'application/json');

  const manifest = { schema: 'primetech.brand-export.v1', brand: slug, mark: { path: markRel, sha256: sha256(markSvg) }, lockup: lockup ? { path: lockupRel, used: true } : { used: false }, colors: { background, darkBackground, monoDark, monoLight }, outputs };
  await writeJsonAtomic(path.join(root, 'manifest.json'), manifest);
  return { ok: true, outputDir: relRoot, manifestPath: `${relRoot}/manifest.json`, ...manifest };
}
