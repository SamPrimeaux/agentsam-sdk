import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const readJson = (rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'));

function exportTargetExists(target) {
  if (target === null) return true; // Explicitly blocked Node export.
  if (target && typeof target === 'object' && !Array.isArray(target)) {
    const targets = Object.values(target);
    return targets.length > 0 && targets.every(exportTargetExists);
  }
  if (Array.isArray(target)) return target.length > 0 && target.every(exportTargetExists);
  if (typeof target !== 'string' || !target.startsWith('./')) return false;
  const relativeTarget = target.replace(/^\.\//, '');
  if (!relativeTarget.includes('*')) return existsSync(join(root, relativeTarget));

  const wildcardIndex = relativeTarget.indexOf('*');
  const basePrefix = relativeTarget.slice(0, wildcardIndex);
  const baseDirectory = basePrefix.endsWith('/')
    ? basePrefix.slice(0, -1)
    : basePrefix.slice(0, basePrefix.lastIndexOf('/'));
  const pattern = new RegExp(`^${relativeTarget.split('*').map((part) => part.replace(/[.*+?^${}()|[\\]\\\\]/g, '\\\\$&')).join('.*')}$`);

  function containsMatch(directory) {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const absolute = join(directory, entry.name);
      const relative = absolute.slice(root.length + 1).replaceAll('\\\\', '/');
      if (entry.isFile() && pattern.test(relative)) return true;
      if (entry.isDirectory() && containsMatch(absolute)) return true;
    }
    return false;
  }

  const directory = join(root, baseDirectory);
  return existsSync(directory) && containsMatch(directory);
}

// The public catalog is an exact-source generated package export. Validate
// the actual materialized file even on a clean checkout.
execFileSync(process.execPath,[join(root,'scripts/registry/generate-universal.mjs'),'--write'],{cwd:root,stdio:'inherit'});
const pkg = readJson('package.json');
const lock = readJson('package-lock.json');
const identity = readJson('packages/identity/package.json');
const contracts = readJson('packages/agentsam-contracts/package.json');
const brand = readJson('packages/agentsam-brand/package.json');
const errors = readJson('packages/agentsam-errors/package.json');
const errorCatalog = readJson('protocol/errors/error-catalog.json');
const errorSchema = readJson('protocol/errors/error-envelope.schema.json');
const capabilityManifest = readJson('protocol/capabilities/manifest.json');
const presetCatalog = readJson('protocol/presets/catalog.json');

assert.equal(pkg.name, '@inneranimalmedia/agentsam-sdk');
assert.equal(pkg.version, lock.version, 'package.json and package-lock.json versions must match');
assert.equal(pkg.version, lock.packages?.['']?.version, 'root lock package version must match');
assert.equal(
  identity.version,
  lock.packages?.['packages/identity']?.version,
  'identity workspace package.json and lockfile versions must match independently of the root SDK',
);
assert.equal(pkg.dependencies?.[pkg.name], undefined, 'SDK must never depend on itself');
// An optional peer (a plugin that works with or without the SDK installed) is recorded in the
// lockfile as optional+peer. The root devDependency `file:.` self-link is also allowed: it is a
// symlink to this checkout so out-of-package Worker imports resolve by package name in root-only
// installs. Only a real (copied/tarball) install of the SDK into itself is forbidden.
const nestedSdk = lock.packages?.[`node_modules/${pkg.name}`];
const selfLink = pkg.devDependencies?.[pkg.name] === 'file:.' &&
  nestedSdk?.link === true && nestedSdk?.resolved === '' && nestedSdk?.version === undefined;
assert.ok(
  nestedSdk === undefined || selfLink || (nestedSdk.peer === true && nestedSdk.optional === true),
  'lockfile must not contain nested SDK self-install (an optional peer or the file:. dev self-link is allowed)',
);
assert.ok(
  pkg.devDependencies?.[pkg.name] === undefined || pkg.devDependencies[pkg.name] === 'file:.',
  'SDK dev self-reference must be the file:. link, never a published copy of itself',
);
assert.equal(pkg.scripts?.postinstall, undefined, 'root SDK install must be side-effect free');
// Internal packages version independently: the root SDK may declare an exact version or a caret
// range, and the workspace copy it is built against must satisfy it.
function satisfiesInternalRange(version, range) {
  if (version === range) return true;
  const caret = /^\^(\d+)\.(\d+)\.(\d+)$/.exec(String(range || ''));
  const actual = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(version || ''));
  if (!caret || !actual) return false;
  const [cMajor, cMinor, cPatch] = caret.slice(1).map(Number);
  const [aMajor, aMinor, aPatch] = actual.slice(1).map(Number);
  if (aMajor !== cMajor) return false;
  if (cMajor === 0) return aMinor === cMinor && aPatch >= cPatch;
  return aMinor > cMinor || (aMinor === cMinor && aPatch >= cPatch);
}
assert.ok(
  satisfiesInternalRange(contracts.version, pkg.dependencies?.['@inneranimalmedia/agentsam-contracts']),
  `root SDK dependency on contracts (${pkg.dependencies?.['@inneranimalmedia/agentsam-contracts']}) must be satisfied by the workspace version ${contracts.version} it is built against`,
);
assert.ok(
  contracts.exports?.['./source-types/registry'] && existsSync(join(root, 'packages/agentsam-contracts/src/source-types-registry.ts')),
  'the contracts package must publish the source-types registry subpath imported by the CLI CAD runtime',
);
assert.equal(
  brand.dependencies?.['@clack/prompts'],
  pkg.dependencies?.['@clack/prompts'],
  'the standalone Brand CLI must declare the prompt dependency used by its executable',
);

