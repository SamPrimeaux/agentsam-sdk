#!/usr/bin/env node
/**
 * Gate a standalone Local Studio npm ci on the actual, complete published train.
 * SDK publication alone is not enough: Studio pins first-party packages independently.
 * Missing releases defer the downstream Cloudflare build; network failures fail closed.
 */
import { readFileSync, appendFileSync, readdirSync } from 'node:fs';
import { resolve, dirname, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import semver from 'semver';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function requiredPublishedPackages(manifests, lock = null, {
  appRoot: root = appRoot,
  allowWorkspaceLinks = true,
} = {}) {
  const local = new Set(manifests.filter(({ path }) => path !== 'package.json')
    .map(({ manifest }) => manifest.name).filter(Boolean));
  const required = new Map();
  for (const { manifest, path } of manifests) {
    for (const section of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
      for (const [name, version] of Object.entries(manifest[section] || {})) {
        if (!name.startsWith('@inneranimalmedia/') || local.has(name)) continue;
        if (version.startsWith('file:')) {
          const packageDir = resolve(root, dirname(path), version.slice(5));
          const packagesRoot = resolve(root, '../../packages');
          const within = relative(packagesRoot, packageDir);
          if (!within || within === '..' || within.startsWith('..' + sep) || within.startsWith(sep)) {
            throw Error('untrusted_first_party_source_pin:' + name);
          }
          const source = JSON.parse(readFileSync(resolve(packageDir, 'package.json'), 'utf8'));
          if (source.name !== name || !/^[0-9]+\.[0-9]+\.[0-9]+$/.test(source.version || '')) {
            throw Error('mismatched_first_party_source_pin:' + name);
          }
          continue;
        }
        const sourceLink = lock?.packages?.['node_modules/' + name];
        if (sourceLink?.link && allowWorkspaceLinks) {
          const packageName = name.slice('@inneranimalmedia/'.length);
          const expected = '../../packages/' + packageName;
          if (sourceLink.resolved !== expected) throw Error('untrusted_first_party_lock_link:' + name);
          const source = JSON.parse(readFileSync(resolve(appRoot, expected, 'package.json'), 'utf8'));
          if (source.name !== name || source.version !== version) throw Error('mismatched_first_party_lock_link:' + name);
          continue;
        }
        const old = required.get(name);
        if (old && old !== version) throw Error('conflicting_first_party_pins:' + name);
        required.set(name, version);
      }
    }
  }
  return [...required].map(([name, version]) => ({ name, version }));
}

const EXACT = /^\d+\.\d+\.\d+$/;

// A first-party pin is either an exact version or a bounded semver range (independent
// versioning). Tags, wildcards and anything unparsable can never be proven published.
function checkedSpec(name, version) {
  if (EXACT.test(version)) return;
  const range = semver.validRange(version);
  if (!range || range === '*' || range === '>=0.0.0') throw Error('non_exact_first_party_pin:' + name);
}

export async function registryStatus(requirements, get = fetch) {
  const results = await Promise.all(requirements.map(async ({ name, version }) => {
    checkedSpec(name, version);
    const exact = EXACT.test(version);
    const url = 'https://registry.npmjs.org/' + encodeURIComponent(name) + (exact ? '/' + version : '');
    const response = await get(url, {
      signal: AbortSignal.timeout(15000),
      ...(exact ? {} : { headers: { accept: 'application/vnd.npm.install-v1+json' } }),
    });
    if (response.status === 404) return { name, version, published: false };
    if (response.status !== 200) throw Error('npm_registry_status:' + name + ':' + response.status);
    if (exact) return { name, version, published: true };
    const packument = await response.json();
    const published = Object.keys(packument?.versions || {}).some((v) => semver.satisfies(v, version));
    return { name, version, published };
  }));
  return { ready: results.every((r) => r.published), results };
}

export function appManifestSources(root = appRoot) {
  const read = (p) => JSON.parse(readFileSync(resolve(root, p), 'utf8'));
  const manifest = read('package.json');
  const paths = ['package.json'];
  for (const workspace of manifest.workspaces || []) {
    if (workspace.endsWith('/*')) {
      const directory = workspace.slice(0, -2);
      for (const item of readdirSync(resolve(root, directory), { withFileTypes: true })) {
        if (item.isDirectory()) paths.push(directory + '/' + item.name + '/package.json');
      }
    } else {
      paths.push(workspace + '/package.json');
    }
  }
  return paths.map((path) => ({ path, manifest: read(path) }));
}

export function staleLockTarballs(lock, requirements, { allowWorkspaceLinks = true } = {}) {
  const expected = new Map(requirements.map(({ name, version }) => [name, version]));
  const seen = new Set();
  const stale = [];
  for (const [key, pkg] of Object.entries(lock.packages || {})) {
    if (!key.includes('node_modules/@inneranimalmedia/')) continue;
    const marker = 'node_modules/';
    const name = key.slice(key.lastIndexOf(marker) + marker.length);
    const version = expected.get(name);
    if (!version) continue;
    seen.add(name);
    if (pkg.link) {
      if (!allowWorkspaceLinks) stale.push('workspace link cannot ship in standalone install ' + key);
      continue;
    }
    const aligned = EXACT.test(version) ? pkg.version === version : semver.satisfies(pkg.version, version);
    if (typeof pkg.version === 'string' && !aligned) {
      stale.push(key + '@' + pkg.version + ' (expected ' + version + ')');
    }
  }
  for (const [name, version] of expected) {
    if (!seen.has(name)) stale.push('missing lock entry ' + name + '@' + version);
  }
  return stale;
}

function argumentValue(args, name, fallback) {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
}

async function main(args = process.argv.slice(2)) {
  const selectedAppRoot = resolve(process.cwd(), argumentValue(args, '--app-root', appRoot));
  const lockFile = argumentValue(args, '--lock-file', 'package-lock.json');
  const standalone = args.includes('--standalone');
  const manifests = appManifestSources(selectedAppRoot);
  const version = manifests[0].manifest.version;
  const name = manifests[0].manifest.name || 'Application';
  const lock = JSON.parse(readFileSync(resolve(selectedAppRoot, lockFile), 'utf8'));
  const options = { appRoot: selectedAppRoot, allowWorkspaceLinks: !standalone };
  const requirements = requiredPublishedPackages(manifests, lock, options);
  const registry = await registryStatus(requirements);
  const stale = staleLockTarballs(lock, requirements, options);
  const missing = registry.results.filter((r) => !r.published);
  const ready = registry.ready && stale.length === 0;
  console.log(name + ' first-party registry: ' +
    (registry.results.length - missing.length) + '/' + registry.results.length +
    ' first-party dependencies published (app ' + version + ')');
  if (missing.length) console.log('Unpublished: ' + missing.map((r) => r.name + '@' + r.version).join(', '));
  if (stale.length) console.log('Stale app lock entries: ' + stale.join(', '));
  if (args.includes('--github-output') && process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, 'ready=' + ready + '\n');
  }
  if (process.env.GITHUB_STEP_SUMMARY) {
    const summary = ready
      ? name + ' first-party dependencies are published and lock-aligned.\n'
      : [
          'DEFERRED: ' + name + ' standalone install requires every first-party dependency published and a refreshed committed lockfile.',
          missing.length ? 'Unpublished: ' + missing.map((r) => r.name + '@' + r.version).join(', ') : '',
          stale.length ? 'Lock issues: ' + stale.join(', ') : '',
          '',
        ].filter(Boolean).join('\n') + '\n';
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summary);
  }
  if (!ready) console.log('DEFERRED: publish the already-staged first-party packages through the approved release workflow, then regenerate and commit the product lock.');
  if (!ready && args.includes('--require')) process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
