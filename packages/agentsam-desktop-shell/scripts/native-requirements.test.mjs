import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateNative, missingRequiredSidecars, targetOs } from './native-requirements.mjs';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(SHELL, 'manifests/local-studio.json'), 'utf8'));
const ALL = ['agentsamd', 'agentsamd-rust', 'node', 'agentsam-swift-island', 'agentsam-rc-helper'];

test('the shipped manifest declares a valid native block', () => {
  assert.deepEqual(validateNative(manifest.native), []);
});

test('a macOS build missing the RC helper fails; with it, it passes', () => {
  const without = ALL.filter((id) => id !== 'agentsam-rc-helper');
  assert.deepEqual(missingRequiredSidecars(manifest.native, without, 'macos'), ['agentsam-rc-helper']);
  assert.deepEqual(missingRequiredSidecars(manifest.native, ALL, 'macos'), []);
});

test('the Swift island stays optional by design (tray fallback), everywhere', () => {
  const withoutIsland = ALL.filter((id) => id !== 'agentsam-swift-island');
  for (const os of ['macos', 'windows', 'linux']) {
    assert.deepEqual(missingRequiredSidecars(manifest.native, withoutIsland, os), []);
  }
});

test('Linux and Windows builds do not need the macOS helper', () => {
  const portable = ['agentsamd', 'agentsamd-rust', 'node'];
  assert.deepEqual(missingRequiredSidecars(manifest.native, portable, 'linux'), []);
  assert.deepEqual(missingRequiredSidecars(manifest.native, portable, 'windows'), []);
  assert.deepEqual(missingRequiredSidecars(manifest.native, ['node'], 'linux'), ['agentsamd', 'agentsamd-rust']);
});

test('a manifest without a native block keeps today\'s behaviour', () => {
  assert.deepEqual(validateNative(undefined), []);
  assert.deepEqual(missingRequiredSidecars(undefined, [], 'macos'), []);
});

test('a background service whose helper can be silently dropped is rejected', () => {
  const broken = structuredClone(manifest.native);
  broken.sidecars.find((s) => s.id === 'agentsam-rc-helper').required_on = [];
  assert.match(validateNative(broken).join(';'), /must be required_on every platform/);
});

test('service, plist, helper and platform declarations are validated', () => {
  const bad = (change) => validateNative({ ...structuredClone(manifest.native), background_service: { ...manifest.native.background_service, ...change } }).join(';');
  assert.match(bad({ plist: 'other.plist' }), /plist must be/);
  assert.match(bad({ helper: 'not-declared' }), /declared sidecar/);
  assert.match(bad({ platforms: [] }), /platforms/);
  assert.match(bad({ platforms: ['beos'] }), /platforms/);
  assert.match(validateNative({ sidecars: [{ id: 'a' }, { id: 'a' }] }).join(';'), /duplicate id a/);
  assert.match(validateNative({ sidecars: [{ id: 'x', required_on: ['amiga'] }] }).join(';'), /required_on/);
  assert.match(validateNative('nope').join(';'), /must be an object/);
});

test('target OS comes from the triple, falling back to the host', () => {
  assert.equal(targetOs('aarch64-apple-darwin', 'linux'), 'macos');
  assert.equal(targetOs('x86_64-pc-windows-msvc', 'darwin'), 'windows');
  assert.equal(targetOs('x86_64-unknown-linux-gnu', 'darwin'), 'linux');
  assert.equal(targetOs(null, 'darwin'), 'macos');
  assert.equal(targetOs(undefined, 'win32'), 'windows');
  assert.equal(targetOs(null, 'freebsd'), null);
});
