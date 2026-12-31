import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

// Delivered inside the existing immutable npm SDK artifact. The installed SDK
// package is the trust boundary; checksums detect damaged/mixed runtime files.
export const SDK_NATIVE_TARGET = 'aarch64-apple-darwin';
export const SDK_NATIVE_FILES = ['manifest.json', 'agentsam-machine', 'agentsam-app-server'];
export const SDK_NATIVE_DIR = 'native/agentsam-machine/prebuilt/' + SDK_NATIVE_TARGET;
export const SDK_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const DIGEST = /^[0-9a-f]{64}$/;
export const fileDigest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');

export function resolveSdkNativeRuntime({ sdkRoot = SDK_ROOT, platform = process.platform, arch = process.arch,
  sourceCommit = null } = {}) {
  const fail = reason => ({ available: false, source: 'npm-sdk', path: null, reason });
  if (platform !== 'darwin' || arch !== 'arm64') return fail('sdk-native-unsupported-platform');
  const directory = path.join(sdkRoot, SDK_NATIVE_DIR);
  if (!fs.existsSync(directory)) return fail('sdk-native-not-in-package');
  let manifest;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(sdkRoot, 'package.json'), 'utf8'));
    const manifestPath = path.join(directory, 'manifest.json');
    if (!fs.lstatSync(directory).isDirectory() || !fs.lstatSync(manifestPath).isFile()) return fail('sdk-native-manifest-invalid');
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const p = manifest.provenance;
    if (pkg.name !== '@inneranimalmedia/agentsam-sdk' || !SEMVER.test(pkg.version) ||
        manifest.schema !== 'agentsam.native.sdk-runtime.v1' || manifest.sdk_version !== pkg.version ||
        p?.schema !== 'agentsam.native.app-server.v1' || p.target !== SDK_NATIVE_TARGET ||
        !SEMVER.test(p.version) || !SEMVER.test(p.machine_version) || p.source_dirty !== false ||
        !/^[0-9a-f]{40}$/.test(p.source_commit) || !DIGEST.test(p.cargo_lock_sha256) ||
        (sourceCommit && p.source_commit !== sourceCommit)) return fail('sdk-native-manifest-invalid');
    if (fileDigest(path.join(sdkRoot, 'native/agentsam-machine/Cargo.lock')) !== p.cargo_lock_sha256) {
      return fail('sdk-native-integrity-failed');
    }
    if (Object.keys(manifest.files || {}).sort().join(',') !== 'agentsam-app-server,agentsam-machine') return fail('sdk-native-manifest-invalid');
  } catch { return fail('sdk-native-manifest-invalid'); }
  const binary = name => path.join(directory, name);
  try {
    for (const name of SDK_NATIVE_FILES.slice(1)) {
      const stat = fs.lstatSync(binary(name));
      const expected = manifest.files[name];
      if (!stat.isFile() || !(stat.mode & 0o111) || !DIGEST.test(expected?.sha256) ||
          !Number.isSafeInteger(expected.byte_size) || expected.byte_size <= 0 ||
          stat.size !== expected.byte_size || fileDigest(binary(name)) !== expected.sha256) return fail('sdk-native-integrity-failed');
    }
  } catch { return fail('sdk-native-integrity-failed'); }
  return { available: true, source: 'npm-sdk', path: binary('agentsam-app-server'), machine: binary('agentsam-machine'),
    sdkVersion: manifest.sdk_version, version: manifest.provenance.version, provenance: manifest.provenance,
    sha256: manifest.files['agentsam-app-server'].sha256, machineSha256: manifest.files['agentsam-machine'].sha256 };
}

export function assertSdkNativePackFiles(files) {
  const entries = new Map((files || []).map(entry => [entry.path, entry]));
  for (const name of SDK_NATIVE_FILES) {
    const entry = entries.get(SDK_NATIVE_DIR + '/' + name);
    if (!entry || (name !== 'manifest.json' && !(entry.mode & 0o111))) throw Error('sdk-native-archive-incomplete:' + name);
  }
}
