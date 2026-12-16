#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { findPrivateWorkspaceDependencyEdges } from './release-train-policy.mjs';
import { expectedSdkTarballVersion } from '../apps/local-studio/scripts/sdk-package-lock-phase.mjs';

const require = createRequire(import.meta.url);
const semver = require('semver');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const mode = args[0] || 'check';
const dryRun = args.includes('--dry-run');
const requestedVersion = args.slice(1).find((arg) => !arg.startsWith('--')) || null;
const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
const runtimeSections = ['dependencies', 'optionalDependencies', 'peerDependencies'];

function walkPackageJson(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (['node_modules', 'dist', '.output', '.git', '.wrangler'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkPackageJson(full, out);
    else if (entry.name === 'package.json') out.push(full);
  }
  return out;
}

function read(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

const rootManifestPath = path.join(root, 'package.json');
const rootManifest = read(rootManifestPath);
const targetVersion = requestedVersion || rootManifest.version;
if (!semver.valid(targetVersion || '')) throw new Error(`invalid SDK release version: ${targetVersion || '<empty>'}`);

const files = [
  rootManifestPath,
  ...walkPackageJson(path.join(root, 'packages')),
  ...walkPackageJson(path.join(root, 'apps')).filter((file) => !path.relative(root, file).split(path.sep).join('/').startsWith('apps/ecommerce-cms-agentsam/')),
];
const workspaces = files
  .map((file) => ({ file, manifest: read(file) }))
  .filter(({ manifest }) => manifest.name?.startsWith('@inneranimalmedia/'));
const workspaceNames = new Set(workspaces.map(({ manifest }) => manifest.name));
const workspaceByName = new Map(workspaces.map(({ manifest }) => [manifest.name, manifest]));
const relative = (file) => path.relative(root, file) || 'package.json';
const releasePolicy = (manifest) => manifest.releaseTrain || 'independent';

function releaseManifestDrift() {
  const file = path.join(root, 'agentsam.yaml');
  if (!fs.existsSync(file)) return [];
  const text = fs.readFileSync(file, 'utf8');
  const failures = [];
  const sdk = text.match(/root_sdk:\s*\n\s+name: "@inneranimalmedia\/agentsam-sdk"\s*\n\s+version: "([^"]+)"/);
  if (!sdk) failures.push('agentsam.yaml: missing root_sdk package version');
  else if (sdk[1] !== targetVersion) failures.push(`agentsam.yaml: root_sdk version=${sdk[1]} != ${targetVersion}`);
  const target = text.match(/release:\s*[\s\S]*?root_sdk:\s*[\s\S]*?target_version: "([^"]+)"/);
  if (!target) failures.push('agentsam.yaml: missing release.root_sdk.target_version');
  else if (target[1] !== targetVersion) failures.push(`agentsam.yaml: release target=${target[1]} != ${targetVersion}`);
  return failures;
}

