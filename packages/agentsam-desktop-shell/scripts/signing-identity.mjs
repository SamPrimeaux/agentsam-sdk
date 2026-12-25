// One resolver for the macOS code-signing identity used by desktop bundling.
// Order: explicit APPLE_SIGNING_IDENTITY, then a valid identity in the login
// keychain (same preference order as the agentsamd signing path), then ad-hoc.
// A discovered identity is addressed by SHA-1 hash: the certificate name
// embeds the account email and must not land in build logs.
import { spawnSync } from 'node:child_process';
import { parseCodesigningIdentities, pickSigningIdentity } from '../../../src/lib/setup/macos-signing.js';

export function resolveSigningIdentity({ env = process.env, platform = process.platform, run = spawnSync } = {}) {
  if (env.APPLE_SIGNING_IDENTITY) return { identity: env.APPLE_SIGNING_IDENTITY, source: 'env' };
  if (platform !== 'darwin') return { identity: '-', source: 'ad_hoc' };
  const result = run('security', ['find-identity', '-v', '-p', 'codesigning'], { encoding: 'utf8', timeout: 15000 });
  const picked = result?.status === 0 ? pickSigningIdentity(parseCodesigningIdentities(result.stdout)) : null;
  return picked ? { identity: picked.hash, source: 'keychain' } : { identity: '-', source: 'ad_hoc' };
}

export function describeSigning({ identity, source }) {
  if (source === 'ad_hoc') return 'signing: ad-hoc (no code-signing identity found; macOS privacy grants will reset on every rebuild)';
  return 'signing: ' + (source === 'env' ? 'APPLE_SIGNING_IDENTITY' : 'login keychain identity ' + identity.slice(0, 8));
}
