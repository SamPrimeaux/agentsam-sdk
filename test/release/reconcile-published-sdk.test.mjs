import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { reconcilePublishedSdk } from '../../scripts/reconcile-published-sdk.mjs';
import { expectedSdkTarballVersion } from '../../apps/local-studio/scripts/sdk-package-lock-phase.mjs';

const name = '@inneranimalmedia/agentsam-sdk';
const version = '3.0.1';
const head = 'a'.repeat(40);
const publication = { version, gitHead: head, 'dist-tags': { latest: version }, 'dist.integrity': 'sha512-dGVzdA==' };
const publishedAt = '2026-12-20T00:00:00.000Z';
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'agentsam-published-sdk-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const yaml = 'schema_version: "2.0"\nrelease:\n  root_sdk:\n    target_version: "3.0.1"\n    state: candidate\n    current_latest: "3.0.0"\n    published_at_utc: "2026-12-19T00:00:00.000Z"\n    published_git_head: ' + 'b'.repeat(40) + '\n    dist_integrity: "sha512-b2xk"\n  identity:\n    publish_separately: true\n';
  writeFileSync(path.join(root, 'agentsam.yaml'), yaml);
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name, version }));
  const studio = path.join(root, 'apps/local-studio');
  mkdirSync(studio, { recursive: true });
  writeFileSync(path.join(studio, 'package.json'), JSON.stringify({ workspaces: ['frontend', 'backend', 'shared/*'] }));
  for (const file of ['frontend', 'backend', 'shared/agentsam']) {
    mkdirSync(path.join(studio, file), { recursive: true });
    writeFileSync(path.join(studio, file, 'package.json'), JSON.stringify({ name: file, dependencies: { [name]: '3.0.0' } }));
  }
  return { root, studio, yaml };
}

test('verified exact SDK publication updates phase and all Studio workspace pins, not their app versions', t => {
  const { root, studio } = fixture(t);
  const affected = reconcilePublishedSdk({ root, version, publication, publishedAt, head });
  assert.equal(affected.length, 3);
  assert.equal(expectedSdkTarballVersion(root, '3.0.0', { requirePublished: true }).version, version);
  for (const file of affected) assert.equal(JSON.parse(readFileSync(path.join(studio, file))).dependencies[name], version);
  assert.match(readFileSync(path.join(root, 'agentsam.yaml'), 'utf8'), /publish_separately: true/);
});

test('missing or divergent npm evidence cannot modify release metadata or pins', t => {
  const { root, studio, yaml } = fixture(t);
  for (const invalid of [{ ...publication, version: '3.0.0' }, { ...publication, gitHead: 'b'.repeat(40) }, { ...publication, 'dist-tags': { latest: '3.0.0' } }, { ...publication, 'dist.integrity': '' }]) {
    assert.throws(() => reconcilePublishedSdk({ root, version, publication: invalid, publishedAt, head }), /sdk_publication_not_verified/);
    assert.equal(readFileSync(path.join(root, 'agentsam.yaml'), 'utf8'), yaml);
    assert.equal(JSON.parse(readFileSync(path.join(studio, 'frontend/package.json'))).dependencies[name], '3.0.0');
  }
});
