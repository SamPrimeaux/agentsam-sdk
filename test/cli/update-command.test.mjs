import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PACKAGE_NAME, applyGlobalUpdate } from '../../src/cli/update-check.js';
import { runUpdate } from '../../src/commands/update.js';

const latest = version => async () => ({ ok: true, json: async () => ({ version }) });
async function invoke(args, overrides = {}) {
  let calls = 0;
  let output = '';
  const exit = await runUpdate([...args, '--json'], {
    fetchImpl: latest('999.0.0'),
    install: 'npm-global',
    write: s => { output += s; },
    applyGlobalUpdate: async version => {
      calls++;
      return { ok: true, status: 'applied', installedVersion: version };
    },
    ...overrides,
  });
  return { exit, calls, result: JSON.parse(output) };
}

test('preview is non-mutating; JSON apply takes the same verified install path', async () => {
  const preview = await invoke([]);
  assert.equal(preview.exit, 0);
  assert.equal(preview.calls, 0);
  assert.equal(preview.result.status, 'available');
  const applied = await invoke(['--apply']);
  assert.equal(applied.exit, 0);
  assert.equal(applied.calls, 1);
  assert.equal(applied.result.applied, true);
  assert.equal(applied.result.installed_version, '999.0.0');
  assert.equal((await invoke(['--yes'])).calls, 1);
});

test('never downgrade; invalid registry data is a truthful failure', async () => {
  const older = await invoke(['--apply'], { fetchImpl: latest('0.0.1') });
  assert.equal(older.calls, 0);
  assert.equal(older.result.status, 'ahead_of_registry');
  const invalid = await invoke(['--apply'], { fetchImpl: latest('latest') });
  assert.equal(invalid.exit, 1);
  assert.equal(invalid.calls, 0);
  assert.equal(invalid.result.error, undefined);
  assert.equal(invalid.result.status, 'registry_unavailable');
});

test('apply is blocked outside global npm; conflicting options never query registry', async () => {
  for (const install of ['source', 'npm-local', 'binary']) {
    const output = await invoke(['--apply'], { install });
    assert.equal(output.exit, 1);
    assert.equal(output.calls, 0);
    assert.equal(output.result.status, 'apply_unsupported');
  }
  for (const args of [['--dry-run', '--apply'], ['--apply', '--typo']]) {
    const invalid = await invoke(args, { fetchImpl: async () => assert.fail('must not query registry') });
    assert.equal(invalid.exit, 2);
    assert.equal(invalid.calls, 0);
  }
});

test('an installer failure remains non-zero in machine output', async () => {
  const output = await invoke(['--apply'], { applyGlobalUpdate: async () => ({ ok: false, status: 'install_not_verified' }) });
  assert.equal(output.exit, 1);
  assert.equal(output.result.applied, false);
  assert.equal(output.result.status, 'install_not_verified');
});

test('global update verifies its owning root and actual installed version without invoking real npm', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-update-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const npmRoot = path.join(dir, 'lib/node_modules');
  const global = path.join(npmRoot, PACKAGE_NAME);
  const local = path.join(dir, 'source');
  fs.mkdirSync(global, { recursive: true });
  fs.mkdirSync(local);
  const writeMetadata = version => fs.writeFileSync(path.join(global, 'package.json'), JSON.stringify({ name: PACKAGE_NAME, version }));
  writeMetadata('1.0.0');
  const commands = [];
  const exec = async (_command, args) => {
    commands.push(args);
    if (args[0] === 'root') return { stdout: npmRoot + '\n' };
    assert.deepEqual(args, ['install', '-g', PACKAGE_NAME + '@1.1.0']);
    writeMetadata('1.1.0');
    return {};
  };
  assert.equal((await applyGlobalUpdate('1.1.0', { packageRoot: local, exec, current: '1.0.0' })).status, 'global_install_not_current');
  assert.deepEqual(commands, [['root', '-g']]);
  assert.equal((await applyGlobalUpdate('1.1.0', { packageRoot: global, exec, current: '1.0.0' })).installedVersion, '1.1.0');
  writeMetadata('1.0.0');
  const failed = await applyGlobalUpdate('1.1.0', {
    packageRoot: global, current: '1.0.0', exec: async (_command, args) => args[0] === 'root' ? { stdout: npmRoot } : {},
  });
  assert.equal(failed.status, 'install_not_verified');
});
