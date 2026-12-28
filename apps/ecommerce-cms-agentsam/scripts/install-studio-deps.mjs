#!/usr/bin/env node
/**
 * Product-owned dependency installs for Local Studio release staging.
 *
 * This installer remains inside the Ecommerce package so the app can still be
 * installed and built independently of the SDK checkout. CI always performs
 * clean lockfile installs; local Studio builds reuse only verified trees.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const APP = path.resolve(HERE, '..');
const NPM_CI_ARGS = [
  'ci', '--ignore-scripts', '--no-audit', '--no-fund',
  '--prefer-offline', '--fetch-retries=4', '--fetch-timeout=120000',
];

export function cleanInstallEnvironment(source = process.env) {
  const result = { ...source };
  for (const key of Object.keys(result)) {
    if (key.toLowerCase() === 'npm_config_allow_scripts') delete result[key];
  }
  return result;
}

function installFingerprint(cwd, npmVersion) {
  const lockfile = path.join(cwd, 'package-lock.json');
  if (!existsSync(lockfile)) throw new Error(`Required Ecommerce lockfile missing: ${lockfile}`);
  const hash = createHash('sha256').update(readFileSync(lockfile));
  const lock = JSON.parse(readFileSync(lockfile, 'utf8'));
  const manifests = new Set([path.join(cwd, 'package.json'), path.join(cwd, '.npmrc')]);
  for (const relative of Object.keys(lock.packages ?? {})) {
    if (!relative || relative.startsWith('node_modules/')) continue;
    const manifest = path.join(path.resolve(cwd, relative), 'package.json');
    if (existsSync(manifest)) manifests.add(manifest);
  }
  for (const manifest of [...manifests].filter(existsSync).sort()) {
    hash.update('\0').update(path.relative(cwd, manifest)).update('\0').update(readFileSync(manifest));
  }
  return hash.update('\0').update(process.version).update('\0').update(npmVersion)
    .update('\0').update(process.platform).update('\0').update(process.arch).digest('hex');
}

function installedTreeMatches(cwd, requiredPaths) {
  const lockfile = path.join(cwd, 'package-lock.json');
  const hiddenPath = path.join(cwd, 'node_modules', '.package-lock.json');
  if (!existsSync(hiddenPath) || requiredPaths.some((entry) => !existsSync(path.join(cwd, entry)))) return false;
  let expected;
  let installed;
  try {
    expected = JSON.parse(readFileSync(lockfile, 'utf8'));
    installed = JSON.parse(readFileSync(hiddenPath, 'utf8'));
  } catch {
    return false;
  }
  if (!expected.packages || !installed.packages || expected.lockfileVersion !== installed.lockfileVersion) return false;
  for (const [relative, actual] of Object.entries(installed.packages)) {
    if (!relative) continue;
    const locked = expected.packages[relative];
    if (!locked) return false;
    for (const field of ['version', 'resolved', 'integrity']) {
      if (locked[field] && actual[field] && locked[field] !== actual[field]) return false;
      if (field === 'version' && locked[field] && !actual[field]) return false;
    }
  }
  // npm ci is authoritative for optional, peer, and platform-specific omissions.
  // Verify the installed subset against the lock and the build-critical paths above.
  return true;
}

/**
 * A symlinked node_modules is another tree (e.g. the monorepo root), never
 * this package's verified install. Unlink the symlink itself before any
 * reuse check or npm ci: npm ci through the symlink empties its target,
 * which deleted the root workspace react/@types/react tree in CI and broke
 * the analytics-ui build with TS2307.
 */
export function unlinkSymlinkedNodeModules(cwd, log = console.log) {
  const nodeModules = path.join(cwd, 'node_modules');
  let stat;
  try { stat = lstatSync(nodeModules); } catch { return false; }
  if (!stat.isSymbolicLink()) return false;
  rmSync(nodeModules, { force: true });
  log(`[ecommerce-deps] removed symlinked node_modules at ${nodeModules}; installing an isolated tree`);
  return true;
}

