#!/usr/bin/env node
/** Publish only explicitly selected packages or packages with proven source changes. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildPublishPlan, collectPackageManifests, verifyPackage } from '../src/commands/package.js';
import { assertRequestedCandidates, queryRegistryVersions } from './ci/release-input.mjs';

const require = createRequire(import.meta.url);
const semver = require('semver');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const mode = argv.shift() || '--plan';
if (!['--plan', '--preflight', '--publish', '--publish-local'].includes(mode)) {
  throw new Error('expected --plan, --preflight, --publish or --publish-local');
}

const selectedNames = [];
const requiredNames = [];
let confirmation = null;
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index];
  if (arg === '--package') {
    const name = argv[index + 1];
    if (!name || name.startsWith('--')) throw new Error('--package requires an @inneranimalmedia package name');
    selectedNames.push(name);
    index += 1;
  } else if (arg.startsWith('--package=')) {
    selectedNames.push(arg.slice('--package='.length));
  } else if (arg === '--require-package') {
    const name = argv[index + 1];
    if (!name || name.startsWith('--')) throw new Error('--require-package requires an @inneranimalmedia package name');
    requiredNames.push(name);
    index += 1;
  } else if (arg.startsWith('--require-package=')) {
    requiredNames.push(arg.slice('--require-package='.length));
  } else if (arg.startsWith('--confirm=')) {
    confirmation = arg.slice('--confirm='.length);
  } else {
    throw new Error(`unknown release option: ${arg}`);
  }
}
if (new Set(selectedNames).size !== selectedNames.length) throw new Error('duplicate_package_selection');
if (new Set(requiredNames).size !== requiredNames.length) throw new Error('duplicate_required_package');

const localPublish = mode === '--publish-local';
if (localPublish && (process.env.CI === 'true' || !process.stdin.isTTY)) {
  throw new Error('local_publish_requires_interactive_terminal');
}
if (mode === '--publish' && (process.env.CI !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' || !process.env.ACTIONS_ID_TOKEN_REQUEST_URL)) {
  throw new Error('publish_requires_approved_main_and_github_oidc');
}

const plan = await buildPublishPlan({ root, selectedNames });
const packages = collectPackageManifests(root);
const packageByNameAndPath = new Map(packages.map((pkg) => [`${pkg.name}\0${pkg.relativeDir}`, pkg]));

console.log(`AGENTSAM_PACKAGE_RELEASE_PLAN ${plan.selection} candidates=${plan.publish_order.length} blocked=${plan.blocked.length} skipped=${plan.skipped.length}`);
for (const item of plan.publish_order) {
  console.log(`${String(item.order).padStart(2, '0')} ${item.name}@${item.version} ${item.path} ${item.selection} changed=${item.changed_files.length}`);
}
for (const item of plan.blocked) {
  console.log(`BLOCKED ${item.name}@${item.version || 'unversioned'} ${item.reason}`);
}
for (const item of plan.skipped) {
  console.log(`SKIP ${item.name}@${item.version} ${item.reason}`);
}

// Inspect the actual plan before failing so CI can show the causal reason.
// Plain --plan remains a read-only diagnostic; preflight/publish are strict.
assertRequestedCandidates(plan, mode === '--plan' ? [] : selectedNames, requiredNames);
if (mode === '--plan') process.exit(0);
if (!plan.publish_order.length) {
  console.log('NO_PACKAGE_RELEASE_CANDIDATES');
  process.exit(0);
}

if (localPublish) {
  if (selectedNames.length !== 1 || plan.publish_order.length !== 1) {
    throw new Error('local_publish_requires_exactly_one_explicit_package');
  }
  const item = plan.publish_order[0];
  const expectedConfirmation = `${item.name}@${item.version}`;
  if (confirmation !== expectedConfirmation || process.env.AGENTSAM_RELEASE_CONFIRM !== expectedConfirmation) {
    throw new Error(`local_publish_requires_--confirm=${expectedConfirmation}`);
  }
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    if (result.status !== 0) throw new Error(`git_preflight_failed:${args.join(' ')}`);
    return String(result.stdout || '').trim();
  };
  if (git('branch', '--show-current') !== 'main' || git('status', '--porcelain') || git('rev-parse', 'HEAD') !== git('rev-parse', 'origin/main')) {
    throw new Error('local_publish_requires_clean_synchronized_main');
  }
  const auth = spawnSync('npm', ['whoami'], { cwd: root, encoding: 'utf8' });
  if (auth.status !== 0 || !String(auth.stdout || '').trim()) throw new Error('npm_login_required_run_npm_login_first');
  console.log(`LOCAL_PUBLISH_AUTHENTICATED ${String(auth.stdout).trim()} · ${expectedConfirmation}`);
}

function npm(args, cwd = root, quiet = false) {
  const result = spawnSync('npm', args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
    stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  return result;
}

const registryQuery = (spec) => queryRegistryVersions(spec, { cwd: root });

function dependencyIsAvailable(name, range) {
  const result = registryQuery(`${name}@${range}`);
  return result.ok && result.versions.length > 0;
}

function validateInternalDependencies(item, selectedCandidates) {
  const pkg = packageByNameAndPath.get(`${item.name}\0${item.path}`);
  if (!pkg) throw new Error(`package_source_missing:${item.name}`);
  const selectedByName = new Map(selectedCandidates.map((candidate) => [candidate.name, candidate]));

  // Derive from the actual package manifest as a defense against older plan
  // projections omitting dependency data. The plan must not hide a prerequisite.
  const dependencies = {};
  for (const group of ['dependencies', 'optionalDependencies', 'peerDependencies']) {
    for (const [name, version] of Object.entries(pkg.manifest[group] || {})) {
      if (name.startsWith('@inneranimalmedia/')) dependencies[name] = { group, version };
    }
  }
  for (const [dependency, details] of Object.entries(dependencies)) {
    if (details.group === 'peerDependencies' && pkg.manifest.peerDependenciesMeta?.[dependency]?.optional) continue;
    const range = details.version || '*';
    const selected = selectedByName.get(dependency);
    if (selected && semver.validRange(range) && semver.satisfies(selected.version, range)) continue;
    if (!dependencyIsAvailable(dependency, range)) {
      throw new Error(`unpublished_internal_dependency_requires_explicit_package_selection:${item.name}->${dependency}@${range}`);
    }
  }
}

// Preflight every candidate before the first publish. A failing package must not
// leave a half-published multi-package release behind.
for (const item of plan.publish_order) {
  validateInternalDependencies(item, plan.publish_order);
  const exact = registryQuery(`${item.name}@${item.version}`);
  if (!exact.ok) throw new Error(`registry_state_unverified:${item.name}@${item.version}`);
  if (exact.versions.includes(item.version)) throw new Error(`version_already_published:${item.name}@${item.version}`);
}

if (mode === '--preflight') {
  console.log(`AGENTSAM_PACKAGE_RELEASE_PREFLIGHT_PASS ${plan.publish_order.length}`);
  process.exit(0);
}

// Validate every artifact before the first irreversible mutation.
for (const item of plan.publish_order) {
  const report = await verifyPackage(item.name, { root });
  if (!report.ok) throw new Error(`package_verification_failed:${item.name}:${report.blockers.join('; ')}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
for (const item of plan.publish_order) {
  const pkg = packageByNameAndPath.get(`${item.name}\0${item.path}`);
  if (!pkg) throw new Error(`package_source_missing:${item.name}`);
  const confirmationLabel = `${item.name}@${item.version}`;
  const exact = registryQuery(confirmationLabel);
  if (!exact.ok) throw new Error(`registry_state_unverified:${confirmationLabel}`);
  if (exact.versions.includes(item.version)) throw new Error(`version_already_published:${confirmationLabel}`);
  console.log(`PUBLISH ${confirmationLabel}`);
  const result = npm(['publish', '--access', 'public', ...(localPublish ? [] : ['--provenance'])], pkg.dir);
  if (result.status !== 0) throw new Error(`npm_publish_failed:${confirmationLabel}`);

  let confirmed = false;
  for (let attempt = 0; attempt < 36; attempt += 1) {
    const published = registryQuery(`${item.name}@${item.version}`);
    if (published.ok && published.versions.includes(item.version)) {
      confirmed = true;
      break;
    }
    console.log(`WAIT_REGISTRY_VISIBILITY ${confirmationLabel} attempt ${attempt + 1}/36`);
    await sleep(5000);
  }
  if (!confirmed) throw new Error(`version_not_visible_after_publish:${confirmationLabel}`);
  console.log(`PUBLISHED_VERIFIED ${confirmationLabel}`);
}

console.log(`AGENTSAM_PACKAGE_RELEASES_VERIFIED ${plan.publish_order.length}`);
