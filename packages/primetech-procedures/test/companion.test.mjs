import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import opentype from 'opentype.js';
import sharp from 'sharp';
import { frameName, planCompanion, renderCompanionSheet, sliceCompanionFrames, validateCompanion } from '../src/creative/companion.js';

async function project(files = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'pt-companion-'));
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
    await fs.writeFile(path.join(root, name), content);
  }
  return root;
}

function font() {
  const chars = [...Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)), '—', '×', '…', '·'];
  const glyphs = [new opentype.Glyph({ name: '.notdef', unicode: 0, advanceWidth: 600, path: new opentype.Path() })];
  chars.forEach((char, i) => {
    const p = new opentype.Path();
    if (char !== ' ') { p.moveTo(100, 0); p.lineTo(100, 700); p.lineTo(500, 700); p.lineTo(500, 0); p.close(); }
    glyphs.push(new opentype.Glyph({ name: `g${i}`, unicode: char.codePointAt(0), advanceWidth: char === ' ' ? 300 : 600, path: p }));
  });
  return Buffer.from(new opentype.Font({ familyName: 'T', styleName: 'R', unitsPerEm: 1000, ascender: 800, descender: -200, glyphs }).toArrayBuffer());
}

// A strip of equal cells on a flat light background with a figure that shifts slightly per frame.
async function strip({ cells = 4, offsets = [30, 32, 34, 32], bg = '#f0f0f0', transparent = false } = {}) {
  const cell = 100;
  const layers = [];
  for (let i = 0; i < cells; i += 1) {
    layers.push({ input: await sharp({ create: { width: 40, height: 50, channels: 4, background: '#b03020' } }).png().toBuffer(), left: i * cell + offsets[i % offsets.length], top: 40 });
  }
  return sharp({ create: { width: cells * cell, height: cell, channels: 4, background: transparent ? { r: 0, g: 0, b: 0, alpha: 0 } : bg } }).composite(layers).png().toBuffer();
}

const spec = {
  id: 'bruno', name: 'Bruno', species: 'Bear', role: 'Forge Guardian', personality: 'Dependable and steady.',
  tagline: 'A dependable forge guardian and systems builder.',
  traits: ['Dependable', 'Resilient'], useCases: ['Build', 'Systems'], contexts: ['Infrastructure'],
  frame: { size: 128, perState: 4 },
  states: [{ id: 'idle', label: 'Idle', description: 'Neutral and alert.' }, { id: 'working', label: 'Working', description: 'Actively building.' }],
};

test('planCompanion writes the canonical spec with frame names and consistent generation prompts', async () => {
  const root = await project();
  const plan = await planCompanion({ projectRoot: root, spec });
  assert.equal(plan.totalFrames, 8);
  assert.deepEqual(plan.prompts[0].frames, ['bruno_idle_01.png', 'bruno_idle_02.png', 'bruno_idle_03.png', 'bruno_idle_04.png']);
  assert.match(plan.prompts[1].prompt, /Working/);
  assert.match(plan.prompts[1].prompt, /attached reference/);
  const defaults = await planCompanion({ projectRoot: root, spec: { ...spec, id: 'full', states: undefined } });
  assert.equal(defaults.stateCount, 10);
  assert.equal(defaults.totalFrames, 40);
  await assert.rejects(planCompanion({ projectRoot: root, spec: { ...spec, id: 'Bad Id' } }), /companion_id_invalid/);
  await assert.rejects(planCompanion({ projectRoot: root, spec: { ...spec, species: '' } }), /companion_species_invalid/);
});

test('slice, validate and sheet: a generated strip becomes named, aligned, transparent frames and a production sheet', async () => {
  const root = await project({ 'gen/idle.png': await strip(), 'gen/working.png': await strip({ transparent: true, offsets: [20, 24, 28, 24] }), 'fonts/t.ttf': font() });
  await planCompanion({ projectRoot: root, spec });
  const sliced = await sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'idle', sourcePath: 'gen/idle.png' });
  assert.equal(sliced.frames.length, 4);
  assert.equal(sliced.frames[0].path, 'brand/companions/bruno/frames/bruno_idle_01.png');
  const first = await sharp(path.join(root, sliced.frames[0].path)).metadata();
  assert.deepEqual([first.width, first.height, first.hasAlpha], [128, 128, true]);
  const { data } = await sharp(path.join(root, sliced.frames[0].path)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(data[3], 0, 'background removed');
  const early = await validateCompanion({ projectRoot: root, id: 'bruno' });
  assert.equal(early.status, 'fail');
  assert.equal(early.missing, 4);
  await sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'working', sourcePath: 'gen/working.png' });
  const ok = await validateCompanion({ projectRoot: root, id: 'bruno' });
  assert.equal(ok.status, 'pass', JSON.stringify(ok.findings));
  assert.equal(ok.expected.total, 8);
  const sheet = await renderCompanionSheet({ projectRoot: root, id: 'bruno', fontPath: 'fonts/t.ttf', brandLine: 'COMPANION STUDIO' });
  const meta = await sharp(path.join(root, sheet.png.path)).metadata();
  assert.deepEqual([meta.width, meta.height], [sheet.width, sheet.height]);
  assert.equal(sheet.width, 1122);
  assert.ok(sheet.height > 500);
});

test('validateCompanion flags wrong sizes and drifting stationary frames; slicing guards its inputs', async () => {
  const root = await project({ 'gen/idle.png': await strip(), 'gen/jumpy.png': await strip({ offsets: [0, 55, 0, 55] }) });
  await planCompanion({ projectRoot: root, spec });
  await sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'idle', sourcePath: 'gen/idle.png' });
  await sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'working', sourcePath: 'gen/jumpy.png' });
  const drift = await validateCompanion({ projectRoot: root, id: 'bruno', driftTolerance: 0.05 });
  assert.ok(!drift.findings.some(f => f.state === 'working' && f.code === 'frame_position_drift'), 'moving states are not flagged');
  await sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'idle', sourcePath: 'gen/jumpy.png' });
  const flagged = await validateCompanion({ projectRoot: root, id: 'bruno', driftTolerance: 0.05 });
  assert.ok(flagged.findings.some(f => f.state === 'idle' && f.code === 'frame_position_drift'), JSON.stringify(flagged.states));
  await sharp({ create: { width: 64, height: 64, channels: 4, background: '#ff0000' } }).png().toFile(path.join(root, 'brand/companions/bruno/frames', frameName('bruno', 'idle', 2)));
  const bad = await validateCompanion({ projectRoot: root, id: 'bruno' });
  assert.ok(bad.findings.some(f => f.code === 'frame_size_invalid' && f.frame === 2));
  assert.equal(bad.status, 'fail');
  await assert.rejects(sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'flying', sourcePath: 'gen/idle.png' }), /companion_state_unknown:flying/);
  await assert.rejects(sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'idle', sourcePath: 'gen/idle.png', cols: 2, rows: 1 }), /companion_grid_too_small/);
  const blank = await sharp({ create: { width: 400, height: 100, channels: 4, background: '#f0f0f0' } }).png().toBuffer();
  await fs.writeFile(path.join(root, 'gen/blank.png'), blank);
  await assert.rejects(sliceCompanionFrames({ projectRoot: root, id: 'bruno', state: 'idle', sourcePath: 'gen/blank.png' }), /companion_cell_empty/);
  await assert.rejects(renderCompanionSheet({ projectRoot: root, id: 'bruno' }), /sheet_font_required/);
});
