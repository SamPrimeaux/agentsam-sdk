import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { buildLockup, exportBrandAssets } from '../src/creative/brand-assets.js';
import { renderLayout } from '../src/creative/layout.js';
import { transformRaster } from '../src/creative/raster-transform.js';

async function project(files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-brand-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

const mark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="40" fill="#0a7"/><path d="M32 56 L50 28 L68 56 Z" fill="#fff"/></svg>';
const wordmark = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 300 60"><path d="M0 0H300V60H0Z" fill="#123"/></svg>';

function font() {
  const glyph = (name, unicode) => {
    const p = new opentype.Path();
    p.moveTo(100, 0); p.lineTo(100, 700); p.lineTo(500, 700); p.lineTo(500, 0); p.close();
    return new opentype.Glyph({ name, unicode, advanceWidth: 600, path: p });
  };
  const notdef = new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 600, path: new opentype.Path() });
  return Buffer.from(new opentype.Font({ familyName: 'T', styleName: 'R', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs: [notdef, glyph('A', 65), glyph('B', 66)] }).toArrayBuffer());
}

test('buildLockup composes mark and wordmark horizontally and stacked, keeping proportions', async () => {
  const root = await project({ 'brand/acme/acme-mark.svg': mark, '.agentsam/primetech/wordmarks/acme/prepared.svg': wordmark });
  const horizontal = await buildLockup({ projectRoot: root, brand: 'acme', layout: 'horizontal' });
  const stacked = await buildLockup({ projectRoot: root, brand: 'acme', layout: 'stacked' });
  const [, , hw, hh] = horizontal.prepared.viewBox;
  const [, , sw, sh] = stacked.prepared.viewBox;
  assert.ok(hw / hh > 2, 'horizontal lockup is wide');
  assert.ok(sh / sw > 0.6, 'stacked lockup is much taller than the horizontal one');
  assert.equal(horizontal.lockup.path, 'brand/acme/acme-lockup-horizontal.svg');
  assert.match(await fs.readFile(path.join(root, stacked.lockup.path), 'utf8'), /<svg/);
  await assert.rejects(buildLockup({ projectRoot: root, brand: 'acme', layout: 'diagonal' }), /lockup_layout_invalid/);
  await assert.rejects(buildLockup({ projectRoot: root, brand: 'missing' }), /ENOENT|no such file/);
});

test('exportBrandAssets writes the full production set with correct sizes, a valid ICO and mono variants', async () => {
  const root = await project({ 'brand/acme/acme-mark.svg': mark });
  const result = await exportBrandAssets({ projectRoot: root, brand: 'acme', background: '#ffffff' });
  const dims = async name => { const m = await sharp(path.join(root, result.outputDir, name)).metadata(); return [m.width, m.height]; };
  assert.deepEqual(await dims('apple-touch-icon.png'), [180, 180]);
  assert.deepEqual(await dims('icon-maskable-512.png'), [512, 512]);
  assert.deepEqual(await dims('og-image-1200x630.png'), [1200, 630]);
  assert.deepEqual(await dims('twitter-header-1500x500.png'), [1500, 500]);
  assert.deepEqual(await dims('linkedin-banner-1584x396.png'), [1584, 396]);
  const ico = await fs.readFile(path.join(root, result.outputDir, 'favicon.ico'));
  assert.equal(ico.readUInt16LE(0), 0);
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(ico.readUInt16LE(4), 3);
  assert.equal(ico.subarray(ico.readUInt32LE(18), ico.readUInt32LE(18) + 4).toString('hex'), '89504e47');
  const mono = await fs.readFile(path.join(root, result.outputDir, 'acme-mark-mono-dark.svg'), 'utf8');
  assert.doesNotMatch(mono, /#0a7|#fff/i);
  assert.match(mono, /#111111/);
  const { data, info } = await sharp(path.join(root, result.outputDir, 'icon-maskable-512.png')).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 3)], [255, 255, 255], 'maskable corner is solid background');
  const mid = (Math.floor(info.height * 0.62) * info.width + Math.floor(info.width / 2)) * info.channels;
  assert.deepEqual([...data.subarray(mid, mid + 3)], [0, 170, 119], 'mark is drawn at center');
  assert.ok(result.outputs.every(o => /^[0-9a-f]{64}$/.test(o.sha256)));
  assert.equal(result.lockup.used, false);
  await assert.rejects(exportBrandAssets({ projectRoot: root, brand: 'acme', background: 'red' }), /export_color_invalid:background/);
});

test('exportBrandAssets uses the lockup for banners when one exists', async () => {
  const root = await project({ 'brand/acme/acme-mark.svg': mark, '.agentsam/primetech/wordmarks/acme/prepared.svg': wordmark });
  await buildLockup({ projectRoot: root, brand: 'acme', layout: 'horizontal' });
  const result = await exportBrandAssets({ projectRoot: root, brand: 'acme' });
  assert.equal(result.lockup.used, true);
});

