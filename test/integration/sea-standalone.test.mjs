import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { packTree, packageClosure } from '../../scripts/build-sea.mjs';
import { detectInstall } from '../../src/cli/update-check.js';
import { runUpdate } from '../../src/commands/update.js';

const { unpack } = createRequire(import.meta.url)('../../scripts/sea/launcher.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-sea-test-'));

test('payload round-trips files and modes, skipping npm .bin shims', () => {
  const source = tmp();
  const dest = tmp();
  fs.mkdirSync(path.join(source, 'node_modules/.bin'), { recursive: true });
  fs.mkdirSync(path.join(source, 'node_modules/a'), { recursive: true });
  fs.writeFileSync(path.join(source, 'node_modules/a/run'), 'x', { mode: 0o755 });
  fs.writeFileSync(path.join(source, 'node_modules/.bin/a'), 'shim');
  unpack(packTree(source), dest);
  assert.equal(fs.readFileSync(path.join(dest, 'node_modules/a/run'), 'utf8'), 'x');
  assert.equal(fs.existsSync(path.join(dest, 'node_modules/.bin')), false);
  if (process.platform !== 'win32') assert.ok(fs.statSync(path.join(dest, 'node_modules/a/run')).mode & 0o100);
});

test('package closure includes repository dependencies transitively', () => {
  const root = path.resolve(import.meta.dirname, '../..');
  const names = packageClosure(root).map((dir) => path.basename(dir));
  assert.ok(names.includes('agentsam-contracts'));
  assert.ok(names.includes('agentsam-errors'));
});

test('a standalone executable never updates through npm', async () => {
  assert.equal(detectInstall('/x/node_modules/y.js', true), 'binary');
  let out = '';
  const real = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: '999.0.0' }) });
  try {
    assert.equal(await runUpdate(['--apply'], { install: 'binary', write: (s) => { out += s; }, env: { PATH: '' } }), 1);
  } finally {
    globalThis.fetch = real;
  }
  assert.match(out, /standalone executable/);
  assert.doesNotMatch(out, /Applying via npm/);
});
