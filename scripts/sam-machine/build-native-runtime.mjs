#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SDK_ROOT, SDK_NATIVE_DIR, SDK_NATIVE_TARGET, fileDigest, resolveSdkNativeRuntime } from '../../src/commands/native-runtime-distribution.js';

const root = SDK_ROOT;
const native = path.join(root, 'native/agentsam-machine');
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, ...options });
  if (result.status !== 0) throw Error(command + ' failed: ' + (result.stderr || result.error?.message || result.status));
  return String(result.stdout || '').trim();
}
const sourceCommit = run('git', ['rev-parse', 'HEAD']);
const verify = () => {
  const result = resolveSdkNativeRuntime({ sdkRoot: root, platform: 'darwin', arch: 'arm64', sourceCommit });
  if (!result.available) throw Error(result.reason);
  console.log('SDK_NATIVE_RUNTIME_VERIFIED', JSON.stringify({ sdk_version: result.sdkVersion,
    target: result.provenance.target, source_commit: sourceCommit, machine_version: result.provenance.machine_version,
    app_server_version: result.version, machine_sha256: result.machineSha256, app_server_sha256: result.sha256 }));
  return result;
};
if (process.argv.length !== 3 || !['--build', '--verify'].includes(process.argv[2])) throw Error('expected --build or --verify');
if (process.argv[2] === '--verify') verify();
else {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw Error('native runtime builder requires an arm64 macOS host');
  if (run('git', ['status', '--porcelain', '--untracked-files=all'])) throw Error('native runtime build requires a clean tracked and untracked source checkout');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const manifest = path.join(native, 'Cargo.toml');
  const meta = JSON.parse(run('cargo', ['metadata', '--no-deps', '--locked', '--format-version', '1', '--manifest-path', manifest]));
  const versions = Object.fromEntries(meta.packages.map(p => [p.name, p.version]));
  const names = ['agentsam-machine', 'agentsam-app-server'];
  for (const [i, crate] of ['agentsam-machine-cli', 'agentsam-app-server'].entries()) {
    run('cargo', ['build', '--release', '--locked', '--manifest-path', manifest, '--target', SDK_NATIVE_TARGET,
      '-p', crate, '--bin', names[i]], { stdio: 'inherit' });
  }
  if (run('git', ['status', '--porcelain', '--untracked-files=all']) || run('git', ['rev-parse', 'HEAD']) !== sourceCommit) {
    throw Error('native runtime source changed during build');
  }
  const parent = path.dirname(path.join(root, SDK_NATIVE_DIR));
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.candidate-'));
  const destination = path.join(root, SDK_NATIVE_DIR);
  try {
    const files = {};
    for (const [i, name] of names.entries()) {
      const file = path.join(stage, name);
      fs.copyFileSync(path.join(meta.target_directory, SDK_NATIVE_TARGET, 'release', name), file, fs.constants.COPYFILE_EXCL);
      fs.chmodSync(file, 0o755);
      const expected = versions[i === 0 ? 'agentsam-machine-cli' : 'agentsam-app-server'];
      if (run(file, ['--version'], { timeout: 30000 }) !== name + ' ' + expected) throw Error('native binary version mismatch:' + name);
      files[name] = { sha256: fileDigest(file), byte_size: fs.statSync(file).size };
    }
    fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ schema: 'agentsam.native.sdk-runtime.v1', sdk_version: pkg.version,
      provenance: { schema: 'agentsam.native.app-server.v1', version: versions['agentsam-app-server'], machine_version: versions['agentsam-machine-cli'],
        target: SDK_NATIVE_TARGET, source_commit: sourceCommit, source_dirty: false, cargo_lock_sha256: fileDigest(path.join(native, 'Cargo.lock')) },
      files }, null, 2) + '\n');
    // Only the explicitly generated, ignored release candidate is replaced.
    fs.rmSync(destination, { recursive: true, force: true });
    fs.renameSync(stage, destination);
    verify();
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
}
