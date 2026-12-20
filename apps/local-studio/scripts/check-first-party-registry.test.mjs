import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  requiredPublishedPackages,
  appManifestSources,
  registryStatus,
  staleLockTarballs,
} from './check-first-party-registry.mjs';

const input = [
  { path: 'package.json', manifest: { name: '@inneranimalmedia/studio', dependencies: {
    '@inneranimalmedia/agentsam-sdk': '2.6.13',
  } } },
  { path: 'frontend/package.json', manifest: { name: '@inneranimalmedia/studio-frontend', dependencies: {
    '@inneranimalmedia/agentsam-campaign': '2.6.13',
    '@inneranimalmedia/agentsam-local-shared': '2.6.13',
  } } },
  { path: 'shared/agentsam/package.json', manifest: { name: '@inneranimalmedia/agentsam-local-shared', private: true, dependencies: {
    '@inneranimalmedia/agentsam-campaign': '2.6.13',
  } } },
];

test('checks pinned public dependencies without treating app-private workspaces as npm releases', () => {
  assert.deepEqual(requiredPublishedPackages(input), [
    { name: '@inneranimalmedia/agentsam-sdk', version: '2.6.13' },
    { name: '@inneranimalmedia/agentsam-campaign', version: '2.6.13' },
  ]);
});

test('local file source pin validates the source package version, not the consuming app version', () => {
  const manifests = [
    { path: 'package.json', manifest: { name: '@inneranimalmedia/agentsam-local-studio', version: '2.6.18' } },
    { path: 'backend/package.json', manifest: {
      name: '@inneranimalmedia/agentsam-local-studio-backend',
      version: '2.6.18',
      dependencies: { '@inneranimalmedia/agentsam-identity': 'file:../../../packages/identity' },
    } },
  ];
  assert.deepEqual(requiredPublishedPackages(manifests), []);
});

test('reports all absent published dependencies, not only the first ETARGET', async () => {
  const requirements = requiredPublishedPackages(input);
  const queries = [];
  const result = await registryStatus(requirements, async (url) => {
    queries.push(url);
    return { status: url.includes('agentsam-sdk') ? 200 : 404 };
  });
  assert.equal(result.ready, false);
  assert.deepEqual(result.results.map(r => r.published), [true, false]);
  assert.equal(queries.length, 2);
});

test('network errors and non-exact first-party pins cannot be mistaken for a deferred release', async () => {
  for (const version of ['latest', '*', '>=0.0.0', 'next']) {
    await assert.rejects(registryStatus([{ name: '@inneranimalmedia/example', version }], async () => ({ status: 200 })), /non_exact_first_party_pin/);
  }
  await assert.rejects(registryStatus([{ name: '@inneranimalmedia/example', version: '2.6.13' }], async () => ({ status: 503 })), /npm_registry_status/);
});

test('checks lock tarballs against their exact manifest pins, not the Local Studio app version', () => {
  const requirements = requiredPublishedPackages(input);
  const lock = { packages: {
    'node_modules/@inneranimalmedia/agentsam-campaign': { version: '2.6.12' },
    'node_modules/@inneranimalmedia/agentsam-nav': { link: true, resolved: '../../packages/agentsam-nav' },
    'backend/node_modules/@inneranimalmedia/agentsam-sdk': { version: '2.6.13' },
    'frontend/node_modules/@inneranimalmedia/agentsam-campaign': { version: '2.6.13' },
    'node_modules/@inneranimalmedia/agentsam-sdk': { link: true, resolved: '../../packages/agentsam-sdk' },
  } };
  assert.deepEqual(staleLockTarballs(lock, requirements), [
    'node_modules/@inneranimalmedia/agentsam-campaign@2.6.12 (expected 2.6.13)',
  ]);
  const candidateLock = { packages: {
    'backend/node_modules/@inneranimalmedia/agentsam-sdk': { version: '2.6.13' },
    'frontend/node_modules/@inneranimalmedia/agentsam-campaign': { version: '2.6.13' },
    'node_modules/@inneranimalmedia/agentsam-sdk': { link: true, resolved: '../../packages/agentsam-sdk' },
  } };
  assert.deepEqual(staleLockTarballs(candidateLock, requirements), []);
});

