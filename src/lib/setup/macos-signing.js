/**
 * Stable code identity for locally built macOS binaries.
 *
 * `go build` output is ad-hoc signed, and an ad-hoc designated requirement is
 * the binary's own hash, so every rebuild looks like a different program to
 * macOS and its privacy grants (Full Disk Access, Automation) reset. Signing
 * with any valid local code-signing identity (a free Apple ID's "Apple
 * Development" certificate is enough) gives a requirement of identifier plus
 * certificate, which survives rebuilds. No identity means no change: the
 * binary stays ad-hoc and nothing here throws.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const IDENTITY_LINE = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/;
// Strongest first. Anything else (an unrelated certificate) is never used.
const PREFERRED = ['Developer ID Application:', 'Apple Distribution:', 'Apple Development:', 'Mac Developer:'];

/** Parse `security find-identity -v -p codesigning` output. */
export function parseCodesigningIdentities(text) {
  const out = [];
  for (const line of String(text || '').split('\n')) {
    const m = IDENTITY_LINE.exec(line);
    if (m) out.push({ hash: m[1], name: m[2] });
  }
  return out;
}

export function pickSigningIdentity(identities) {
  for (const prefix of PREFERRED) {
    const hit = identities.find((i) => i.name.startsWith(prefix));
    if (hit) return hit;
  }
  return null;
}

/**
 * Sign `binary` with an explicit identifier. Returns a result, never throws.
 * @returns {Promise<{signed: boolean, reason?: string, identifier?: string}>}
 */
export async function signLocalBinary(binary, { identifier, platform = process.platform, run = execFileAsync } = {}) {
  if (platform !== 'darwin') return { signed: false, reason: 'not_macos' };
  if (!identifier) return { signed: false, reason: 'identifier_required' };
  try {
    const { stdout } = await run('security', ['find-identity', '-v', '-p', 'codesigning'], { timeout: 15000 });
    const identity = pickSigningIdentity(parseCodesigningIdentities(stdout));
    if (!identity) return { signed: false, reason: 'no_identity' };
    // Hash, not name: the name embeds the account email and need not be unique.
    await run('codesign', ['--force', '--sign', identity.hash, '-i', identifier, binary], { timeout: 60000 });
    await run('codesign', ['--verify', '--strict', binary], { timeout: 15000 });
    return { signed: true, identifier };
  } catch (err) {
    return { signed: false, reason: String(err?.code || err?.message || err).slice(0, 120) };
  }
}
