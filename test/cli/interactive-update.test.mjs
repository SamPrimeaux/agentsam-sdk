import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runInteractive } from '../../src/commands/interactive.js';
import { writeCliPreferences } from '../../src/lib/cli-preferences.js';
import { promptForUpdate } from '../../src/cli/update-check.js';

const update = { current: '1.0.0', latest: '1.1.0', install: 'npm-global' };

function fixture(t, choice, install) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-update-boot-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"fixture"}');
  writeCliPreferences(root, { trustedDirectory: true });
  const calls = [];
  return { calls, options: {
    cwd: root, updateTTY: true,
    checkUpdate: async () => { calls.push('check'); return update; },
    promptUpdate: info => promptForUpdate(info, {
      home: root, write() {}, select: async () => choice, isCancel: () => false,
      install: async version => { calls.push('install:' + version); return install(); },
    }),
    collectRuntime: async () => { calls.push('observe'); return {}; },
    renderBoot: async () => { calls.push('render'); },
    shell: async () => { calls.push('shell'); },
  } };
}

test('after a successful update the old process never observes or opens a shell', async t => {
  const { calls, options } = fixture(t, 'now', () => 0);
  assert.equal(await runInteractive(options), 0);
  assert.deepEqual(calls, ['check', 'install:1.1.0']);
});

test('after a failed install startup exits unsuccessful without running the potentially mixed tree', async t => {
  const { calls, options } = fixture(t, 'now', () => 1);
  assert.equal(await runInteractive(options), 1);
  assert.deepEqual(calls, ['check', 'install:1.1.0']);
});

test('skipping an update still opens the current shell', async t => {
  const { calls, options } = fixture(t, 'skip', () => assert.fail('installer must not run'));
  await runInteractive(options);
  assert.deepEqual(calls, ['check', 'observe', 'render', 'shell']);
});

test('non-interactive startup does not check for an update', async t => {
  const { calls, options } = fixture(t, 'now', () => assert.fail('installer must not run'));
  await runInteractive({ ...options, updateTTY: false });
  assert.deepEqual(calls, ['observe', 'render', 'shell']);
});

test('unexpected update prompt errors do not silently open the shell', async t => {
  const { calls, options } = fixture(t, 'now', () => assert.fail('installer must not run'));
  await assert.rejects(runInteractive({ ...options, promptUpdate: async () => { throw new Error('prompt failed'); } }), /prompt failed/);
  assert.deepEqual(calls, ['check']);
});
