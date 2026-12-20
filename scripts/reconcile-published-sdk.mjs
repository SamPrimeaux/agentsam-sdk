#!/usr/bin/env node
/** Reconcile release metadata only after npm confirms the exact current SDK. */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appManifestSources } from '../apps/local-studio/scripts/check-first-party-registry.mjs';

export function reconcilePublishedSdk({ root, version, publication, publishedAt, head }) {
  const rootPackage = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (!/^\d+\.\d+\.\d+$/.test(version) || rootPackage.version !== version ||
      publication.version !== version || publication['dist-tags']?.latest !== version ||
      publication.gitHead !== head || !/^[a-f0-9]{40}$/.test(head) ||
      !/^sha512-[A-Za-z0-9+/]+={0,2}$/.test(publication['dist.integrity'] || '') ||
      typeof publishedAt !== 'string' || !Number.isFinite(Date.parse(publishedAt))) {
    throw Error('sdk_publication_not_verified');
  }
  const yamlPath = path.join(root, 'agentsam.yaml');
  const yaml = readFileSync(yamlPath, 'utf8');
  const marker = '\nrelease:\n  root_sdk:\n';
  const offset = yaml.indexOf(marker);
  if (offset < 0) throw Error('canonical_sdk_release_authority_missing');
  const start = offset + marker.length;
  const next = yaml.slice(start).search(/^  [^ ]/m);
  const end = next < 0 ? yaml.length : start + next;
  let block = yaml.slice(start, end);
  if (!block.includes(`    target_version: "${version}"`)) throw Error('sdk_release_target_mismatch');
  for (const [field, value] of Object.entries({ state: 'published', current_latest: JSON.stringify(version), published_at_utc: JSON.stringify(publishedAt), published_git_head: head, dist_integrity: JSON.stringify(publication['dist.integrity']) })) {
    const pattern = new RegExp(`^    ${field}: .+$`, 'm');
    if (!pattern.test(block)) throw Error('sdk_release_field_missing:' + field);
    block = block.replace(pattern, `    ${field}: ${value}`);
  }
  const studio = path.join(root, 'apps/local-studio');
  const manifests = appManifestSources(studio).filter(({ manifest }) => Object.hasOwn(manifest.dependencies || {}, rootPackage.name));
  if (!manifests.length) throw Error('sdk_studio_consumers_missing');
  // All checks precede writes. This is a post-publication reconciliation, not a publisher.
  writeFileSync(yamlPath, yaml.slice(0, start) + block + yaml.slice(end));
  for (const { path: relative, manifest } of manifests) {
    manifest.dependencies[rootPackage.name] = version;
    writeFileSync(path.join(studio, relative), JSON.stringify(manifest, null, 2) + '\n');
  }
  return manifests.map(({ path }) => path);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const version = process.argv[2];
  if (!/^\d+\.\d+\.\d+$/.test(version || '')) throw Error('sdk_release_version_required');
  const name = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')).name;
  const npmView = (args) => JSON.parse(execFileSync('npm', ['view', ...args, '--json', '--prefer-online', '--fetch-retries=0'], { cwd: root, encoding: 'utf8' }));
  const publication = npmView([`${name}@${version}`, 'version', 'dist-tags', 'gitHead', 'dist.integrity']);
  const publishedAt = npmView([name, 'time'])[version];
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const consumers = reconcilePublishedSdk({ root, version, publication, publishedAt, head });
  console.log(`SDK_REGISTRY_RECONCILED ${name}@${version}: ${consumers.join(', ')}`);
}
