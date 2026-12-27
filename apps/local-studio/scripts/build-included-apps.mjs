#!/usr/bin/env node
/**
 * Build and stage every independently embedded app named in the desktop brand manifest.
 * Host-component screens are already compiled into Local Studio and do not need a
 * second standalone asset bundle. Other included apps declare how they are built
 * and where they are served from in their own agentsam.app.json:
 *
 *   "embed": {
 *     "stage": "cad-creator",            // served at /<stage>/, staged as frontend/public/<stage>
 *     "build": {
 *       "cwd": ".",                      // relative to the app directory
 *       "install": { "lockfile": "package-lock.json",
 *                    "check": ["node_modules/vite/package.json"],
 *                    "command": ["npm", "ci"] },
 *       "command": ["npm", "run", "build", "--", "--base={base}"],   // {base} = "/<stage>/"
 *       "output": "frontend/dist"        // relative to cwd
 *     }
 *   }
 *
 * Apps are discovered with listAppManifests() — the same discovery `agentsam app validate` uses.
 * To ship another independently embedded app with Local Studio: add its id to
 * `included_apps` and give it an `embed.build` block. Host-component-only apps
 * are bundled by the host screen module and need no separate embed build.
 *
 * Usage (from apps/local-studio):
 *   node scripts/build-included-apps.mjs                 refuse implicit all-product rebuild
 *   node scripts/build-included-apps.mjs --stage         copy frontend/public/<stage> into .output/public/<stage>
 *   node scripts/build-included-apps.mjs --dry-run       print the resolved plan, run nothing
 *   node scripts/build-included-apps.mjs --changed      build only stale/missing app bundles
 *   node scripts/build-included-apps.mjs --only <app-id> force-build that product
 *   node scripts/build-included-apps.mjs --all           force full product release
 *   node scripts/build-included-apps.mjs --manifest <path-to-desktop-manifest.json>
 */