function ensurePackageInstall({ cwd, requiredPaths, npm, npmVersion, environment, forceClean, run, label, log }) {
  unlinkSymlinkedNodeModules(cwd, log);
  const fingerprint = installFingerprint(cwd, npmVersion);
  const markerPath = path.join(cwd, 'node_modules', '.agentsam-install.json');
  let marker = null;
  try { marker = JSON.parse(readFileSync(markerPath, 'utf8')); } catch { /* no reusable marker */ }
  const treeMatches = installedTreeMatches(cwd, requiredPaths);
  // Only reuse a clean CI install inside the same source-build invocation.
  // The coordinator generates a fresh UUID per build; an arbitrary existing
  // or cached node_modules tree can never satisfy a new clean build.
  const runId = /^[0-9a-f-]{36}$/i.test(environment.AGENTSAM_INSTALL_RUN_ID || '') ? environment.AGENTSAM_INSTALL_RUN_ID : null;
  const sameCleanRun = forceClean && runId && marker?.cleanRunId === runId && marker.adopted === false;
  if ((!forceClean || sameCleanRun) && marker?.version === 1 && marker.fingerprint === fingerprint && treeMatches) {
    log(`[ecommerce-deps] ${label}: reusing verified node_modules`);
    return { installed: false, reused: true };
  }
  if (!forceClean && !marker && treeMatches) {
    mkdirSync(path.dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, JSON.stringify({ version: 1, fingerprint, nodeVersion: process.version, npmVersion, adopted: true }, null, 2) + '\n');
    log(`[ecommerce-deps] ${label}: existing npm tree matches lockfile; reusing it`);
    return { installed: false, reused: true, adopted: true };
  }
  log(`[ecommerce-deps] ${label}: clean npm ci${forceClean ? ' (CI)' : ' (lockfile/tree changed)'}`);
  run(npm, NPM_CI_ARGS, { cwd, stdio: 'inherit', env: environment });
  if (!installedTreeMatches(cwd, requiredPaths)) throw new Error(`Ecommerce npm install did not verify: ${label}`);
  mkdirSync(path.dirname(markerPath), { recursive: true });
  writeFileSync(markerPath, JSON.stringify({ version: 1, fingerprint, nodeVersion: process.version, npmVersion, adopted: false, cleanRunId: forceClean ? runId : null }, null, 2) + '\n');
  return { installed: true, reused: false };
}

// Only the hosted, checked-out SDK build may select unpublished workspace
// sources. Standalone app installs keep using their ordinary registry lockfile.
// Overlay named package links after the lockfile install, never the whole tree.
const HOSTED_SOURCE_PACKAGES = Object.freeze([
  ['@inneranimalmedia/agentsam-provider-completeful', 'packages/providers/completeful'],
  ['@inneranimalmedia/agentsam-cms', 'packages/agentsam-cms'],
  ['@inneranimalmedia/agentsam-merch', 'packages/agentsam-merch'],
]);
export function checkoutSourcePackages(appDirectory) {
  const root = path.resolve(appDirectory, '../..');
  if (path.resolve(appDirectory) !== path.join(root, 'apps', 'ecommerce-cms-agentsam')) return null;
  try {
    if (JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).name !== '@inneranimalmedia/agentsam-sdk') return null;
  } catch { return null; }
  const sources = HOSTED_SOURCE_PACKAGES.map(([name, relative]) => {
    const source = path.join(root, relative);
    if (JSON.parse(readFileSync(path.join(source, 'package.json'), 'utf8')).name !== name) throw new Error('Unexpected hosted source package: ' + name);
    return {name, source};
  });
  return { root, sources };
}

export function linkHostedSourcePackages(appDirectory, checkout, log = console.log) {
  for (const {name, source} of checkout.sources) {
    const target = path.join(appDirectory, 'node_modules', name);
    let existing;
    try { existing = lstatSync(target); } catch {}
    if (existing?.isSymbolicLink() && existsSync(target) && realpathSync(target) === realpathSync(source)) continue;
    if (existing) rmSync(target, { recursive: true, force: true });
    mkdirSync(path.dirname(target), { recursive: true });
    symlinkSync(source, target, 'junction');
    log('[ecommerce-deps] hosted checkout source: ' + name);
  }
}

export function installStudioDependencies({
  appDirectory = APP,
  environment = process.env,
  run = execFileSync,
  npmVersion,
  forceClean,
  log = console.log,
} = {}) {
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const env = cleanInstallEnvironment(environment);
  const version = npmVersion ?? run(npm, ['--version'], { cwd: appDirectory, encoding: 'utf8', env }).trim();
  const clean = forceClean ?? (environment.CI === 'true' || environment.AGENTSAM_CLEAN_INSTALL === '1');
  const targets = [
    { cwd: appDirectory, label: 'Ecommerce app', requiredPaths: ['node_modules/esbuild/package.json'] },
    { cwd: path.join(appDirectory, 'frontend'), label: 'Ecommerce frontend', requiredPaths: ['node_modules/vite/package.json', 'node_modules/react/package.json'] },
  ];
  const results = targets.map((target) => ensurePackageInstall({ ...target, npm, npmVersion: version, environment: env, forceClean: clean, run, log }));
  const checkout = checkoutSourcePackages(appDirectory);
  if (checkout) {
    // The native typed provider entrypoint requires its checked-out build.
    run(npm, ['run', 'build', '--workspace', '@inneranimalmedia/agentsam-provider-completeful'], {
      cwd: checkout.root, stdio: 'inherit', env,
    });
    linkHostedSourcePackages(appDirectory, checkout, log);
  }
  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  installStudioDependencies();
}