test('standalone package gates require registry tarballs instead of workspace symlinks', () => {
  const manifests = [{ path: 'package.json', manifest: {
    name: '@inneranimalmedia/ecommerce-cms-agentsam',
    version: '2.6.18',
    dependencies: { '@inneranimalmedia/agentsam-cms': '2.6.18' },
  } }];
  const lock = { packages: {
    'node_modules/@inneranimalmedia/agentsam-cms': {
      link: true,
      resolved: '../../packages/agentsam-cms',
    },
  } };
  const requirements = requiredPublishedPackages(manifests, lock, { allowWorkspaceLinks: false });
  assert.deepEqual(requirements, [{ name: '@inneranimalmedia/agentsam-cms', version: '2.6.18' }]);
  assert.deepEqual(staleLockTarballs(lock, requirements, { allowWorkspaceLinks: false }), [
    'workspace link cannot ship in standalone install node_modules/@inneranimalmedia/agentsam-cms',
  ]);
});

test('candidate Studio uses verified source links and checks only real npm tarballs', () => {
  const manifests = appManifestSources();
  const lock = JSON.parse(readFileSync(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const sdk = '@inneranimalmedia/agentsam-sdk';
  const pins = manifests.filter(({ manifest }) => manifest.dependencies?.[sdk]).map(({ manifest }) => manifest.dependencies[sdk]);
  assert.equal(pins.length, 3);
  assert.match(pins[0], /^\d+\.\d+\.\d+$/);
  assert.ok(pins.every((pin) => pin === pins[0]));
  const requirements = requiredPublishedPackages(manifests, lock);
  assert.deepEqual(requirements, [{ name: sdk, version: pins[0] }]);
  assert.deepEqual(staleLockTarballs(lock, requirements), []);
  const tampered = structuredClone(lock);
  tampered.packages['node_modules/@inneranimalmedia/agentsam-nav'].resolved = '../../packages/agentsam-brand';
  // Studio source-pins agentsam-nav with file:, so exercise the lock-link guard with a registry-versioned dependency.
  const registryManifests = [{ path: 'frontend/package.json', manifest: { dependencies: { '@inneranimalmedia/agentsam-nav': '1.0.0' } } }];
  assert.throws(() => requiredPublishedPackages(registryManifests, tampered), /untrusted_first_party_lock_link:.*agentsam-nav/);
});

test('reports a missing lock entry for an exact published dependency', () => {
  assert.deepEqual(staleLockTarballs({ packages: {} }, requiredPublishedPackages(input)), [
    'missing lock entry @inneranimalmedia/agentsam-sdk@2.6.13',
    'missing lock entry @inneranimalmedia/agentsam-campaign@2.6.13',
  ]);
});

test('semver ranges are satisfied by any published matching version (independent versioning)', async () => {
  const packument = (versions) => async () => ({ status: 200, json: async () => ({ versions: Object.fromEntries(versions.map((v) => [v, {}])) }) });
  const asked = [];
  const ok = await registryStatus([{ name: '@inneranimalmedia/agentsam-3d-viewer', version: '^2.6.15' }], async (url, init) => {
    asked.push([url, init?.headers?.accept]);
    return packument(['2.6.12', '2.6.18'])();
  });
  assert.equal(ok.ready, true);
  assert.equal(asked[0][0], 'https://registry.npmjs.org/%40inneranimalmedia%2Fagentsam-3d-viewer');
  const none = await registryStatus([{ name: '@inneranimalmedia/x', version: '^2.7.0' }], packument(['2.6.18']));
  assert.equal(none.ready, false);
  assert.equal((await registryStatus([{ name: '@inneranimalmedia/x', version: '^2.6.0' }], async () => ({ status: 404 }))).ready, false);
  await assert.rejects(registryStatus([{ name: '@inneranimalmedia/x', version: '^2.6.0' }], async () => ({ status: 503 })), /npm_registry_status/);
});

test('lock entries must satisfy a range pin, and exact pins still require equality', () => {
  const lock = { packages: { 'node_modules/@inneranimalmedia/a': { version: '2.6.18' }, 'node_modules/@inneranimalmedia/b': { version: '2.6.18' } } };
  assert.deepEqual(staleLockTarballs(lock, [{ name: '@inneranimalmedia/a', version: '^2.6.15' }, { name: '@inneranimalmedia/b', version: '2.6.18' }]), []);
  assert.deepEqual(staleLockTarballs(lock, [{ name: '@inneranimalmedia/a', version: '^2.7.0' }, { name: '@inneranimalmedia/b', version: '2.6.17' }]), [
    'node_modules/@inneranimalmedia/a@2.6.18 (expected ^2.7.0)', 'node_modules/@inneranimalmedia/b@2.6.18 (expected 2.6.17)']);
});