import { createHash } from 'node:crypto';
import { constants, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { listAppManifests, isHostComponentOnlyApp } from '../../../packages/agentsam-desktop-shell/scripts/app-discovery.mjs';
import { cleanInstallEnvironment, ensureNpmDependencies, isCleanInstallRequested } from './npm-dependencies.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const LOCAL_STUDIO = path.resolve(HERE, '..');
export const REPO_ROOT = path.resolve(LOCAL_STUDIO, '../..');
export const DEFAULT_MANIFEST = path.join(
  REPO_ROOT,
  'packages/agentsam-desktop-shell/manifests/local-studio.json',
);
export const BUILD_CACHE_FILE = path.join(LOCAL_STUDIO, '.cache/included-apps.json');
const STAGE = /^[a-z0-9][a-z0-9-]*$/;
// App-owned standalone public pages can be mounted outside an authenticated app's
// asset namespace without creating a second copy of the source experience.
const PUBLIC_MOUNT = /^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/;
const RESERVED_PUBLIC_PREFIXES = new Set(['api', 'admin', 'auth', 'settings']);


function within(base, rel, label) {
  if (typeof rel !== 'string' || !rel || path.isAbsolute(rel)) {
    throw new Error(`${label} must be a relative path`);
  }
  const abs = path.resolve(base, rel);
  if (abs !== base && !abs.startsWith(base + path.sep)) {
    throw new Error(`${label} "${rel}" escapes its directory`);
  }
  return abs;
}

function argv(value, label) {
  if (!Array.isArray(value) || value.length === 0 || value.some((x) => typeof x !== 'string' || !x)) {
    throw new Error(`${label} must be a non-empty array of strings`);
  }
  return value;
}

/** Resolve included_apps into concrete build plans. Throws on anything ambiguous. */
export function planIncludedApps({
  repoRoot = REPO_ROOT,
  manifestPath = DEFAULT_MANIFEST,
  localStudio = path.join(repoRoot, 'apps/local-studio'),
} = {}) {
  if (!existsSync(manifestPath)) return { skipped: `no desktop manifest at ${manifestPath}`, plans: [] };
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const ids = Array.isArray(manifest.included_apps) ? manifest.included_apps : [];
  const byId = new Map(listAppManifests(repoRoot).map((app) => [app.id, app]));
  const modules = Array.isArray(manifest.included_modules) ? manifest.included_modules : [];
  const plans = [];
  const hostApps = [];
  const stages = new Map();
  const items = ids.map((id) => {
    const app = byId.get(id);
    if (!app) {
      throw new Error(
        `included_apps entry "${id}" matches no agentsam.app.json (known: ${[...byId.keys()].join(', ') || 'none'})`,
      );
    }
    return { ...app, type: 'app' };
  });
  // Build-time modules may be staged alongside apps, but never count as a
  // separate account installation, product identity or launcher entry.
  for (const ref of modules) {
    if (!ref || typeof ref.id !== 'string' || typeof ref.manifest !== 'string') {
      throw new Error('included_modules entries require id and manifest');
    }
    const file = within(repoRoot, ref.manifest, 'included_modules.manifest');
    if (!existsSync(file)) throw new Error(`included module manifest missing: ${ref.manifest}`);
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value.schema !== 'agentsam.package.v1' || value.kind !== 'module' || value.id !== ref.id) {
      throw new Error(`invalid included module identity: ${ref.manifest}`);
    }
    if (!ids.includes(value.owner_app_id) || ref.owner_app_id !== value.owner_app_id) {
      throw new Error(`included module has no installed owner APP: ${ref.id}`);
    }
    if (items.some((a) => a.id === ref.id)) throw new Error(`duplicate included module/app id: ${ref.id}`);
    items.push({ id: value.id, dir: path.dirname(file), manifest: value, type: 'module' });
  }
  for (const app of items) {
    const id = app.id;
    const embed = app.manifest.embed;
    if (!embed || !embed.build) {
      const screens = Array.isArray(app.manifest.screens) ? app.manifest.screens : [];
      const hostComponentOnly = app.type === 'app' && isHostComponentOnlyApp(app.manifest);
      if (hostComponentOnly) {
        hostApps.push({ id, kind: app.type, screens: screens.map((screen) => screen.id) });
        continue;
      }
      throw new Error(`app "${id}" is in included_apps but its agentsam.app.json declares no embed.build or host-component screen`);
    }
    if (!STAGE.test(embed.stage ?? '')) throw new Error(`app "${id}": embed.stage must match ${STAGE}`);
    if (stages.has(embed.stage)) {
      throw new Error(`apps "${stages.get(embed.stage)}" and "${id}" both declare embed.stage "${embed.stage}"`);
    }
    stages.set(embed.stage, id);
    const b = embed.build;
    const cwd = within(app.dir, b.cwd ?? '.', `app "${id}" embed.build.cwd`);
    const inputRefs = b.inputs ?? [];
    if (!Array.isArray(inputRefs) || inputRefs.some((input) => typeof input !== 'string' || !input)) {
      throw new Error(`app "${id}" embed.build.inputs must be an array of repository-relative paths`);
    }
    const inputs = inputRefs.map((input) => {
      const resolved = within(repoRoot, input, `app "${id}" embed.build.inputs`);
      if (!existsSync(resolved)) throw new Error(`app "${id}" build input does not exist: ${input}`);
      return resolved;
    });
    const base = `/${embed.stage}/`;
    plans.push({
      id,
      kind: app.type,
      sourceDir: app.dir,
      inputs,
      owner_app_id: app.type === 'module' ? app.manifest.owner_app_id : id,
      stage: embed.stage,
      base,
      cwd,
      install: b.install
        ? {
            lockfile: within(cwd, b.install.lockfile ?? 'package-lock.json', `app "${id}" embed.build.install.lockfile`),
            check: (b.install.check ?? []).map((f) => within(cwd, f, `app "${id}" embed.build.install.check`)),
            command: argv(b.install.command, `app "${id}" embed.build.install.command`),
          }
        : null,
      command: argv(b.command, `app "${id}" embed.build.command`).map((a) => a.replaceAll('{base}', base)),
      output: within(cwd, b.output, `app "${id}" embed.build.output`),
      index: b.index ? within(within(cwd, b.output, `app "${id}" embed.build.output`), b.index, `app "${id}" embed.build.index`) : null,
      scopeAssetUrls: b.scope_asset_urls === true,
      gzipOversizedWasm: b.gzip_oversized_wasm === true,
      publicDir: path.join(localStudio, 'frontend/public', embed.stage),
      stagedDir: path.join(localStudio, '.output/public', embed.stage),
      publicMounts: (embed.public_mounts ?? []).map((mount) => {
        if (!mount || typeof mount !== 'object' || typeof mount.from !== 'string' || typeof mount.to !== 'string' ||
            !PUBLIC_MOUNT.test(mount.from) || !PUBLIC_MOUNT.test(mount.to) ||
            RESERVED_PUBLIC_PREFIXES.has(mount.to.split('/')[0])) {
          throw new Error(`app "${id}" has invalid embed.public_mounts entry`);
        }
        return {
          from: within(path.join(localStudio, 'frontend/public', embed.stage), mount.from, `app "${id}" public mount source`),
          to: path.join(localStudio, '.output/public', mount.to),
          url: `/${mount.to}/`,
        };
      }),
    });
  }
  const publicMounts = new Set();
  for (const plan of plans) for (const mount of plan.publicMounts ?? []) {
    if ([...publicMounts].some((existing) => existing.startsWith(mount.url) || mount.url.startsWith(existing))) {
      throw new Error(`public mount "${mount.url}" overlaps another app's mount`);
    }
    if (stages.has(mount.url.split('/')[1])) throw new Error(`public mount "${mount.url}" overlaps an app's stage`);
    publicMounts.add(mount.url);
  }
  return { skipped: null, plans, hostApps };
}

