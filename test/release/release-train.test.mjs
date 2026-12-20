import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import semver from 'semver';
import { fileURLToPath } from 'node:url';
import { findPrivateWorkspaceDependencyEdges, registryVersionMatches, unwrapSingleNpmViewValue } from '../../scripts/release-train-policy.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('release policy permits independent package versions and does not require exact dependency pin propagation', () => {
  const output = execFileSync(process.execPath, ['scripts/release-train.mjs', 'check'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.match(output, /PASS independent package versions, explicit coordination, and public dependency boundaries/);
});


test('independently versioned packages do not have to match the root SDK version', () => {
  const rootPackage = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  const procedures = JSON.parse(readFileSync(path.join(root, 'packages/primetech-procedures/package.json'), 'utf8'));
  const scene = JSON.parse(readFileSync(path.join(root, 'packages/iamscene/package.json'), 'utf8'));
  assert.notEqual(procedures.version, rootPackage.version);
  assert.notEqual(scene.version, rootPackage.version);
  const output = execFileSync(process.execPath, ['scripts/release-train.mjs', 'check'], { cwd: root, encoding: 'utf8' });
  assert.match(output, /coordinated 0/);
});

test('release train check ignores stale installed copies under nested node_modules', () => {
  const nm = path.join(root, 'apps/local-studio/backend/node_modules');
  const backupRoot = mkdtempSync(path.join(tmpdir(), 'agentsam-release-train-'));
  const backup = path.join(backupRoot, 'node_modules');
  const hadExistingInstall = existsSync(nm);
  if (hadExistingInstall) renameSync(nm, backup);
  const pkgDir = path.join(nm, '@inneranimalmedia/agentsam-sdk');
  try {
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@inneranimalmedia/agentsam-sdk', version: '0.0.1' }));
    const output = execFileSync(process.execPath, ['scripts/release-train.mjs', 'check'], { cwd: root, encoding: 'utf8' });
    assert.match(output, /PASS independent package versions, explicit coordination, and public dependency boundaries/);
  } finally {
    rmSync(nm, { recursive: true, force: true });
    if (hadExistingInstall) renameSync(backup, nm);
    rmSync(backupRoot, { recursive: true, force: true });
  }
});

test('OCCT and viewer are public npm packages consumed through registry pins', () => {
  const viewer = JSON.parse(readFileSync(path.join(root, 'packages/agentsam-3d-viewer/package.json'), 'utf8'));
  const occt = JSON.parse(readFileSync(path.join(root, 'packages/agentsam-occt/package.json'), 'utf8'));
  const samsketch = JSON.parse(readFileSync(path.join(root, 'apps/samsketch/package.json'), 'utf8'));
  const cadFrontend = JSON.parse(readFileSync(path.join(root, 'apps/cad-creator/frontend/package.json'), 'utf8'));
  assert.notEqual(viewer.private, true);
  assert.equal(viewer.publishConfig?.access, 'public');
  assert.equal(viewer.license, 'FSL-1.1-MIT');
  assert.notEqual(occt.private, true);
  assert.equal(occt.publishConfig?.access, 'public');
  assert.equal(occt.license, 'FSL-1.1-MIT');
  assert.equal(samsketch.private, true);
  // Independent versioning: apps declare the registry ranges they consume (never `*`, tags or
  // file: links), and the in-repo package must satisfy them; release checks never rewrite them.
  const consumes = (declared, version) => semver.validRange(declared) && declared !== '*' && semver.satisfies(version, declared);
  assert.ok(consumes(samsketch.dependencies['@inneranimalmedia/agentsam-occt'], occt.version));
  assert.ok(consumes(samsketch.dependencies['@inneranimalmedia/agentsam-3d-viewer'], viewer.version));
  assert.ok(semver.validRange(cadFrontend.dependencies['@inneranimalmedia/agentsam-3d-viewer']));
  assert.ok(!/^(file:|\*|latest)/.test(cadFrontend.dependencies['@inneranimalmedia/agentsam-3d-viewer']));
});

test('registry version verification accepts npm JSON scalar and array responses', () => {
  assert.equal(registryVersionMatches('2.6.15', '2.6.15'), true);
  assert.equal(registryVersionMatches(['2.6.15'], '2.6.15'), true);
  assert.equal(registryVersionMatches(['2.6.14'], '2.6.15'), false);
  assert.deepEqual(unwrapSingleNpmViewValue([{ '.': { import: './src/index.js' } }]), { '.': { import: './src/index.js' } });
});

test('release policy rejects a public package that depends on a private workspace', () => {
  const edges = findPrivateWorkspaceDependencyEdges([
    { file: 'packages/public/package.json', manifest: { name: '@inneranimalmedia/public', dependencies: { '@inneranimalmedia/private': '2.6.15' } } },
    { file: 'packages/private/package.json', manifest: { name: '@inneranimalmedia/private', private: true } },
  ]);
  assert.deepEqual(edges, [{
    consumer: '@inneranimalmedia/public',
    dependency: '@inneranimalmedia/private',
    section: 'dependencies',
    file: 'packages/public/package.json',
  }]);
});


test('Ecommerce has its own release workflow and is excluded from the SDK release group', () => {
  const manifest = JSON.parse(readFileSync(path.join(root, 'apps/ecommerce-cms-agentsam/package.json'), 'utf8'));
  const sdkManifest = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.releaseTrain, 'external');
  assert.notEqual(manifest.name, sdkManifest.name);
  assert.equal(manifest.publishConfig?.access, 'public');
  const check = execFileSync(process.execPath, ['scripts/release-train.mjs', 'check'], {
    cwd: root, encoding: 'utf8',
  });
  assert.match(check, /PASS independent package versions, explicit coordination, and public dependency boundaries/);
});


test('Completeful can release independently without bumping every SDK package', () => {
  const provider = JSON.parse(readFileSync(path.join(root, 'packages/providers/completeful/package.json'), 'utf8'));
  const sdk = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(provider.releaseTrain, 'independent');
  assert.match(provider.version, /^\d+\.\d+\.\d+$/);
  assert.match(sdk.version, /^\d+\.\d+\.\d+$/);
  const check = execFileSync(process.execPath, ['scripts/release-train.mjs', 'check'], {
    cwd: root, encoding: 'utf8',
  });
  assert.match(check, /PASS independent package versions, explicit coordination, and public dependency boundaries/);
  const nextVersion = sdk.version.replace(/(\d+)$/, (_, patch) => String(Number(patch) + 1));
  const alignPreview = execFileSync(process.execPath, [
    'scripts/release-train.mjs', 'align', nextVersion, '--dry-run',
  ], { cwd: root, encoding: 'utf8' });
  assert.match(alignPreview, /Independent packages and their dependency ranges were left untouched/);
  assert.doesNotMatch(alignPreview, /WOULD ALIGN @inneranimalmedia\/agentsam-sdk@/);
  assert.doesNotMatch(alignPreview, /WOULD ALIGN @inneranimalmedia\/agentsam-provider-completeful@/);
  assert.doesNotMatch(alignPreview, /WOULD ALIGN @inneranimalmedia\/samsketch@/);
});
