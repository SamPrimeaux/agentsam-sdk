#!/usr/bin/env node
/**
 * Build the compiled (dist/) output of the workspace packages the CLI imports.
 *
 * Why this exists: `packages/*\/dist/` is gitignored, so a fresh clone, a new
 * worktree or a CI checkout has the source but not the compiled output, and
 * the CLI crashed on its first import (ERR_MODULE_NOT_FOUND .../dist/run.js).
 *
 * The package set is derived, not listed: every root dependency that resolves
 * to a workspace package whose entry points into dist/ and which declares a
 * build script, plus those packages' own workspace dependencies, built
 * dependencies-first. A package is rebuilt only when its dist is missing or
 * older than its sources.
 *
 * Used by `npm install` (the `prepare` script), by `bin/agentsam` inside a git
 * checkout, and directly: `node scripts/ensure-workspace-builds.mjs [--check]`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE_DIRS = ['src', 'scripts', 'tsconfig.json', 'tsconfig.build.json', 'package.json'];
const IGNORED = new Set(['node_modules', 'dist', '.dist-staging', '.dist-previous']);

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

function workspaceIndex() {
  const rootPackage = readJson(path.join(ROOT, 'package.json'));
  const byName = new Map();
  for (const entry of rootPackage.workspaces || []) {
    const dir = path.join(ROOT, entry);
    const manifest = path.join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = readJson(manifest);
    byName.set(pkg.name, { dir, pkg, rel: entry });
  }
  return { rootPackage, byName };
}

function entryPointsIntoDist(pkg) {
  return JSON.stringify([pkg.main, pkg.module, pkg.exports, pkg.bin]).includes('dist/');
}

function dependencyNames(pkg) {
  return Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.peerDependencies });
}

/** Dependencies-first list of workspace packages that need compiled output. */
export function requiredBuilds() {
  const { rootPackage, byName } = workspaceIndex();
  const ordered = [];
  const seen = new Set();
  const visit = (name) => {
    const workspace = byName.get(name);
    if (!workspace || seen.has(name)) return;
    seen.add(name);
    for (const dependency of dependencyNames(workspace.pkg)) visit(dependency);
    if (entryPointsIntoDist(workspace.pkg) && workspace.pkg.scripts?.build) ordered.push({ name, ...workspace });
  };
  for (const name of dependencyNames(rootPackage)) visit(name);
  return ordered;
}

function newestMtime(target) {
  if (!existsSync(target)) return 0;
  const stat = statSync(target);
  if (!stat.isDirectory()) return stat.mtimeMs;
  let newest = stat.mtimeMs;
  for (const name of readdirSync(target)) {
    if (IGNORED.has(name)) continue;
    newest = Math.max(newest, newestMtime(path.join(target, name)));
  }
  return newest;
}

function distIsCurrent(workspace) {
  const marker = path.join(workspace.dir, 'dist', 'index.js');
  if (!existsSync(marker)) return false;
  const built = statSync(marker).mtimeMs;
  return SOURCE_DIRS.every((entry) => newestMtime(path.join(workspace.dir, entry)) <= built);
}

/** Returns { built: string[], current: string[] }; throws a readable Error on build failure. */
export function ensureWorkspaceBuilds({ check = false, log = () => {} } = {}) {
  const built = [];
  const current = [];
  for (const workspace of requiredBuilds()) {
    if (distIsCurrent(workspace)) {
      current.push(workspace.name);
      continue;
    }
    if (check) {
      built.push(workspace.name);
      continue;
    }
    log(`building ${workspace.name} ...`);
    const result = spawnSync('npm', ['--prefix', workspace.dir, 'run', 'build', '--silent'], {
      cwd: ROOT,
      encoding: 'utf8',
      shell: process.platform === 'win32',
    });
    if (result.status !== 0) {
      const detail = `${result.stdout || ''}${result.stderr || ''}`.trim().split('\n').slice(-12).join('\n');
      throw new Error(`Could not build ${workspace.name} (${workspace.rel}).\n${detail}`);
    }
    built.push(workspace.name);
  }
  return { built, current };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  try {
    const { built, current } = ensureWorkspaceBuilds({ check, log: (line) => console.error(`agentsam: ${line}`) });
    if (check) {
      if (built.length) {
        console.error(`agentsam: stale or missing builds: ${built.join(', ')}\n  fix: node scripts/ensure-workspace-builds.mjs`);
        process.exit(1);
      }
      console.log(`workspace builds current (${current.length})`);
    } else if (built.length) {
      console.error(`agentsam: built ${built.length} workspace package(s): ${built.join(', ')}`);
    }
  } catch (error) {
    // `prepare` must not wedge an install where build tooling is intentionally absent
    // (for example `npm ci --omit=dev`); the CLI entry reports a clear error instead.
    const optional = process.env.npm_lifecycle_event === 'prepare';
    console.error(`agentsam: ${error.message}\n  fix: npm ci && node scripts/ensure-workspace-builds.mjs`);
    process.exit(optional ? 0 : 1);
  }
}