for (const [exportKey, target] of Object.entries(pkg.exports || {})) {
  assert.ok(target, `missing public export ${exportKey}`);
  assert.ok(exportTargetExists(target), `public export target missing: ${target}`);
}

assert.equal(pkg.bin?.agentsam, 'bin/agentsam');
assert.equal(
  pkg.bin?.['agentsam-sdk'],
  'bin/agentsam',
  'package-name bin alias is required so `npx @inneranimalmedia/agentsam-sdk` can select an executable',
);
const agentsamBin = readFileSync(join(root, pkg.bin.agentsam), 'utf8');
assert.ok(agentsamBin.startsWith('#!/usr/bin/env node'), 'agentsam bin must be directly executable by Node');
assert.match(
  agentsamBin,
  /(?:await\s+)?import\s*\(?(?:['"]\.\.\/src\/cli\.js['"])\)?;/,
  'agentsam bin wrapper must delegate to the canonical CLI entry',
);
assert.ok(pkg.files?.includes('src'), 'published files must include src');
assert.ok(pkg.files?.includes('packages/identity'), 'published files must include identity workspace');
assert.ok(pkg.files?.includes('packages/runtime-protocol/src'), 'published files must include runtime protocol source');
const runtimeEmbed = 'apps/agentsam-go-worker/runtime/internal/agentserror/error-catalog.json';
assert.ok(pkg.files?.includes(runtimeEmbed), 'published SDK must include the Go daemon go:embed input');
assert.deepEqual(readJson(runtimeEmbed), errorCatalog, 'Go daemon embed and canonical error catalog must match');
assert.ok(pkg.files?.includes('packages/agentsam-vault/src'), 'published files must include vault runtime source');
assert.ok(pkg.files?.includes('packages/agentsam-brand/package.json'), 'published files must include brand package metadata');
assert.ok(pkg.files?.includes('packages/agentsam-brand/src'), 'published files must include brand intelligence source');
assert.ok(pkg.files?.includes('packages/agentsam-workbench/package.json'), 'published files must include workbench package metadata');
assert.ok(pkg.files?.includes('packages/agentsam-workbench/src'), 'published files must include workbench source');
assert.ok(!pkg.files?.includes('packages/agentsam-brand'), 'root package must not publish the entire brand workspace');
assert.ok(!pkg.files?.includes('packages/agentsam-workbench'), 'root package must not publish the entire workbench workspace');
assert.ok(pkg.files?.includes('packages/agentsam-contracts'), 'published files must include framework-neutral contracts');
assert.ok(pkg.files?.includes('packages/agentsam-cms'), 'root SDK package must ship the portable CMS runtime it imports');
assert.ok(existsSync(join(root, 'packages/agentsam-cms/src/index.js')), 'portable CMS runtime entry missing');
assert.ok(pkg.files?.includes('packages/agentsam-ide/src/lsp/host.mjs'),
  'root SDK must pack its CLI-imported LSP host adapter');
assert.equal(pkg.dependencies?.['@inneranimalmedia/agentsam-cms'], undefined,
  'root SDK must not depend on an independently published CMS package to start its CLI');
assert.ok(pkg.files?.includes('packages/agentsam-errors'), 'published files must include canonical errors runtime');
assert.notEqual(errors.private, true, 'errors runtime is a publishable workspace package and is also distributed through the root SDK');
assert.equal(errors.publishConfig?.access, 'public', 'errors workspace must remain publicly publishable');
assert.ok(errors.files?.includes('protocol'), 'standalone errors package must ship the generated catalog and v2 schema');
assert.ok(errors.files?.includes('types'), 'standalone errors package must ship generated TypeScript contracts');
assert.equal(errors.exports?.['./catalog'], './protocol/error-catalog.json', 'standalone errors catalog export must be stable');
assert.equal(errors.exports?.['./schema'], './protocol/agentsam.error.v2.schema.json', 'standalone errors v2 schema export must be stable');
assert.equal(pkg.exports?.['./brand'], './packages/agentsam-brand/src/index.js', 'brand subpath must resolve to the brand workspace');
assert.equal(pkg.exports?.['./errors'], './src/errors/index.js', 'errors subpath must resolve to the canonical facade');
assert.equal(pkg.exports?.['./errors/schema'], './protocol/errors/error-envelope.schema.json', 'errors JSON Schema export must be stable');
assert.equal(pkg.exports?.['./errors/schema-v2'], './protocol/errors/agentsam.error.v2.schema.json', 'errors v2 JSON Schema export must be explicit');
assert.equal(pkg.exports?.['./errors/catalog'], './protocol/errors/error-catalog.json', 'errors catalog export must be stable');
assert.equal(errorCatalog.schema_version, 2, 'error catalog schema version must be 2');
assert.equal(errorSchema.properties?.schema_version?.const, 2, 'error envelope JSON Schema must match catalog version');
assert.ok(errorSchema.properties?.code?.enum?.includes('INTERNAL'), 'error envelope schema must publish canonical codes');
assert.ok(
  pkg.files?.includes('packages/connectors/cfoa') && existsSync(join(root, 'packages/connectors/cfoa/src/index.js')),
  'published files must include the Cloudflare connector imported by the CLI',
);
assert.ok(pkg.files?.includes('AGENTSAM.md') && existsSync(join(root, 'AGENTSAM.md')), 'published files must include the stable AgentSam runtime contract');
assert.equal(identity.private, true, 'identity is an SDK-internal workspace module, not a separately published npm product');
assert.equal(identity.publishConfig, undefined, 'identity must not declare a separate npm publication target');
assert.ok(pkg.files?.includes('packages/identity'), 'the root SDK distribution must include the Identity module');
for (const file of ['services/knowledge/package.json', 'services/knowledge/package-lock.json']) {
  assert.ok(pkg.files.includes(file) && existsSync(join(root, file)), `missing knowledge service runtime asset: ${file}`);
}

assert.equal(capabilityManifest.schema_version, 1, 'capability manifest schema version must be 1');
assert.equal(capabilityManifest.package, pkg.name, 'capability manifest package must match root package');
for (const [id, capability] of Object.entries(capabilityManifest.capabilities || {})) {
  assert.equal(capability.id, id, `capability key/id mismatch: ${id}`);
  assert.ok(['capability', 'agent_primitive'].includes(capability.kind), `invalid capability kind: ${id}`);
  assert.equal(typeof capability.model_required, 'boolean', `capability model_required missing: ${id}`);
}
for (const [presetId, preset] of Object.entries(presetCatalog.presets || {})) {
  assert.equal(preset.id, presetId, `preset key/id mismatch: ${presetId}`);
  for (const id of preset.capabilities || []) {
    assert.ok(capabilityManifest.capabilities[id], `preset ${presetId} references unknown capability ${id}`);
  }
}
for (const [addonId, addon] of Object.entries(presetCatalog.addons || {})) {
  assert.equal(addon.id, addonId, `addon key/id mismatch: ${addonId}`);
  for (const id of addon.capabilities || []) {
    assert.ok(capabilityManifest.capabilities[id], `addon ${addonId} references unknown capability ${id}`);
  }
}

console.log(`verify-package OK ${pkg.name}@${pkg.version}`);
