#!/usr/bin/env node
/**
 * Local Studio is an independently locked product workspace.
 * Cloudflare Workers Builds uses Node 22 + npm 10.9.2 and npm ci.
 * Keep the product lock aligned with each workspace manifest, the current SDK release train, local source links, and the
 * lru-cache peer required by Nitro/unstorage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { expectedSdkTarballVersion } from './sdk-package-lock-phase.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(appRoot, 'package-lock.json'), 'utf8'));
const packages = lock.packages || {};
const version = manifest.version;
const sdkRelease = expectedSdkTarballVersion(path.resolve(appRoot, '../..'), version, { requirePublished: process.env.AGENTSAM_REQUIRE_PUBLISHED_SDK === '1' });
// Source/workspace metadata follows the candidate train; only registry tarballs
// use the last genuinely published version until the SDK release is available.
// Never fabricate future npm tarball URLs or integrity hashes.
const lockedVersion = version;
const publishedTarballVersion = sdkRelease.version;

function fail(message) {
  console.error(message);
  process.exit(1);
}

// Better Auth SSO and core must share one exact version across independently
// locked SDK and product source. Stale peer versions break the Worker bundle.
const repoRoot = path.resolve(appRoot, '../..');
const rootManifest = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const rootLock = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package-lock.json'), 'utf8'));
const authVersion = rootManifest.dependencies?.['@better-auth/sso'];
if (!/^\d+\.\d+\.\d+$/.test(authVersion || '')) fail('@better-auth/sso must use an exact version');
for (const [label, dir, authNames] of [
  ['SDK', repoRoot, ['better-auth', '@better-auth/sso']],
  ['identity', path.join(repoRoot, 'packages/identity'), ['better-auth', '@better-auth/sso']],
  ['Studio backend', path.join(appRoot, 'backend'), ['better-auth', '@better-auth/sso']],
  ['Studio frontend', path.join(appRoot, 'frontend'), ['better-auth']],
]) {
  const deps = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).dependencies || {};
  for (const name of authNames) if (deps[name] !== authVersion) fail(label + ' must pin ' + name + '@' + authVersion);
}
for (const [label, entries] of [['SDK', rootLock.packages || {}], ['Studio', packages]]) {
  for (const name of ['better-auth', '@better-auth/sso']) {
    const suffix = 'node_modules/' + name;
    const found = Object.entries(entries).filter(([key]) => key === suffix || key.endsWith('/' + suffix));
    if (!found.length || found.some(([, meta]) => meta.version !== authVersion)) {
      fail(label + ' lock must resolve ' + name + '@' + authVersion + ' (regenerate with npm 10.9.2)');
    }
  }
}
if (lock.lockfileVersion !== 3) fail('Local Studio lockfileVersion must be 3');
if (lock.version !== lockedVersion) fail('Local Studio lock version ' + lock.version + ' != ' + lockedVersion + ' (' + sdkRelease.phase + ')');
if (packages['']?.version !== lockedVersion) fail('Local Studio root lock package version mismatch');

for (const key of ['frontend', 'backend', 'shared/agentsam']) {
  const workspaceManifest = JSON.parse(fs.readFileSync(path.join(appRoot, key, 'package.json'), 'utf8'));
  if (workspaceManifest.version !== version) fail(key + ' workspace manifest is outside release train ' + version);
  if (packages[key]?.version !== lockedVersion) {
    fail(key + ' lock version ' + String(packages[key]?.version || '<missing>') +
      ' != expected locked release ' + lockedVersion + ' (' + sdkRelease.phase + ')');
  }
}

const requiredLinks = [
  ['@inneranimalmedia/agentsam-loading-scene', '../../packages/agentsam-loading-scene'],
  ['@inneranimalmedia/agentsam-work', '../../packages/agentsam-work'],
  ['@inneranimalmedia/agentsam-workbench', '../../packages/agentsam-workbench'],
  ['@inneranimalmedia/agentsam-nav', '../../packages/agentsam-nav'],
  ['@inneranimalmedia/agentsam-settings', '../../packages/agentsam-settings'],
  ['@inneranimalmedia/agentsam-contracts', '../../packages/agentsam-contracts'],
];

for (const [name, resolved] of requiredLinks) {
  const meta = packages['node_modules/' + name];
  if (!meta?.link || meta.resolved !== resolved) {
    fail('Missing Local Studio source link ' + name + ' -> ' + resolved);
  }
}

// A nested registry copy would shadow the canonical source link for backend
// imports even while the top-level lock entry is correct. Reject that state.
const backendContractsPath = path.join(appRoot, 'backend', 'node_modules', '@inneranimalmedia', 'agentsam-contracts');
if (fs.existsSync(backendContractsPath)) {
  const canonicalContractsPath = path.resolve(appRoot, '../../packages/agentsam-contracts');
  if (fs.realpathSync(backendContractsPath) !== fs.realpathSync(canonicalContractsPath)) {
    fail('Backend has a nested agentsam-contracts copy shadowing the canonical source link');
  }
}

for (const name of ['agentsam-campaign', 'agentsam-ide']) {
  const key = 'frontend/node_modules/@inneranimalmedia/' + name;
  const resolved = '../../packages/' + name;
  if (!packages[key]?.link || packages[key].resolved !== resolved) {
    fail('Missing candidate Local Studio frontend source link ' + key + ' -> ' + resolved);
  }
}

for (const key of ['frontend', 'backend', 'shared/agentsam']) {
  const manifest = JSON.parse(fs.readFileSync(path.join(appRoot, key, 'package.json'), 'utf8'));
  if (manifest.dependencies?.['@inneranimalmedia/agentsam-sdk'] !== sdkRelease.version) {
    fail(key + ' must use the published npm SDK tarball @' + sdkRelease.version + ' while ' + sdkRelease.phase);
  }
}

const loading = packages['../../packages/agentsam-loading-scene'];
const loadingManifest = JSON.parse(fs.readFileSync(path.resolve(appRoot, '../../packages/agentsam-loading-scene/package.json'), 'utf8'));
if (loading?.version !== loadingManifest.version) {
  fail('Loading Scene lock metadata must match its independently versioned source manifest ' + loadingManifest.version);
}

// First-party packages are independently versioned. Verify every registry
// tarball has a real registry URL and integrity, but only pin the SDK package
// itself to the current published/candidate release phase below.
const firstPartyTarballs = Object.entries(packages).filter(([key, entry]) =>
  /^node_modules\/@inneranimalmedia\/[^/]+$/.test(key) && !entry?.link && typeof entry?.version === 'string'
);
for (const [key, entry] of firstPartyTarballs) {
  if (!String(entry.resolved || '').includes('registry.npmjs.org/') || !entry.integrity) {
    fail('Local Studio first-party tarball missing npm registry integrity: ' + key);
  }
}

const sdkPackageSuffix = 'node_modules/@inneranimalmedia/agentsam-sdk';
const sdkEntries = Object.entries(packages)
  .filter(([key]) => key === sdkPackageSuffix || key.endsWith('/' + sdkPackageSuffix));

if (sdkEntries.length === 0) {
  fail('Local Studio product lock is missing a verified npm SDK tarball');
}

for (const [key, sdk] of sdkEntries) {
  if (sdk?.version !== sdkRelease.version || sdk?.link) {
    fail('Local Studio must consume actual npm SDK tarball @' + sdkRelease.version + ' (' + sdkRelease.phase + ') at ' + key);
  }
  if (
    !String(sdk.resolved || '').includes('/agentsam-sdk-' + sdkRelease.version + '.tgz') ||
    !sdk.integrity
  ) {
    fail('Local Studio SDK lock entry is missing registry resolution/integrity metadata at ' + key);
  }
}

const lru = packages['node_modules/lru-cache'];
if (lru?.version !== '11.5.2') {
  fail('Expected lru-cache@11.5.2, found ' + String(lru?.version || '<missing>'));
}
if (!String(lru.resolved || '').includes('lru-cache-11.5.2.tgz') || !lru.integrity) {
  fail('lru-cache@11.5.2 is missing registry resolution/integrity metadata');
}

console.log(
  'ok Local Studio lock: ' + lockedVersion + ' (npm tarballs ' + publishedTarballVersion + ')' +
  ' · product workspaces aligned · SDK npm tarball ' + sdkRelease.version + ' (' + sdkRelease.phase + ') · canonical source links present · lru-cache@11.5.2'
);