function coordinatedFeaturePackets() {
  const out = [];
  for (const { file, manifest } of workspaces) {
    if (manifest.private === true || releasePolicy(manifest) !== 'coordinated') continue;
    const features = path.join(path.dirname(file), '.agentsam/features');
    if (!fs.existsSync(features)) continue;
    for (const entry of fs.readdirSync(features, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const packet = path.join(features, entry.name, 'agentsam.feature.json');
      if (!fs.existsSync(packet)) continue;
      const json = read(packet);
      if (json.package?.name === manifest.name) out.push({ packet, json });
    }
  }
  return out;
}

const localStudioSdkDependencyFiles = [
  'apps/local-studio/frontend/package.json',
  'apps/local-studio/backend/package.json',
  'apps/local-studio/shared/agentsam/package.json',
];
function localStudioSdkDependencyDrift({ write }) {
  const notes = [];
  const candidateVersion = read(path.join(root, 'apps/local-studio/package.json')).version;
  const expected = expectedSdkTarballVersion(root, candidateVersion).version;
  for (const rel of localStudioSdkDependencyFiles) {
    const file = path.join(root, rel);
    if (!fs.existsSync(file)) continue;
    const manifest = read(file);
    const current = manifest.dependencies?.['@inneranimalmedia/agentsam-sdk'];
    if (current === undefined || current === expected) continue;
    notes.push(`${relative(file)}: @inneranimalmedia/agentsam-sdk ${current} -> ${expected}`);
    if (write) {
      manifest.dependencies['@inneranimalmedia/agentsam-sdk'] = expected;
      fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    }
  }
  return notes;
}

function check() {
  const failures = [];
  let dependencyEdges = 0;
  const privateEdges = findPrivateWorkspaceDependencyEdges(workspaces, runtimeSections);
  for (const edge of privateEdges) {
    failures.push(`${edge.consumer}: ${edge.section}.${edge.dependency} resolves to private workspace (${relative(edge.file)}); public packages cannot depend on private workspaces`);
  }

  for (const { file, manifest } of workspaces) {
    const isPrivate = manifest.private === true;
    const isPublic = !isPrivate && manifest.publishConfig?.access === 'public';
    if (!isPrivate && !isPublic) {
      failures.push(`${manifest.name || '<unnamed>'}: package intent is ambiguous; set private=true or publishConfig.access=public (${relative(file)})`);
    }
    if (isPrivate) continue;

    const policy = releasePolicy(manifest);
    if (!['independent', 'coordinated', 'external'].includes(policy)) {
      failures.push(`${manifest.name}: invalid releaseTrain policy ${policy}`);
    }
    if (!semver.valid(manifest.version || '')) {
      failures.push(`${manifest.name}: invalid package semver ${manifest.version || '<missing>'} (${relative(file)})`);
    }
    if (policy === 'coordinated' && manifest.version !== targetVersion) {
      failures.push(`${manifest.name}: explicitly coordinated version ${manifest.version || '<missing>'} != SDK ${targetVersion} (${relative(file)})`);
    }

    for (const section of sections) {
      for (const [name, spec] of Object.entries(manifest[section] || {})) {
        if (!workspaceNames.has(name)) continue;
        dependencyEdges += 1;
        if (runtimeSections.includes(section) && /^(workspace:|file:|link:)/.test(spec)) {
          failures.push(`${manifest.name}: ${section}.${name} uses non-registry dependency ${spec} (${relative(file)})`);
        }
      }
    }
  }

  failures.push(...releaseManifestDrift());
  failures.push(...localStudioSdkDependencyDrift({ write: false }));
  for (const { packet, json } of coordinatedFeaturePackets()) {
    if (json.package.version !== targetVersion) {
      failures.push(`${relative(packet)}: coordinated feature package.version ${json.package.version || '<missing>'} != ${targetVersion}`);
    }
  }

  const publicCount = workspaces.filter(({ manifest }) => manifest.private !== true && manifest.publishConfig?.access === 'public').length;
  const privateCount = workspaces.filter(({ manifest }) => manifest.private === true).length;
  const coordinatedCount = workspaces.filter(({ manifest }) => manifest.private !== true && releasePolicy(manifest) === 'coordinated').length;
  console.log(`AgentSam package release policy · SDK ${targetVersion}`);
  console.log(`  packages ${workspaces.length} · public ${publicCount} · private ${privateCount} · coordinated ${coordinatedCount} · dependency edges ${dependencyEdges}`);
  if (failures.length) {
    console.error(`  FAIL ${failures.length} release-policy issue(s)`);
    for (const failure of failures) console.error(`  - ${failure}`);
    process.exitCode = 1;
    return;
  }
  console.log('  PASS independent package versions, explicit coordination, and public dependency boundaries');
}

function align() {
  let changedFiles = 0;
  let changedPackages = 0;
  for (const { file, manifest } of workspaces) {
    if (manifest.private === true || releasePolicy(manifest) !== 'coordinated' || manifest.version === targetVersion) continue;
    manifest.version = targetVersion;
    changedPackages += 1;
    changedFiles += 1;
    if (!dryRun) fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`${dryRun ? 'WOULD ALIGN' : 'ALIGNED'} coordinated package ${manifest.name}@${targetVersion} · ${relative(file)}`);
  }

  for (const { packet, json } of coordinatedFeaturePackets()) {
    if (json.package.version === targetVersion) continue;
    json.package.version = targetVersion;
    changedFiles += 1;
    if (!dryRun) fs.writeFileSync(packet, `${JSON.stringify(json, null, 2)}\n`);
    console.log(`${dryRun ? 'WOULD ALIGN' : 'ALIGNED'} coordinated feature packet ${targetVersion} · ${relative(packet)}`);
  }

  for (const note of localStudioSdkDependencyDrift({ write: !dryRun })) {
    changedFiles += 1;
    console.log(`${dryRun ? 'WOULD ALIGN' : 'ALIGNED'} Local Studio SDK dependency ${note}`);
  }

  const yamlPath = path.join(root, 'agentsam.yaml');
  if (fs.existsSync(yamlPath)) {
    let yaml = fs.readFileSync(yamlPath, 'utf8');
    const before = yaml;
    yaml = yaml.replace(
      /(root_sdk:\s*\n\s+name: "@inneranimalmedia\/agentsam-sdk"\s*\n\s+version: ")[^"]+/,
      `$1${targetVersion}`,
    );
    yaml = yaml.replace(/(release:\s*[\s\S]*?root_sdk:\s*[\s\S]*?target_version: ")[^"]+/, `$1${targetVersion}`);
    if (yaml !== before) {
      changedFiles += 1;
      if (!dryRun) fs.writeFileSync(yamlPath, yaml);
      console.log(`${dryRun ? 'WOULD ALIGN' : 'ALIGNED'} root SDK release metadata · agentsam.yaml`);
    }
  }

  console.log(`${dryRun ? 'DRY RUN' : 'DONE'} files=${changedFiles} coordinated_package_versions=${changedPackages}`);
  console.log('Independent packages and their dependency ranges were left untouched.');
}

if (mode === 'check') check();
else if (mode === 'align') align();
else {
  console.error('Usage: node scripts/release-train.mjs check [sdk-version] | align [sdk-version] [--dry-run]');
  process.exitCode = 2;
}
