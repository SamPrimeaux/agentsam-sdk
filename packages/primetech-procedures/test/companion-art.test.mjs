import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const { companions } = JSON.parse(fs.readFileSync(path.join(root, 'companion.json'), 'utf8'));

function readPng(rel) {
  const buffer = fs.readFileSync(path.join(root, rel));
  assert.ok(buffer.subarray(0, 8).equals(SIGNATURE), `${rel} is not a PNG`);
  const png = { width: 0, height: 0, colorType: -1, frames: 0, plays: null, delaysMs: [] };
  for (let offset = 8; offset + 12 <= buffer.length;) {
    const length = buffer.readUInt32BE(offset);
    const type = buffer.toString('ascii', offset + 4, offset + 8);
    const data = buffer.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') Object.assign(png, { width: data.readUInt32BE(0), height: data.readUInt32BE(4), colorType: data[9] });
    if (type === 'acTL') Object.assign(png, { frames: data.readUInt32BE(0), plays: data.readUInt32BE(4) });
    if (type === 'fcTL') png.delaysMs.push(Math.round((data.readUInt16BE(20) / (data.readUInt16BE(22) || 100)) * 1000));
    offset += 12 + length;
  }
  return png;
}

test('every companion has real roles and no placeholder wording (the roster may grow freely)', () => {
  assert.ok(companions.length >= 1, 'the roster is not empty');
  assert.equal(new Set(companions.map(c => c.id)).size, companions.length, 'companion ids must be unique');
  for (const companion of companions) {
    assert.ok(companion.title && companion.animal, `${companion.name} needs a title and animal`);
    assert.ok(Array.isArray(companion.roles) && companion.roles.length >= 2, `${companion.name} wears several hats`);
  }
  const text = JSON.stringify(companions).toLowerCase();
  for (const stale of [/owl/, /unverified/, /proposed/, /not included/, /placeholder/]) {
    assert.equal(stale.test(text), false, `companion.json still contains placeholder wording: ${stale}`);
  }
});

test('every companion ships a real transparent avatar', () => {
  for (const companion of companions) {
    const png = readPng(companion.avatar);
    assert.deepEqual([png.width, png.height], companion.frame_size, `${companion.name} avatar size`);
    assert.equal(png.colorType, 6, `${companion.name} avatar must be RGBA`);
  }
});

test('every scene is a real APNG whose size, frames, timings and play count match companion.json', () => {
  for (const companion of companions) {
    assert.ok(Object.keys(companion.scenes).length >= 1, `${companion.name} ships at least one scene`);
    for (const [state, scene] of Object.entries(companion.scenes)) {
      const label = `${companion.name} ${state}`;
      const png = readPng(scene.src);
      assert.deepEqual([png.width, png.height], companion.frame_size, `${label} frame size`);
      assert.equal(png.frames, scene.frames, `${label} frame count`);
      assert.equal(png.delaysMs.length, scene.frames, `${label} frame control chunks`);
      assert.equal(scene.durationMs.length, scene.frames, `${label} duration list`);
      assert.equal(png.plays, scene.plays, `${label} play count (0 loops forever)`);
      png.delaysMs.forEach((ms, index) => assert.ok(Math.abs(ms - scene.durationMs[index]) <= 1, `${label} frame ${index} delay ${ms}ms vs ${scene.durationMs[index]}ms`));
    }
  }
});

test('every state in a companion\'s canonical manifest ships, so new scenes are never silently left out', t => {
  const art = path.resolve(root, '..', '..', 'assets', 'brand', 'inneranimal-companions', 'v1');
  if (!fs.existsSync(art)) return t.skip('canonical art folder is absent (published package)');
  for (const companion of companions) {
    const versions = fs.readdirSync(path.join(art, companion.id, 'workstation')).filter(v => /^v\d+$/.test(v))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const manifest = JSON.parse(fs.readFileSync(path.join(art, companion.id, 'workstation', versions.at(-1), 'manifest.json'), 'utf8'));
    assert.deepEqual(Object.keys(companion.scenes), Object.keys(manifest.states), `${companion.name} scenes must mirror ${companion.id}/workstation/${versions.at(-1)}`);
    const sources = Object.values(companion.scenes).map(scene => scene.src);
    assert.equal(new Set(sources).size, sources.length, `${companion.name} scenes must not share a file`);
  }
});
