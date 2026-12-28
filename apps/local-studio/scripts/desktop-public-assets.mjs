import { cpSync, mkdirSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { assertArtifactBoundary } from '../../../src/lib/deploy/artifact-boundary.js';
import { PWA_MANIFEST_PATH, renderWebManifest, snapshotPwaIdentity } from './agentsam-pwa-shared.mjs';

// Hosted documentation and marketing pages belong to the website Worker,
// not to the offline desktop artifact. Keep app-owned runtime assets intact.
const HOSTED_ONLY = new Set(['site', 'docs', 'learn', 'privacy', 'terms', '.gitignore']);

export function stageDesktopPublicAssets(source, output) {
  mkdirSync(output, { recursive: true });
  for (const entry of readdirSync(source)) {
    if (HOSTED_ONLY.has(entry)) continue;
    // Generated Vite assets take precedence over public mirrors.
    cpSync(join(source, entry), join(output, entry), { recursive: true, force: false, filter: (source) => basename(source) !== ".gitignore" });
  }
  // The hosted Worker serves the PWA manifest dynamically (agentsam-pwa
  // middleware); the desktop artifact is static, so stage the same manifest
  // rendered from the canonical shared source. Without it the service
  // worker's cache.addAll() 404s on the manifest in the packaged app.
  // Identity comes from agentsam.app.json at the app root (source is
  // frontend/public), matching the hosted snapshot.
  const manifestFile = join(output, PWA_MANIFEST_PATH.replace(/^\//, ''));
  mkdirSync(dirname(manifestFile), { recursive: true });
  writeFileSync(manifestFile, renderWebManifest(snapshotPwaIdentity(resolve(source, '..', '..'))));
  assertDesktopPublicBoundary(output);
}

export function assertDesktopPublicBoundary(output) {
  for (const entry of HOSTED_ONLY) {
    if (existsSync(join(output, entry))) {
      throw new Error('Desktop artifact contains hosted-only asset: ' + entry);
    }
  }
  assertArtifactBoundary(output);
}
