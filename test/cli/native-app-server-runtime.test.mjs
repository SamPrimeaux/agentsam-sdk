import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { installBundledMachine, resolveBundledNativeRuntime, resolveManagedAppServer } from '../../src/commands/machine-runtime.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-native-runtime-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const app = path.join(root, 'AgentSam.app');
  const bin = path.join(app, 'Contents/MacOS');
  const resource = path.join(app, 'Contents/Resources/runtime/native');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(resource, { recursive: true });
  fs.writeFileSync(path.join(bin, 'agentsam-app-server'), 'signed app-server bytes', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'agentsamd-rust'), 'signed machine bytes', { mode: 0o755 });
  const provenance = { schema: 'agentsam.native.app-server.v1', version: '0.1.0', machine_version: '0.1.1', target: 'aarch64-apple-darwin', source_commit: '1'.repeat(40), source_dirty: false, cargo_lock_sha256: '2'.repeat(64) };
  fs.writeFileSync(path.join(resource, 'app-server.json'), JSON.stringify(provenance));
  const calls = [];
  const run = (command, argv) => { calls.push([command, argv]); return { status: 0 }; };
  const env = { AGENTSAM_HOME: path.join(root, 'managed'), PATH: '' };
  return { app, bin, resource, provenance, calls, options: { platform: 'darwin', arch: 'arm64', find: () => app, run, env } };
}

test('official bundle resolution verifies code requirements before trusting provenance', t => {
  const { options, calls, bin } = fixture(t);
  const result = resolveBundledNativeRuntime(options);
  assert.equal(result.available, true);
  assert.equal(result.path, path.join(bin, 'agentsam-app-server'));
  assert.equal(result.version, '0.1.0');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(([command, argv]) => command === '/usr/bin/codesign' && argv.some(v => v.includes('anchor apple generic') && v.includes('976AFBHK78'))));
  assert.match(calls[1][1].join(' '), /com.inneranimalmedia.agentsam.app-server/);
});

test('desktop integrity and target errors are not treated as missing', t => {
  const { options, resource } = fixture(t);
  assert.equal(resolveManagedAppServer({ ...options, run: () => ({ status: 1 }) }).reason, 'desktop-native-signature-invalid');
  assert.equal(resolveManagedAppServer({ ...options, arch: 'x64' }).reason, 'desktop-native-target-mismatch');
  fs.writeFileSync(path.join(resource, 'app-server.json'), '{}');
  assert.equal(resolveManagedAppServer(options).reason, 'desktop-native-provenance-invalid');
  assert.equal(resolveManagedAppServer({ ...options, find: () => null }).reason, 'desktop-bundle-not-installed');
});

test('explicit installation manages both components without Cargo, preserves prior release and refuses changed bytes', t => {
  const { options, bin } = fixture(t);
  const first = installBundledMachine(options);
  assert.equal(first.source, 'desktop-bundle');
  assert.equal(first.version, '0.1.1');
  assert.match(first.state.runtime_key, /^0\.1\.1-bundle\./);
  assert.equal(fs.readFileSync(first.binary, 'utf8'), 'signed machine bytes');
  const installed = resolveManagedAppServer({ ...options, find: () => null });
  assert.equal(installed.available, true);
  assert.equal(installed.source, 'managed-runtime');
  assert.equal(fs.readFileSync(installed.path, 'utf8'), 'signed app-server bytes');
  assert.equal(installBundledMachine(options).changed, false);
  fs.writeFileSync(path.join(bin, 'agentsam-app-server'), 'new signed app-server bytes', { mode: 0o755 });
  const next = installBundledMachine(options);
  assert.notEqual(next.state.runtime_key, first.state.runtime_key);
  assert.equal(next.state.previous_runtime_key, first.state.runtime_key);
  assert.equal(fs.readFileSync(installed.path, 'utf8'), 'signed app-server bytes');
  const active = resolveManagedAppServer(options);
  fs.writeFileSync(active.path, 'tampered');
  assert.equal(resolveManagedAppServer(options).reason, 'managed-app-server-integrity-failed');
  assert.throws(() => installBundledMachine(options), /integrity-failed/);
});
