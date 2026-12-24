import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { expectedSdkTarballVersion } from '../apps/local-studio/scripts/sdk-package-lock-phase.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const appRoot = path.join(root, 'apps/local-studio');
const lockPath = path.join(appRoot, 'package-lock.json');

describe('Local Studio npm 10 product lock', () => {
  it('is release-aligned and carries required local source links', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
    const packages = lock.packages || {};
    const sdkRelease = expectedSdkTarballVersion(root, pkg.version, { requirePublished: process.env.AGENTSAM_REQUIRE_PUBLISHED_SDK === '1' });
    const lockedVersion = pkg.version;
    const publishedTarballVersion = sdkRelease.version;

    assert.equal(lock.lockfileVersion, 3);
    assert.equal(lock.version, lockedVersion);
    assert.equal(packages['']?.version, lockedVersion);

    for (const key of ['frontend', 'backend', 'shared/agentsam']) {
      assert.equal(packages[key]?.version, lockedVersion, key + ' must match real npm lock phase');
    }

    assert.deepEqual(packages['node_modules/@inneranimalmedia/agentsam-loading-scene'], {
      resolved: '../../packages/agentsam-loading-scene',
      link: true,
    });
    const loadingManifest = JSON.parse(fs.readFileSync(path.join(root, 'packages/agentsam-loading-scene/package.json'), 'utf8'));
    assert.equal(packages['../../packages/agentsam-loading-scene']?.version, loadingManifest.version);

    for (const name of ['agentsam-campaign', 'agentsam-ide']) {
      assert.deepEqual(packages['frontend/node_modules/@inneranimalmedia/' + name], {
        resolved: '../../packages/' + name,
        link: true,
      });
    }
    for (const key of ['backend', 'shared/agentsam']) {
      const manifest = JSON.parse(fs.readFileSync(path.join(appRoot, key, 'package.json'), 'utf8'));
      assert.equal(manifest.dependencies?.['@inneranimalmedia/agentsam-sdk'], sdkRelease.version);
    }

    for (const [key, entry] of Object.entries(packages)) {
      if (!key.includes('node_modules/@inneranimalmedia/') || entry.link || !entry.version) continue;
      assert.match(entry.resolved || '', /registry\.npmjs\.org\//, key + ' must resolve from npm');
      assert.ok(entry.integrity, key + ' needs a verifiable npm integrity digest');
    }

    const sdkPackageSuffix = 'node_modules/@inneranimalmedia/agentsam-sdk';
    const sdkEntries = Object.entries(packages)
      .filter(([key]) => key === sdkPackageSuffix || key.endsWith('/' + sdkPackageSuffix));

    assert.ok(sdkEntries.length > 0, 'published SDK resolution must be present');
    for (const [key, sdk] of sdkEntries) {
      assert.equal(sdk?.version, sdkRelease.version, key + ' must match verified npm SDK version during ' + sdkRelease.phase);
      assert.notEqual(sdk?.link, true, key + ' must not be a local link');
      assert.match(
        sdk?.resolved || '',
        new RegExp('agentsam-sdk-' + sdkRelease.version.replace(/\./g, '\\.') + '\\.tgz$'),
        key + ' must resolve from the npm registry tarball'
      );
      assert.ok(sdk?.integrity, key + ' must carry registry integrity metadata');
    }

    const lru = packages['node_modules/lru-cache'];
    assert.equal(lru?.version, '11.5.2');
    assert.match(lru?.resolved || '', /lru-cache-11\.5\.2\.tgz/);
    assert.ok(lru?.integrity);
  });

  it('verify-npm10-lock script exits 0 against the current product lock', () => {
    const script = path.join(appRoot, 'scripts/verify-npm10-lock.mjs');
    const r = spawnSync(process.execPath, [script], { encoding: 'utf8', env: process.env });
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.match(r.stdout, /product workspaces aligned/);
    assert.match(r.stdout, /lru-cache@11\.5\.2/);
  });
});
