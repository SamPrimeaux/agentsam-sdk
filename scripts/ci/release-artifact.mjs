/** Release only the tarball whose integrity was verified. npm versions are
 * immutable, but existence alone does not prove that the intended bytes landed. */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { SDK_NATIVE_DIR, assertSdkNativePackFiles } from '../../src/commands/native-runtime-distribution.js';

/** The universal registry is an ignored, deterministic package export generated
 * by prepack. Strict admission needs it before structural package validation.
 * Leave diagnostic --plan read-only and never generate for unrelated cohorts.
 */
export function materializeSdkReleaseEntrypoints({ root, mode, selectedNames = [], requiredNames = [], run = spawnSync }) {
  const sdk = '@inneranimalmedia/agentsam-sdk';
  if (mode === '--plan' || (selectedNames.length && !selectedNames.includes(sdk) && !requiredNames.includes(sdk))) return false;
  const result = run(process.execPath, [path.join(root, 'scripts/registry/generate-universal.mjs'), '--write'], {
    cwd: root, stdio: 'inherit',
  });
  if (result.status !== 0) throw new Error('release_registry_artifact_generation_failed');
  return true;
}

const integrityPattern = /^sha512-[A-Za-z0-9+/]{86}==$/;

export function queryRegistryArtifact(spec, { cwd = process.cwd(), run = spawnSync } = {}) {
  const result = run('npm', ['view', spec, 'dist.integrity', '--json', '--prefer-online', '--fetch-retries=0'],
    { cwd, encoding: 'utf8', timeout: 20_000, maxBuffer: 1024 * 1024 });
  if (result.status !== 0) {
    const text = String(result.stderr || '') + ' ' + String(result.stdout || '');
    return { state: /\bE404\b/.test(text) ? 'absent' : 'unknown' };
  }
  try {
    const raw = JSON.parse(result.stdout);
    const integrity = Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
    if (typeof integrity === 'string' && integrityPattern.test(integrity)) return { state: 'present', integrity };
  } catch { /* malformed responses are not proof */ }
  return { state: 'unknown' };
}

export function compareReleaseArtifact(spec, integrity, registry) {
  if (!integrityPattern.test(integrity)) throw new Error('release_artifact_integrity_invalid:' + spec);
  if (registry.state === 'absent') return 'absent';
  if (registry.state !== 'present') throw new Error('registry_state_unverified:' + spec);
  if (integrity !== registry.integrity) throw new Error('published_artifact_integrity_mismatch:' + spec);
  return 'matches';
}

export function packReleaseArtifact(pkg, destination, { run = spawnSync } = {}) {
  const spec = pkg.name + '@' + pkg.version;
  const result = run('npm', ['pack', '--json', '--pack-destination', destination], {
    cwd: pkg.dir, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error('release_artifact_pack_failed:' + spec + '\n' + (result.stderr || '').slice(-3000));
  let rows;
  try { rows = JSON.parse(result.stdout); } catch { throw new Error('release_artifact_pack_receipt_invalid:' + spec); }
  // npm <=11 returns an array; npm 12 keys pack receipts by package name.
  const values = Array.isArray(rows) ? rows : rows && typeof rows === 'object' ? Object.values(rows) : [];
  const row = values.length === 1 ? values[0] : null;
  if (!row || row.name !== pkg.name || row.version !== pkg.version || typeof row.filename !== 'string' ||
      path.basename(row.filename) !== row.filename || !row.filename.endsWith('.tgz')) {
    throw new Error('release_artifact_pack_receipt_invalid:' + spec);
  }
  if (pkg.name === '@inneranimalmedia/agentsam-sdk' && existsSync(path.join(pkg.dir, SDK_NATIVE_DIR))) assertSdkNativePackFiles(row.files);
  const file = path.join(destination, row.filename);
  const integrity = 'sha512-' + createHash('sha512').update(readFileSync(file)).digest('base64');
  if (row.integrity !== integrity) throw new Error('release_artifact_pack_integrity_mismatch:' + spec);
  return { file, integrity, spec };
}

/** Shared publish reconciliation for package and separately versioned product
 * releases. A failed upload may already have landed; observe the exact bytes. */
export async function verifyPublishedArtifact(artifact, { query = queryRegistryArtifact, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), attempts = 36, onWait = () => {} } = {}) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const registry = query(artifact.spec);
    if (registry.state === 'present') {
      compareReleaseArtifact(artifact.spec, artifact.integrity, registry);
      return true;
    }
    onWait(attempt + 1, attempts);
    if (attempt + 1 < attempts) await sleep(5000);
  }
  return false;
}
