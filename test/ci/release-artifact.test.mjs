import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compareReleaseArtifact, queryRegistryArtifact, packReleaseArtifact, verifyPublishedArtifact } from '../../scripts/ci/release-artifact.mjs';

const a = 'sha512-' + Buffer.alloc(64, 1).toString('base64');
const b = 'sha512-' + Buffer.alloc(64, 2).toString('base64');
const spec = '@inneranimalmedia/test@1.0.0';

test('only exact immutable artifact identity can be resumed', () => {
  assert.equal(compareReleaseArtifact(spec, a, { state: 'present', integrity: a }), 'matches');
  assert.equal(compareReleaseArtifact(spec, a, { state: 'absent' }), 'absent');
  assert.throws(() => compareReleaseArtifact(spec, a, { state: 'present', integrity: b }), /published_artifact_integrity_mismatch/);
  assert.throws(() => compareReleaseArtifact(spec, a, { state: 'unknown' }), /registry_state_unverified/);
  assert.throws(() => compareReleaseArtifact(spec, 'sha1-untrusted', { state: 'absent' }), /release_artifact_integrity_invalid/);
});

test('registry distinguishes denial/outage/malformed from proven absence', () => {
  const mock = (result) => ({ run: () => result });
  assert.deepEqual(queryRegistryArtifact(spec, mock({ status: 0, stdout: JSON.stringify(a) })), { state: 'present', integrity: a });
  assert.deepEqual(queryRegistryArtifact(spec, mock({ status: 0, stdout: JSON.stringify([a]) })), { state: 'present', integrity: a });
  assert.deepEqual(queryRegistryArtifact(spec, mock({ status: 1, stderr: 'npm error code E404' })), { state: 'absent' });
  for (const result of [
    { status: 1, stderr: 'E401' },
    { status: 1, stderr: 'ECONNREFUSED' },
    { status: 0, stdout: '{}' },
    { status: 0, stdout: JSON.stringify([a,b]) },
    { status: 0, stdout: '"sha1-legacy"' },
    { status: null },
  ]) assert.deepEqual(queryRegistryArtifact(spec, mock(result)), { state: 'unknown' });
});

test('npm pack produces a checked immutable artifact and rejects receipt substitution', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'release-pack-test-'));
  try {
    const dir = path.join(root, 'pkg');
    const destination = path.join(root, 'artifacts');
    mkdirSync(dir); mkdirSync(destination);
    const pkg = { name: '@inneranimalmedia/test', version: '1.0.0', dir };
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: pkg.name, version: pkg.version, files: ['index.js'] }));
    writeFileSync(path.join(dir, 'index.js'), 'export const value = 1;');
    const artifact = packReleaseArtifact(pkg, destination);
    assert.ok(existsSync(artifact.file));
    assert.equal(artifact.spec, spec);
    assert.equal(compareReleaseArtifact(spec, artifact.integrity, { state: 'present', integrity: artifact.integrity }), 'matches');
    assert.throws(() => packReleaseArtifact(pkg, destination, { run: () => ({ status: 0, stdout: JSON.stringify([
      { name: pkg.name, version: pkg.version, filename: path.basename(artifact.file), integrity: a }
    ]) }) }), /pack_integrity_mismatch/);
    assert.throws(() => packReleaseArtifact(pkg, destination, { run: () => ({ status: 0, stdout: JSON.stringify([
      { name: pkg.name, version: pkg.version, filename: '../outside.tgz', integrity: a }
    ]) }) }), /pack_receipt_invalid/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('ambiguous publication is resolved by observed bytes rather than retrying a mutation', async () => {
  let calls = 0;
  const artifact = { spec, integrity: a };
  assert.equal(await verifyPublishedArtifact(artifact, {
    attempts: 3, sleep: async () => {}, query: () => ++calls === 3 ? { state: 'present', integrity: a } : { state: 'unknown' },
  }), true);
  assert.equal(calls, 3);
  assert.equal(await verifyPublishedArtifact(artifact, { attempts: 2, sleep: async () => {}, query: () => ({ state: 'absent' }) }), false);
  await assert.rejects(verifyPublishedArtifact(artifact, { query: () => ({ state: 'present', integrity: b }) }), /published_artifact_integrity_mismatch/);
});
