import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { compareVersions, checkForUpdate, detectInstall, promptForUpdate, readState, updateCommand } from '../../src/cli/update-check.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'as-upd-'));
const fakeFetch = (version) => async () => ({ ok: true, json: async () => ({ version }) });

test('compareVersions', () => {
  assert.equal(compareVersions('2.6.18', '2.6.17'), 1);
  assert.equal(compareVersions('2.6.17', '2.6.17'), 0);
  assert.equal(compareVersions('2.6.17-next.1', '2.6.17'), -1);
  assert.equal(compareVersions('2.10.0', '2.9.9'), 1);
});

test('detectInstall distinguishes source from npm', () => {
  assert.equal(detectInstall('/x/node_modules/@inneranimalmedia/agentsam-sdk/src/lib/a.js'), 'npm-local');
  assert.equal(detectInstall('/x/agentsam-sdk/src/lib/a.js'), 'source');
  assert.equal(detectInstall('/x/lib/node_modules/@inneranimalmedia/agentsam-sdk/src/lib/a.js', false, { execPath: '/x/bin/node', env: {} }), 'npm-global');
});

test('checkForUpdate offers newer, caches, honors skip and CI', async () => {
  const home = tmp();
  const base = { home, env: {}, current: '2.6.17', fetchImpl: fakeFetch('2.7.0'), install: 'npm-global' };
  const info = await checkForUpdate(base);
  assert.equal(info.latest, '2.7.0');
  assert.equal(readState(home).latest, '2.7.0');
  assert.equal(await checkForUpdate({ ...base, fetchImpl: async () => { throw new Error('offline'); } }).then((r) => r.latest), '2.7.0');
  assert.equal(await checkForUpdate({ ...base, env: { CI: '1' } }), null);
  assert.equal(await promptForUpdate(info, { home, write() {}, select: async () => 'version', isCancel: () => false }), 'skipped-version');
  assert.equal(await checkForUpdate(base), null);
});

test('fetch failure never throws', async () => {
  const r = await checkForUpdate({ home: tmp(), env: {}, current: '1.0.0', fetchImpl: async () => { throw new Error('x'); } });
  assert.equal(r, null);
});

test('promptForUpdate runs installer only for npm-global', async () => {
  const installed = [];
  const deps = { home: tmp(), write() {}, select: async () => 'now', isCancel: () => false, install: async (version) => { installed.push(version); return 0; } };
  assert.equal(await promptForUpdate({ current: '1.0.0', latest: '1.1.0', install: 'npm-global' }, deps), 'updated');
  assert.equal(await promptForUpdate({ current: '1.0.0', latest: '1.1.0', install: 'source' }, deps), 'skipped');
  assert.deepEqual(installed, ['1.1.0']);
});

test('a rejected installer reports failed and gives the exact requested version for recovery', async () => {
  let output = '';
  const result = await promptForUpdate({ current: '1.0.0', latest: '1.1.0', install: 'npm-global' }, {
    home: tmp(), write: text => { output += text; }, select: async () => 'now', isCancel: () => false,
    install: async () => { throw new Error('install interrupted'); },
  });
  assert.equal(result, 'failed');
  assert.match(output, /Update failed/);
  assert.match(output, /npm install -g @inneranimalmedia\/agentsam-sdk@1\.1\.0/);
  assert.doesNotMatch(output, /Updated to/);
});

test('updateCommand only interpolates an exact semver', () => {
  assert.match(updateCommand('1.1.0'), /@1\.1\.0$/);
  assert.match(updateCommand('1.1.0-beta.1'), /@1\.1\.0-beta\.1$/);
  const poisoned = updateCommand('1.1.0; echo pwned');
  assert.match(poisoned, /@latest$/);
  assert.doesNotMatch(poisoned, /;/);
  assert.match(updateCommand(), /@latest$/);
});
