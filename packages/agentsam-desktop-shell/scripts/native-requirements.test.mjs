import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { validateNative, missingRequiredSidecars, targetOs } from './native-requirements.mjs';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(SHELL, 'manifests/local-studio.json'), 'utf8'));
const ALL = ['agentsamd', 'agentsamd-rust', 'agentsam-app-server', 'node', 'agentsam-swift-island', 'agentsam-rc-helper'];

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
  const portable = ['agentsamd', 'agentsamd-rust', 'agentsam-app-server', 'node'];
  assert.deepEqual(missingRequiredSidecars(manifest.native, portable, 'linux'), []);
  assert.deepEqual(missingRequiredSidecars(manifest.native, portable, 'windows'), []);
  assert.deepEqual(missingRequiredSidecars(manifest.native, ['node'], 'linux'), ['agentsamd', 'agentsamd-rust', 'agentsam-app-server']);
});

test('a manifest without a native block keeps today\'s behaviour', () => {
  assert.deepEqual(validateNative(undefined), []);
  assert.deepEqual(missingRequiredSidecars(undefined, [], 'macos'), []);
});

test('several background services of different mechanisms are allowed', () => {
  const services = manifest.native.background_services;
  assert.deepEqual(services.map((service) => service.mechanism).sort(), ['launchd_user_agent', 'smappservice']);
  assert.equal(new Set(services.map((service) => service.label)).size, services.length);
});

test('a background service whose program can be silently dropped is rejected', () => {
  const broken = structuredClone(manifest.native);
  broken.sidecars.find((s) => s.id === 'agentsam-rc-helper').required_on = [];
  assert.match(validateNative(broken).join(';'), /must be required_on every platform/);
});

test('service ids, labels, mechanisms, plists, sidecars and platforms are validated', () => {
  const [daemon, rc] = manifest.native.background_services;
  const bad = (services) => validateNative({ ...structuredClone(manifest.native), background_services: services }).join(';');
  assert.match(bad([daemon, { ...rc, id: daemon.id }]), /duplicate id/);
  assert.match(bad([daemon, { ...rc, label: daemon.label }]), /label is already used/);
  assert.match(bad([{ ...rc, mechanism: 'cron' }]), /mechanism must be one of/);
  assert.match(bad([{ ...rc, plist: 'other.plist' }]), /plist must be/);
  assert.match(bad([{ ...daemon, plist: 'x.plist' }]), /only for smappservice/);
  assert.match(bad([{ ...rc, sidecar: 'not-declared' }]), /declared sidecar/);
  assert.match(bad([{ ...rc, platforms: [] }]), /platforms/);
  assert.match(bad([{ ...rc, platforms: ['beos'] }]), /platforms/);
  assert.match(bad('nope'), /must be an array/);
  assert.deepEqual(bad([]), '');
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
