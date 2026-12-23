#!/usr/bin/env node
/**
 * Lockfile-aware npm dependency reuse for local source builds.
 * CI remains a clean `npm ci`; local builds reuse only a tree proven to match
 * its lockfile, Node/npm versions, and required package sentinels.
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const DEFAULT_CI_ARGS = [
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

export function isCleanInstallRequested(environment = process.env) {
  return environment.CI === 'true' || environment.AGENTSAM_CLEAN_INSTALL === '1';
}

function resolveLockfile(cwd, lockfile) {
  const resolved = path.isAbsolute(lockfile) ? lockfile : path.resolve(cwd, lockfile);
  if (!existsSync(resolved)) throw new Error(`Required npm lockfile missing: ${resolved}`);
  return resolved;
}

export function npmInstallFingerprint({ cwd, lockfile = 'package-lock.json', nodeVersion = process.version, npmVersion }) {
  const resolvedLockfile = resolveLockfile(cwd, lockfile);
  const hash = createHash('sha256');
  hash.update(readFileSync(resolvedLockfile));
  const lock = JSON.parse(readFileSync(resolvedLockfile, 'utf8'));
  const manifests = new Set([path.join(cwd, 'package.json'), path.join(cwd, '.npmrc')]);
  for (const relative of Object.keys(lock.packages ?? {})) {
    if (!relative || relative.startsWith('node_modules/')) continue;
    const manifest = path.join(path.resolve(cwd, relative), 'package.json');
    if (existsSync(manifest)) manifests.add(manifest);
  }
  for (const manifest of [...manifests].filter(existsSync).sort()) {
    hash.update('\0').update(path.relative(cwd, manifest)).update('\0').update(readFileSync(manifest));
  }
  hash.update('\0').update(nodeVersion).update('\0').update(npmVersion ?? 'unknown');
  hash.update('\0').update(process.platform).update('\0').update(process.arch);
  return `sha256:${hash.digest('hex')}`;
}

function requiredPathsExist(cwd, requiredPaths) {
  return requiredPaths.every((entry) => existsSync(path.isAbsolute(entry) ? entry : path.resolve(cwd, entry)));
}

/**
 * npm's hidden lockfile is a compact record of the installed tree. Verify that
 * every installed entry matches the project lock and that build-critical paths
 * exist. npm itself decides which optional, peer, and platform-specific entries
 * are installed by a successful npm ci.
 */
export function hiddenLockfileMatches({ cwd, lockfile = 'package-lock.json', requiredPaths = [] }) {
  const resolvedLockfile = resolveLockfile(cwd, lockfile);
  const hiddenPath = path.join(cwd, 'node_modules', '.package-lock.json');
  if (!existsSync(hiddenPath) || !requiredPathsExist(cwd, requiredPaths)) return false;

  let expected;
  let installed;
  try {
    expected = JSON.parse(readFileSync(resolvedLockfile, 'utf8'));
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
  log(`[deps] removed symlinked node_modules at ${nodeModules}; installing an isolated tree`);
  return true;
}

function readInstallMarker(markerPath) {
  try {
    return JSON.parse(readFileSync(markerPath, 'utf8'));
  } catch {
    return null;
  }
}

function withOfflineRetryArgs(command) {
  const [program, ...originalArgs] = command;
  const args = [...originalArgs];
  if (!/^npm(?:\.cmd)?$/i.test(path.basename(program)) || args[0] !== 'ci') return [program, args];
  for (const flag of ['--prefer-offline', '--fetch-retries=4', '--fetch-timeout=120000']) {
    if (!args.includes(flag)) args.push(flag);
  }
  return [program, args];
}

export function ensureNpmDependencies({
  cwd,
  lockfile = 'package-lock.json',
  requiredPaths = ['node_modules/.package-lock.json'],
  installCommand = ['npm', ...DEFAULT_CI_ARGS],
  environment = process.env,
  forceClean,
  npmVersion,
  run = execFileSync,
  label = 'dependencies',
  log = console.log,
} = {}) {
  if (!cwd) throw new Error('ensureNpmDependencies requires cwd');
  unlinkSymlinkedNodeModules(cwd, log);
  const env = cleanInstallEnvironment(environment);
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const version = npmVersion ?? run(npm, ['--version'], { cwd, encoding: 'utf8', env }).trim();
  const fingerprint = npmInstallFingerprint({ cwd, lockfile, nodeVersion: process.version, npmVersion: version });
  const markerPath = path.join(cwd, 'node_modules', '.agentsam-install.json');
  const marker = readInstallMarker(markerPath);
  const clean = forceClean ?? isCleanInstallRequested(environment);
  const sentinelsPresent = requiredPathsExist(cwd, requiredPaths);
  const treeMatches = sentinelsPresent && hiddenLockfileMatches({ cwd, lockfile, requiredPaths });

  if (!clean && marker?.version === 1 && marker.fingerprint === fingerprint && treeMatches) {
    log(`[deps] ${label}: reusing verified node_modules`);
    return { installed: false, reused: true, fingerprint };
  }

  // Adopt a pre-existing npm ci tree once, without forcing a redundant reinstall.
  if (!clean && !marker && treeMatches) {
    mkdirSync(path.dirname(markerPath), { recursive: true });
    writeFileSync(markerPath, JSON.stringify({
      version: 1, fingerprint, lockfile: path.relative(cwd, resolveLockfile(cwd, lockfile)),
      nodeVersion: process.version, npmVersion: version, adopted: true,
    }, null, 2) + '\n');
    log(`[deps] ${label}: existing npm tree matches lockfile; reusing it`);
    return { installed: false, reused: true, adopted: true, fingerprint };
  }

  const [program, args] = withOfflineRetryArgs(installCommand);
  const reason = clean ? 'clean CI install requested' : marker ? 'lockfile or installed tree changed' : 'no verifiable install cache';
  log(`[deps] ${label}: npm ci (${reason})`);
  run(program, args, { cwd, stdio: 'inherit', env });
  if (!requiredPathsExist(cwd, requiredPaths) || !hiddenLockfileMatches({ cwd, lockfile, requiredPaths })) {
    throw new Error(`npm install completed but the installed tree did not verify for ${label}`);
  }
  mkdirSync(path.dirname(markerPath), { recursive: true });
  writeFileSync(markerPath, JSON.stringify({
    version: 1, fingerprint, lockfile: path.relative(cwd, resolveLockfile(cwd, lockfile)),
    nodeVersion: process.version, npmVersion: version, adopted: false,
  }, null, 2) + '\n');
  return { installed: true, reused: false, fingerprint };
}