test('transformRaster removes a uniform background without punching interior holes, and never touches the source', async () => {
  const w = 120; const h = 120;
  const buf = Buffer.alloc(w * h * 3, 240); // light grey background
  const set = (x, y, v) => { const i = (y * w + x) * 3; buf[i] = v[0]; buf[i + 1] = v[1]; buf[i + 2] = v[2]; };
  for (let y = 30; y < 90; y += 1) for (let x = 30; x < 90; x += 1) set(x, y, [200, 30, 30]);
  for (let y = 55; y < 65; y += 1) for (let x = 55; x < 65; x += 1) set(x, y, [240, 240, 240]); // enclosed hole, same color as background
  const png = await sharp(buf, { raw: { width: w, height: h, channels: 3 } }).png().toBuffer();
  const root = await project({ 'art/logo.png': png });
  const before = await fs.readFile(path.join(root, 'art/logo.png'));
  const result = await transformRaster({ projectRoot: root, sourcePath: 'art/logo.png', operations: [{ op: 'removeBackground' }, { op: 'trim' }, { op: 'pad', ratio: 0.1 }, { op: 'resize', width: 200 }] });
  assert.deepEqual(await fs.readFile(path.join(root, 'art/logo.png')), before);
  assert.equal(result.output.hasAlpha, true);
  assert.equal(result.output.width, 200);
  const { data, info } = await sharp(path.join(root, result.output.path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(data[3], 0, 'corner transparent');
  const center = (Math.floor(info.height / 2) * info.width + Math.floor(info.width / 2)) * 4;
  assert.equal(data[center + 3], 255, 'enclosed hole stays opaque');
  const tinted = await transformRaster({ projectRoot: root, sourcePath: result.output.path, operations: [{ op: 'recolor', color: '#00ff00' }], outputPath: 'art/logo-green.png' });
  const sample = await sharp(path.join(root, tinted.output.path)).ensureAlpha().raw().toBuffer();
  assert.deepEqual([...sample.subarray(center, center + 3)], [0, 255, 0]);
  await assert.rejects(transformRaster({ projectRoot: root, sourcePath: 'art/logo.png', operations: [{ op: 'explode' }] }), /raster_operation_unknown:explode/);
  await assert.rejects(transformRaster({ projectRoot: root, sourcePath: 'art/logo.png', operations: [{ op: 'trim' }], outputPath: 'art/logo.png' }), /raster_output_would_overwrite_source/);
  const noisy = await sharp({ create: { width: 40, height: 40, channels: 3, background: '#808080' } }).composite([{ input: await sharp({ create: { width: 20, height: 20, channels: 3, background: '#ff0000' } }).png().toBuffer(), left: 0, top: 0 }]).png().toBuffer();
  await fs.writeFile(path.join(root, 'art/noisy.png'), noisy);
  await assert.rejects(transformRaster({ projectRoot: root, sourcePath: 'art/noisy.png', operations: [{ op: 'removeBackground' }] }), /raster_background_not_uniform/);
});

test('renderLayout renders one document to many formats with outlined text, fitted artwork and per-format overrides', async () => {
  const root = await project({ 'brand/acme/acme-mark.svg': mark, 'fonts/t.ttf': font() });
  const documentSpec = {
    background: '#f4f1ea',
    layers: [
      { id: 'band', type: 'rect', box: { x: 0, y: 0.8, w: 1, h: 0.2 }, fill: '#0a7' },
      { id: 'logo', type: 'svg', path: 'brand/acme/acme-mark.svg', box: { x: 0.05, y: 0.1, w: 0.3, h: 0.5 } },
      { id: 'title', type: 'text', text: 'AB', box: { x: 0.4, y: 0.2, w: 0.5, h: 0.3 }, fill: '#111111' },
    ],
    variants: { 'instagram-story': { logo: { box: { x: 0.2, y: 0.1, w: 0.6, h: 0.3 } }, title: { box: { x: 0.1, y: 0.5, w: 0.8, h: 0.15 } }, band: { hidden: true } } },
  };
  const result = await renderLayout({ projectRoot: root, name: 'launch', document: documentSpec, formats: ['og-image', 'instagram-story', { id: 'tiny', width: 200, height: 100 }], fontPath: 'fonts/t.ttf' });
  assert.deepEqual(result.outputs.map(o => [o.format, o.width, o.height]), [['og-image', 1200, 630], ['instagram-story', 1080, 1920], ['tiny', 200, 100]]);
  for (const out of result.outputs) {
    const meta = await sharp(path.join(root, out.png.path)).metadata();
    assert.deepEqual([meta.width, meta.height], [out.width, out.height]);
  }
  const og = await fs.readFile(path.join(root, result.outputs[0].svg.path), 'utf8');
  const story = await fs.readFile(path.join(root, result.outputs[1].svg.path), 'utf8');
  assert.doesNotMatch(og, /<text/i);
  assert.match(og, /<path d=/);
  assert.match(og, /fill="#0a7"/);
  assert.doesNotMatch(story, /rx="0" fill="#0a7"/, 'hidden band is not drawn in the story');
  const { data, info } = await sharp(path.join(root, result.outputs[0].png.path)).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 3)], [244, 241, 234]);
  const bandPx = ((Math.floor(info.height * 0.9)) * info.width + 5) * info.channels;
  assert.deepEqual([...data.subarray(bandPx, bandPx + 3)], [0, 170, 119]);
  await assert.rejects(renderLayout({ projectRoot: root, name: 'x', document: { layers: [{ type: 'text', text: 'AB', box: { x: 0, y: 0, w: 1, h: 1 } }] }, formats: ['og-image'] }), /layout_font_required/);
  await assert.rejects(renderLayout({ projectRoot: root, name: 'x', document: { layers: [{ type: 'rect', box: { x: 0.5, y: 0, w: 0.9, h: 1 }, fill: '#000' }] }, formats: ['og-image'] }), /layout_box_invalid/);
  await assert.rejects(renderLayout({ projectRoot: root, name: 'x', document: { layers: [{ type: 'rect', box: { x: 0, y: 0, w: 1, h: 1 }, fill: '#000' }] }, formats: ['billboard'] }), /layout_format_unknown:billboard/);
});
