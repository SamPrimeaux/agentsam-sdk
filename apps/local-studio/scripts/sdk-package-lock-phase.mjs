import fs from 'node:fs';
import path from 'node:path';

/**
 * Local Studio's app version is independent from the SDK release candidate.
 * While the SDK is a candidate, product lockfiles must use the latest SDK that
 * is genuinely published. Only after the SDK is published may they move to the
 * candidate target version.
 */
export function expectedSdkTarballVersion(repoRoot, _appVersion, { requirePublished = false } = {}) {
  const yaml = fs.readFileSync(path.join(repoRoot, 'agentsam.yaml'), 'utf8');
  const packageJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
  const marker = '\nrelease:\n';
  const offset = yaml.indexOf(marker);
  const block = offset >= 0 ? yaml.slice(offset + marker.length) : null;
  if (!block) throw Error('canonical_sdk_release_authority_missing');
  const target = block.match(/^\s+target_version:\s*"([^"]+)"/m)?.[1];
  const current = block.match(/^\s+current_latest:\s*"([^"]+)"/m)?.[1];
  const state = block.match(/^\s+state:\s*(\w+)/m)?.[1];
  if (target !== packageJson.version || !current || !['candidate', 'published'].includes(state)) {
    throw Error('sdk_release_phase_inconsistent_with_root_sdk');
  }
  if (requirePublished && state !== 'published') throw Error('published_sdk_phase_required');
  if (state === 'published' && current !== target) throw Error('published_sdk_latest_mismatch');
  return {
    version: state === 'published' ? target : current,
    phase: state === 'published' ? 'published-verification' : 'candidate-uses-previous-published-sdk',
  };
}