const BUILD_IGNORED_DIRS = new Set([
  'node_modules', '.git', '.cache', '.agentsam', '.output', 'dist', 'coverage',
  '.turbo', '.next', '.nuxt', 'target',
]);

function isWithinRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function readJson(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
}

function sourceFiles(directory) {
  const files = [];
  if (!existsSync(directory)) return files;
  const visit = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isSymbolicLink()) continue;
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!BUILD_IGNORED_DIRS.has(entry.name)) visit(file);
      } else if (entry.isFile() && entry.name !== '.DS_Store' && !entry.name.endsWith('.log')) {
        files.push(file);
      }
    }
  };
  visit(directory);
  return files;
}

function packageJsonFiles(directory) {
  return sourceFiles(directory).filter((file) => path.basename(file) === 'package.json');
}

function workspacePackages(repoRoot) {
  const lock = readJson(path.join(repoRoot, 'package-lock.json'));
  const packages = new Map();
  for (const [relative, entry] of Object.entries(lock?.packages ?? {})) {
    if (!relative || relative.startsWith('node_modules/') || !entry?.name) continue;
    const directory = path.resolve(repoRoot, relative);
    if (isWithinRoot(repoRoot, directory) && existsSync(path.join(directory, 'package.json'))) {
      packages.set(entry.name, directory);
    }
  }
  return packages;
}

