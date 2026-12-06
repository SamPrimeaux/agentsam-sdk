import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { buildIconSet } from '../src/creative/iconset.js';
import { renderSheet } from '../src/creative/sheet.js';

async function project(files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-iconset-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

const facets = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path d="M10 10H50V50H10Z" fill="#ff0000"/><path d="M55 10H90V50H55Z" fill="#00ff00"/><path d="M10 55H90V90H10Z" fill="#0000ff"/></svg>';
const themeable = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" fill="currentColor"><path d="M20 20H80V80H20Z"/></svg>';

function font() {
  const glyph = (name, unicode) => {
    const p = new opentype.Path();
    p.moveTo(100, 0); p.lineTo(100, 700); p.lineTo(500, 700); p.lineTo(500, 0); p.close();
    return new opentype.Glyph({ name, unicode, advanceWidth: 600, path: p });
  };
  const chars = [...' ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789·-,./:;'];
  const glyphs = [new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 600, path: new opentype.Path() }), ...chars.map((char, i) => char === ' ' ? new opentype.Glyph({ name: 'space', unicode: 32, advanceWidth: 300, path: new opentype.Path() }) : glyph(`g${i}`, char.codePointAt(0)))];
  return Buffer.from(new opentype.Font({ familyName: 'T', styleName: 'R', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs }).toArrayBuffer());
}

const pixel = async (file, x, y) => {
  const { data, info } = await sharp(file).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const i = (y * info.width + x) * 4;
  return [...data.subarray(i, i + 4)];
};

test('buildIconSet recolors each facet per colorway, builds every shape and size, and draws a board', async () => {
  const root = await project({ 'brand/acme/acme-mark.svg': facets, 'fonts/t.ttf': font() });
  const result = await buildIconSet({
    projectRoot: root, brand: 'acme', sizes: [256, 64], fontPath: 'fonts/t.ttf',
    colorways: [
      { id: 'spectrum', label: 'Spectrum', background: '#101014', facets: ['#ff3355', '#ffaa00', '#22ccaa'] },
      { id: 'mono', label: 'Mono', background: '#000000', foreground: '#ffffff' },
    ],
  });
  assert.deepEqual(result.source.facets, ['#ff0000', '#00ff00', '#0000ff']);
  assert.equal(result.outputs.filter(o => o.contentType === 'image/png').length, 2 * 3 * 2);
  const bare = path.join(root, result.outputDir, 'spectrum/png/bare-256.png');
  assert.deepEqual((await pixel(bare, 60, 60)).slice(0, 3), [255, 51, 85]);
  assert.deepEqual((await pixel(bare, 190, 60)).slice(0, 3), [255, 170, 0]);
  assert.deepEqual((await pixel(bare, 128, 200)).slice(0, 3), [34, 204, 170]);
  assert.equal((await pixel(bare, 0, 0))[3], 0, 'bare icon has no background');
  const mono = path.join(root, result.outputDir, 'mono/png/bare-256.png');
  assert.deepEqual((await pixel(mono, 60, 60)).slice(0, 3), [255, 255, 255]);
  assert.deepEqual((await pixel(mono, 190, 60)).slice(0, 3), [255, 255, 255]);
  const circle = path.join(root, result.outputDir, 'spectrum/png/circle-256.png');
  assert.equal((await pixel(circle, 0, 0))[3], 0);
  assert.deepEqual((await pixel(circle, 128, 14)).slice(0, 3), [16, 16, 20]);
  const board = await sharp(path.join(root, result.board.path)).metadata();
  assert.ok(board.width > 600 && board.height > 300);
  assert.equal(JSON.parse(await fs.readFile(path.join(root, result.manifestPath), 'utf8')).source.originalPreserved, true);
});

test('buildIconSet makes single-color themeable marks recolorable and validates inputs', async () => {
  const root = await project({ 'brand/acme/acme-mark.svg': themeable });
  const result = await buildIconSet({ projectRoot: root, brand: 'acme', sizes: [64], shapes: ['bare', 'square'], colorways: [{ id: 'ember', background: '#222222', foreground: '#ff6600' }] });
  assert.equal(result.source.facets, 'single-color');
  assert.deepEqual((await pixel(path.join(root, result.outputDir, 'ember/png/bare-64.png'), 32, 32)).slice(0, 3), [255, 102, 0]);
  assert.equal((await pixel(path.join(root, result.outputDir, 'ember/png/square-64.png'), 0, 0))[3], 255);
  await assert.rejects(buildIconSet({ projectRoot: root, brand: 'acme', colorways: [{ id: 'bad', background: '#222222' }] }), /iconset_colorway_color_required:bad/);
  await assert.rejects(buildIconSet({ projectRoot: root, brand: 'acme', colorways: [{ id: 'x', foreground: '#fff' }, { id: 'x', foreground: '#000' }] }), /iconset_colorway_ids_duplicate/);
  await assert.rejects(buildIconSet({ projectRoot: root, brand: 'acme', colorways: [{ id: 'x', foreground: '#fff', background: '#000' }], shapes: ['hexagon'] }), /iconset_shapes_invalid/);
  const multi = await project({ 'brand/acme/acme-mark.svg': facets });
  await assert.rejects(buildIconSet({ projectRoot: multi, brand: 'acme', colorways: [{ id: 'short', background: '#000000', facets: ['#ffffff'] }] }), /iconset_facet_count_mismatch:short:expected_3/);
});

test('renderSheet lays out rows and columns from data and validates its inputs', async () => {
  const png = await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ff0000' } }).png().toBuffer();
  const root = await project({ 'fonts/t.ttf': font(), 'img/a.png': png });
  const result = await renderSheet({ projectRoot: root, name: 'demo', title: 'DEMO', subtitle: 'ABC', fontPath: 'fonts/t.ttf', columns: [{ label: 'ONE' }, { label: 'TWO' }], rows: [{ label: 'A', caption: 'a', cells: [{ path: 'img/a.png', backdrop: 'checker' }, { path: 'img/a.png', backdrop: '#101010' }] }], cell: 100 });
  const meta = await sharp(path.join(root, result.png.path)).metadata();
  assert.equal(meta.width, result.width);
  await assert.rejects(renderSheet({ projectRoot: root, name: 'demo', title: 'x', rows: [{ cells: [{ path: 'img/a.png' }] }] }), /sheet_font_required/);
  await assert.rejects(renderSheet({ projectRoot: root, name: 'demo', title: 'x', fontPath: 'fonts/t.ttf', rows: [] }), /sheet_rows_invalid/);
  await assert.rejects(renderSheet({ projectRoot: root, name: 'demo', title: '@@', fontPath: 'fonts/t.ttf', rows: [{ cells: [{ path: 'img/a.png' }] }] }), /font_missing_glyphs/);
});
