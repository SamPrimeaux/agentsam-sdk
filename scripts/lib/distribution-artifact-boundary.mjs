import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertArtifactBoundary } from '../../src/lib/deploy/artifact-boundary.js';

export function assertDistributionArchive(archive, { python = 'python3' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-artifact-boundary-'));
  try {
    const result = spawnSync(python, [
      fileURLToPath(new URL('./extract-distribution-artifact.py', import.meta.url)),
      path.resolve(archive), root,
    ], { encoding: 'utf8', timeout: 300_000 });
    // Do not echo child traceback or archive contents; the archive is untrusted.
    if (result.status !== 0) throw new Error('Distribution archive unreadable or unsafe: ' + path.basename(archive));
    return assertArtifactBoundary(root, { surface: 'distribution' });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
