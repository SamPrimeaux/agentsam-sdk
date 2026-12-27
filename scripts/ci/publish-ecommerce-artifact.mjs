#!/usr/bin/env node
// The separate Ecommerce product follows the same exact-artifact recovery
// rule as the SDK cohort. Its independently approved version remains required.
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { packReleaseArtifact, compareReleaseArtifact, queryRegistryArtifact, verifyPublishedArtifact } from './release-artifact.mjs';

if (process.env.CI !== 'true' || process.env.GITHUB_REF !== 'refs/heads/main' || !process.env.ACTIONS_ID_TOKEN_REQUEST_URL) {
  throw new Error('publish_requires_approved_main_and_github_oidc');
}
const dir = path.resolve('apps/ecommerce-cms-agentsam');
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json')));
if (manifest.private || manifest.publishConfig?.access !== 'public' ||
    manifest.name !== '@inneranimalmedia/ecommerce-cms-agentsam' ||
    manifest.version !== process.env.APPROVED_ECOMMERCE_VERSION) throw new Error('ecommerce_release_not_approved');
const resume = process.env.RESUME_COHORT === 'true';
if (resume && !process.env.RELEASE_PACKAGES?.trim()) throw new Error('release_resume_requires_explicit_cohort');
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-ecommerce-release-'));
try {
  const artifact = packReleaseArtifact({ name: manifest.name, version: manifest.version, dir }, temp);
  const state = compareReleaseArtifact(artifact.spec, artifact.integrity, queryRegistryArtifact(artifact.spec, { cwd: dir }));
  if (state === 'matches') {
    if (!resume) throw new Error('version_already_published:' + artifact.spec);
    console.log('RESUMED_ARTIFACT_VERIFIED ' + artifact.spec + ' ' + artifact.integrity);
  } else {
    if (manifest.scripts?.prepublishOnly && spawnSync('npm', ['run', 'prepublishOnly'], { cwd: dir, stdio: 'inherit' }).status !== 0) {
      throw new Error('package_prepublish_gate_failed:' + artifact.spec);
    }
    const result = spawnSync('npm', ['publish', artifact.file, '--ignore-scripts', '--access', 'public', '--provenance'], { cwd: dir, stdio: 'inherit' });
    if (!await verifyPublishedArtifact(artifact, {
      query: spec => queryRegistryArtifact(spec, { cwd: dir }),
      onWait: (attempt, attempts) => console.log('WAIT_REGISTRY_VISIBILITY ' + artifact.spec + ' attempt ' + attempt + '/' + attempts),
    })) throw new Error((result.status === 0 ? 'version_not_visible_after_publish:' : 'npm_publish_unconfirmed:') + artifact.spec);
    console.log('PUBLISHED_VERIFIED ' + artifact.spec + ' ' + artifact.integrity);
  }
} finally { fs.rmSync(temp, { recursive: true, force: true }); }