function npmPrefixTargets(script) {
  const targets = [];
  const pattern = /\bnpm(?:\.cmd)?\s+--prefix\s+(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/g;
  for (const match of String(script).matchAll(pattern)) targets.push(match[1] ?? match[2] ?? match[3]);
  return targets;
}

/** Include the app plus every local workspace package its manifests/build scripts consume. */
export function collectBuildInputRoots(sourceDir, repoRoot = REPO_ROOT) {
  const workspaceMap = workspacePackages(repoRoot);
  const queue = [sourceDir];
  const roots = new Set();
  while (queue.length) {
    const directory = path.resolve(queue.shift());
    if (roots.has(directory) || !isWithinRoot(repoRoot, directory) || !existsSync(directory)) continue;
    roots.add(directory);
    for (const packageFile of packageJsonFiles(directory)) {
      const packageDir = path.dirname(packageFile);
      const manifest = readJson(packageFile);
      if (!manifest) continue;
      for (const [name, spec] of Object.entries({
        ...(manifest.dependencies ?? {}),
        ...(manifest.devDependencies ?? {}),
        ...(manifest.optionalDependencies ?? {}),
      })) {
        const workspace = workspaceMap.get(name);
        if (workspace && !roots.has(workspace)) queue.push(workspace);
        if (typeof spec === 'string' && spec.startsWith('file:')) {
          const local = path.resolve(packageDir, spec.slice(5));
          if (isWithinRoot(repoRoot, local) && existsSync(path.join(local, 'package.json')) && !roots.has(local)) queue.push(local);
        }
      }
      for (const script of Object.values(manifest.scripts ?? {})) {
        for (const prefix of npmPrefixTargets(script)) {
          const local = path.resolve(packageDir, prefix);
          if (isWithinRoot(repoRoot, local) && existsSync(path.join(local, 'package.json')) && !roots.has(local)) queue.push(local);
        }
      }
    }
  }
  return [...roots].sort();
}

/** Fingerprint only app-owned source and its declared local workspace dependencies. */
export function computeBuildFingerprint(plan, { repoRoot = REPO_ROOT } = {}) {
  const hash = createHash('sha256');
  const roots = new Set(collectBuildInputRoots(plan.sourceDir ?? plan.cwd, repoRoot));
  const declaredFiles = new Set();
  for (const input of plan.inputs ?? []) {
    if (!existsSync(input)) throw new Error(`declared build input missing for ${plan.id}: ${input}`);
    if (statSync(input).isDirectory()) {
      for (const root of collectBuildInputRoots(input, repoRoot)) roots.add(root);
    } else if (statSync(input).isFile()) {
      declaredFiles.add(input);
    } else {
      throw new Error(`declared build input is not a file or directory for ${plan.id}: ${input}`);
    }
  }
  const orderedRoots = [...roots].sort();
  const rootLockfile = path.join(repoRoot, 'package-lock.json');
  const sourceDir = plan.sourceDir ?? plan.cwd;
  const hasWorkspaceInputs = orderedRoots.some((root) => root !== sourceDir && !root.startsWith(path.join(sourceDir, path.sep))) ||
    [...declaredFiles].some((file) => !isWithinRoot(sourceDir, file));
  const files = new Set(declaredFiles);
  for (const root of orderedRoots) for (const file of sourceFiles(root)) files.add(file);
  if (hasWorkspaceInputs && existsSync(rootLockfile)) {
    files.add(rootLockfile);
    const rootPackage = path.join(repoRoot, 'package.json');
    if (existsSync(rootPackage)) files.add(rootPackage);
  }
  if (plan.install?.lockfile && existsSync(plan.install.lockfile)) files.add(plan.install.lockfile);

  hash.update(JSON.stringify({
    id: plan.id, stage: plan.stage, base: plan.base, command: plan.command,
    output: path.relative(plan.cwd, plan.output), scopeAssetUrls: plan.scopeAssetUrls,
    gzipOversizedWasm: plan.gzipOversizedWasm, publicMounts: plan.publicMounts,
    inputs: (plan.inputs ?? []).map((input) => path.relative(repoRoot, input)).sort(),
    node: process.version, platform: process.platform, arch: process.arch,
    roots: orderedRoots.map((root) => path.relative(repoRoot, root)),
  }));
  for (const file of [...files].sort()) {
    hash.update('\0').update(path.relative(repoRoot, file).split(path.sep).join('/')).update('\0');
    hash.update(readFileSync(file));
  }
  return `sha256:${hash.digest('hex')}`;
}

export function readBuildCache(cacheFile = BUILD_CACHE_FILE) {
  const cache = readJson(cacheFile);
  return cache?.version === 1 && cache.apps && typeof cache.apps === 'object'
    ? cache
    : { version: 1, apps: {} };
}

export function isBuildCacheCurrent(plan, cache, { repoRoot = REPO_ROOT } = {}) {
  const fingerprint = computeBuildFingerprint(plan, { repoRoot });
  const outputExists = existsSync(plan.publicDir) && readdirSync(plan.publicDir).length > 0;
  return {
    current: outputExists && cache?.apps?.[plan.id]?.fingerprint === fingerprint,
    fingerprint,
    outputExists,
    reason: !outputExists ? 'built app assets are missing' : cache?.apps?.[plan.id]?.fingerprint !== fingerprint ? 'app source or local dependency changed' : 'fingerprint unchanged',
  };
}

function writeBuildCache(cache, cacheFile = BUILD_CACHE_FILE) {
  mkdirSync(path.dirname(cacheFile), { recursive: true });
  writeFileSync(cacheFile, JSON.stringify(cache, null, 2) + '\n');
}

function childEnv() {
  return cleanInstallEnvironment(process.env);
}

function run(command, cwd) {
  execFileSync(command[0], command.slice(1), { cwd, stdio: 'inherit', env: childEnv() });
}

function build(plan, cache, cacheFile = BUILD_CACHE_FILE) {
  if (plan.install) {
    if (/^npm(?:\.cmd)?$/i.test(path.basename(plan.install.command[0])) && plan.install.command[1] === 'ci') {
      ensureNpmDependencies({
        cwd: plan.cwd,
        lockfile: plan.install.lockfile,
        requiredPaths: plan.install.check,
        installCommand: plan.install.command,
        forceClean: isCleanInstallRequested(process.env),
        label: `${plan.id} dependencies`,
      });
    } else {
      // Product-owned installers (e.g. Ecommerce's two-lockfile installer) own
      // their own cache policy and remain independently executable.
      run(plan.install.command, plan.cwd);
    }
  }
  console.log(`[included-apps] ${plan.id}: building (${plan.command.join(' ')})`);
  run(plan.command, plan.cwd);
  if (!existsSync(plan.output)) throw new Error(`build produced no output at ${plan.output}`);
  rmSync(plan.publicDir, { recursive: true, force: true });
  mkdirSync(plan.publicDir, { recursive: true });
  cpSync(plan.output, plan.publicDir, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (source) => path.basename(source) !== ".gitignore" });
  if (plan.index) {
    if (!existsSync(plan.index)) throw new Error(`app "${plan.id}" declared missing built index ${plan.index}`);
    let html = readFileSync(plan.index, 'utf8');
    if (plan.scopeAssetUrls) {
      // Scope static resources for an embedded SPA without rewriting its API endpoints.
      html = html.replace(/(\b(?:href|src)=["'])\/(?!\/)/g, `$1${plan.base}`);
    }
    writeFileSync(path.join(plan.publicDir, 'index.html'), html);
  }
  cache.apps[plan.id] = {
    fingerprint: computeBuildFingerprint(plan),
    builtAt: new Date().toISOString(),
    output: path.relative(LOCAL_STUDIO, plan.publicDir).split(path.sep).join('/'),
  };
  writeBuildCache(cache, cacheFile);
}
function stage(plan) {
  if (!existsSync(plan.publicDir)) {
    throw new Error(`${plan.publicDir} is missing — run without --stage first`);
  }
  // A stage is an owned app release, not an overlay; removed assets must not survive.
  rmSync(plan.stagedDir, { recursive: true, force: true });
  mkdirSync(path.dirname(plan.stagedDir), { recursive: true });
  cpSync(plan.publicDir, plan.stagedDir, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (source) => path.basename(source) !== ".gitignore" });
  for (const mount of plan.publicMounts ?? []) {
    if (!existsSync(mount.from) || !statSync(mount.from).isDirectory()) {
      throw new Error(`${plan.id} public experience missing: ${mount.from}`);
    }
    rmSync(mount.to, { recursive: true, force: true });
    mkdirSync(path.dirname(mount.to), { recursive: true });
    cpSync(mount.from, mount.to, { recursive: true, mode: constants.COPYFILE_FICLONE, filter: (source) => path.basename(source) !== ".gitignore" });
    console.log(`[included-apps] ${plan.id}: public experience -> ${mount.url}`);
  }
  if (plan.gzipOversizedWasm) {
    const assetDir = path.join(plan.stagedDir, 'assets');
    if (!existsSync(assetDir)) throw new Error(`${plan.id} requested WASM compression without an assets folder`);
    let compressedCount = 0;
    for (const entry of readdirSync(assetDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.wasm')) continue;
      const asset = path.join(assetDir, entry.name);
      if (statSync(asset).size <= 25 * 1024 * 1024) continue;
      const packed = gzipSync(readFileSync(asset), { level: 9 });
      if (packed.length > 25 * 1024 * 1024) throw new Error(`${plan.id} compressed WASM exceeds Cloudflare asset limit: ${entry.name}`);
      writeFileSync(`${asset}.gz`, packed);
      rmSync(asset);
      compressedCount += 1;
      console.log(`[included-apps] ${plan.id}: compressed ${entry.name} for Worker asset delivery`);
    }
    if (compressedCount === 0) console.log(`[included-apps] ${plan.id}: no oversized WASM assets to compress`);
  }
}

function main() {
  const { values: flags } = parseArgs({
    args: process.argv.slice(2),
    options: {
      stage: { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      changed: { type: 'boolean', default: false },
      manifest: { type: 'string' },
      only: { type: 'string' },
      all: { type: 'boolean', default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  let result;
  try {
    result = planIncludedApps({ manifestPath: flags.manifest ? path.resolve(flags.manifest) : DEFAULT_MANIFEST });
  } catch (err) {
    console.error(`[included-apps] ERROR: ${err.message}`);
    process.exit(1);
  }
  if (result.skipped) {
    console.log(`[included-apps] ${result.skipped} — skipping`);
    return;
  }
  if (result.plans.length === 0) {
    for (const app of result.hostApps ?? []) {
      console.log(`[included-apps] ${app.id}: host-component screen bundled with Local Studio — no separate asset build`);
    }
    console.log(result.hostApps?.length
      ? '[included-apps] host-bundled apps only — no separate embed assets to build'
      : '[included-apps] none declared — host Local Studio only');
    return;
  }
  if (flags.only && !result.plans.some((plan) => plan.id === flags.only)) {
    if (result.hostApps?.some((app) => app.id === flags.only)) return;
    console.error(`[included-apps] ERROR: included app "${flags.only}" is not registered for a separate embed build`);
    process.exit(1);
  }
  if ((flags.only && flags.all) || (flags.only && flags.changed) || (flags.all && flags.changed)) {
    console.error('[included-apps] ERROR: --only, --changed and --all are mutually exclusive');
    process.exit(1);
  }
  if (flags.stage && flags.changed) {
    console.error('[included-apps] ERROR: --stage stages all existing bundles; do not combine it with --changed');
    process.exit(1);
  }
  // Local and CI releases build only missing or changed embedded app assets.
  // `--all` remains the explicit force-rebuild for a complete product release.
  if (!flags.stage && !flags['dry-run'] && !flags.only && !flags.all && !flags.changed) {
    console.error('[included-apps] Refusing an implicit all-product rebuild. Pass --changed, --only <app-id>, or --all for a forced full release.');
    process.exit(1);
  }
  const selected = flags.only
    ? result.plans.filter((plan) => plan.id === flags.only || plan.kind === 'module' && plan.owner_app_id === flags.only)
    : result.plans;
  const cache = readBuildCache();
  const decisions = selected.map((plan) => ({ plan, ...isBuildCacheCurrent(plan, cache) }));
  if (flags['dry-run']) {
    const output = flags.changed
      ? decisions.map(({ plan, current, fingerprint, reason }) => ({ id: plan.id, build: !current, fingerprint, reason, stage: plan.stage }))
      : selected;
    console.log(JSON.stringify(output, null, 2));
    return;
  }
  for (const app of result.hostApps ?? []) {
    console.log(`[included-apps] ${app.id}: host-component screen bundled with Local Studio — no separate asset build`);
  }
  for (const decision of decisions) {
    const { plan } = decision;
    try {
      if (flags.stage) {
        stage(plan);
      } else if (flags.changed && decision.current) {
        console.log(`[included-apps] ${plan.id}: unchanged — reusing ${decision.reason}`);
        continue;
      } else {
        build(plan, cache);
      }
      console.log(`[included-apps] ${plan.id}: ${flags.stage ? 'staged' : 'built'} -> /${plan.stage}/`);
    } catch (err) {
      console.error(`[included-apps] ERROR (${plan.id}): ${err.message}`);
      process.exit(1);
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
