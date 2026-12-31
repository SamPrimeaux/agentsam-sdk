import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SDK_NATIVE_DIR, fileDigest, resolveSdkNativeRuntime, assertSdkNativePackFiles } from '../../src/commands/native-runtime-distribution.js';
import { installManagedMachine, updateManagedMachine, resolveManagedAppServer } from '../../src/commands/machine-runtime.js';

function fixture(t) {
  const sdkRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-sdk-runtime-'));
  t.after(() => fs.rmSync(sdkRoot, { recursive: true, force: true }));
  const directory = path.join(sdkRoot, SDK_NATIVE_DIR);
  fs.mkdirSync(directory, { recursive: true });
  const lock = path.join(sdkRoot, 'native/agentsam-machine/Cargo.lock');
  fs.writeFileSync(lock, 'pinned native dependencies');
  const pkg = { name: '@inneranimalmedia/agentsam-sdk', version: '2.6.25' };
  fs.writeFileSync(path.join(sdkRoot, 'package.json'), JSON.stringify(pkg));
  const manifest = { schema: 'agentsam.native.sdk-runtime.v1', sdk_version: pkg.version,
    provenance: { schema: 'agentsam.native.app-server.v1', version: '0.1.0', machine_version: '0.1.1', source_commit: '1'.repeat(40),
      source_dirty: false, target: 'aarch64-apple-darwin', cargo_lock_sha256: fileDigest(lock) }, files: {} };
  for (const name of ['agentsam-machine', 'agentsam-app-server']) {
    const file = path.join(directory, name);
    fs.writeFileSync(file, name, { mode: 0o755 });
    manifest.files[name] = { sha256: fileDigest(file), byte_size: fs.statSync(file).size };
  }
  const writeManifest = () => fs.writeFileSync(path.join(directory, 'manifest.json'), JSON.stringify(manifest));
  writeManifest();
  const options = { sdkRoot, platform: 'darwin', arch: 'arm64', find: () => null, env: { AGENTSAM_HOME: path.join(sdkRoot, 'managed'), PATH: '' } };
  return { directory, manifest, writeManifest, options, lock };
}

test('standalone SDK package resolves exact native artifacts without Cargo or installed desktop', t => {
  const { options, manifest } = fixture(t);
  const candidate = resolveSdkNativeRuntime({ ...options, sourceCommit: manifest.provenance.source_commit });
  assert.equal(candidate.available, true);
  assert.equal(candidate.source, 'npm-sdk');
  assert.equal(resolveManagedAppServer(options).path, candidate.path);
  assert.equal(resolveSdkNativeRuntime({ ...options, platform: 'linux' }).reason, 'sdk-native-unsupported-platform');
  assert.equal(resolveSdkNativeRuntime({ ...options, sourceCommit: '2'.repeat(40) }).reason, 'sdk-native-manifest-invalid');
});

test('explicit npm-native install and update retain previous release, verify byte integrity and active version', t => {
  const { options, directory, manifest, writeManifest } = fixture(t);
  const initial = installManagedMachine(options);
  assert.equal(initial.source, 'npm-sdk');
  assert.equal(initial.state.sdk_version, manifest.sdk_version);
  assert.equal(resolveManagedAppServer(options).source, 'managed-runtime');
  assert.equal(updateManagedMachine(options).changed, false);
  fs.writeFileSync(path.join(directory, 'agentsam-app-server'), 'different native candidate');
  assert.equal(resolveManagedAppServer(options).reason, 'managed-app-server-sdk-candidate-mismatch');
  assert.throws(() => installManagedMachine(options), /sdk-native-integrity-failed/);
  const file = path.join(directory, 'agentsam-app-server');
  manifest.files['agentsam-app-server'] = { sha256: fileDigest(file), byte_size: fs.statSync(file).size };
  writeManifest();
  const updated = updateManagedMachine(options);
  assert.equal(updated.state.previous_runtime_key, initial.state.runtime_key);
  assert.notEqual(initial.state.runtime_key, updated.state.runtime_key);
  assert.equal(fs.readFileSync(initial.binary, 'utf8'), 'agentsam-machine');
  const active = resolveManagedAppServer(options);
  fs.writeFileSync(active.path, 'modified managed copy');
  assert.equal(resolveManagedAppServer(options).reason, 'managed-app-server-integrity-failed');
});

test('tampered lock, symlink or mismatched package version fail closed, never fall back to Cargo', t => {
  const { options, directory, lock, manifest, writeManifest } = fixture(t);
  fs.writeFileSync(lock, 'changed lock');
  assert.equal(resolveManagedAppServer(options).reason, 'sdk-native-integrity-failed');
  fs.writeFileSync(lock, 'pinned native dependencies');
  manifest.sdk_version = '2.6.99';
  writeManifest();
  assert.equal(resolveManagedAppServer(options).reason, 'sdk-native-manifest-invalid');
  manifest.sdk_version = '2.6.25';
  writeManifest();
  fs.unlinkSync(path.join(directory, 'agentsam-machine'));
  fs.symlinkSync(path.join(directory, 'agentsam-app-server'), path.join(directory, 'agentsam-machine'));
  assert.equal(resolveManagedAppServer(options).reason, 'sdk-native-integrity-failed');
});

test('release archive must include both executable prebuilt binaries and the manifest', () => {
  const files = ['manifest.json', 'agentsam-machine', 'agentsam-app-server'].map(name => ({ path: SDK_NATIVE_DIR + '/' + name, mode: name === 'manifest.json' ? 0o644 : 0o755 }));
  assert.doesNotThrow(() => assertSdkNativePackFiles(files));
  assert.throws(() => assertSdkNativePackFiles(files.slice(0, 2)), /archive-incomplete/);
  files[1].mode = 0o644;
  assert.throws(() => assertSdkNativePackFiles(files), /archive-incomplete/);
});
