/**
 * Update notifier: cached, non-blocking registry check plus an install-aware
 * "Update available" prompt (Update now / Skip / Skip until next version).
 * State lives in ~/.agentsam/update-check.json. Never runs in CI or non-TTY.
 */
import { isSea } from 'node:sea';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import pkg from '../../package.json' with { type: 'json' };

export const PACKAGE_NAME = pkg.name;
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 3000;

export function statePath(home = os.homedir()) {
  return path.join(home, '.agentsam', 'update-check.json');
}

export function readState(home) {
  try { return JSON.parse(fs.readFileSync(statePath(home), 'utf8')) || {}; } catch { return {}; }
}

export function writeState(patch, home) {
  try {
    const file = statePath(home);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ ...readState(home), ...patch }, null, 2));
  } catch { /* non-fatal */ }
}

export function parseVersion(v) {
  const m = String(v || '').trim().replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/);
  return m ? { nums: [+m[1], +m[2], +m[3]], pre: m[4] || '' } : null;
}

/** 1 if a > b, -1 if a < b, 0 if equal/unparseable. Prereleases sort below releases. */
export function compareVersions(a, b) {
  const pa = parseVersion(a); const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa.nums[i] !== pb.nums[i]) return pa.nums[i] > pb.nums[i] ? 1 : -1;
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  // SemVer prerelease identifiers compare individually; numeric preview.10
  // must sort above preview.2, not by the string's lexicographic order.
  const aa = pa.pre.split('.'); const bb = pb.pre.split('.');
  for (let i = 0; i < Math.max(aa.length, bb.length); i += 1) {
    if (aa[i] === bb[i]) continue;
    if (aa[i] === undefined) return -1;
    if (bb[i] === undefined) return 1;
    const an = /^\d+$/.test(aa[i]); const bn = /^\d+$/.test(bb[i]);
    if (an && bn) return +aa[i] > +bb[i] ? 1 : -1;
    if (an !== bn) return an ? -1 : 1;
    return aa[i] > bb[i] ? 1 : -1;
  }
  return 0;
}

/** A dependency or npx copy is not a global install. The mutation path
 * verifies the exact npm global package root independently. */
export function detectInstall(entry = fileURLToPath(import.meta.url), standalone = isSea(), { execPath = process.execPath, env = process.env, platform = process.platform } = {}) {
  if (standalone) return 'binary';
  let real = entry;
  try { real = fs.realpathSync(entry); } catch { /* keep */ }
  if (!real.split(path.sep).includes('node_modules')) return 'source';
  const prefix = env.npm_config_prefix || env.NPM_CONFIG_PREFIX || (platform === 'win32' && env.APPDATA ? path.join(env.APPDATA, 'npm') : path.dirname(path.dirname(execPath)));
  const root = path.join(prefix, ...(platform === 'win32' ? [] : ['lib']), 'node_modules', PACKAGE_NAME);
  return real.startsWith(root + path.sep) ? 'npm-global' : 'npm-local';
}

/** Run only against the exact package owning the current executable. Verify
 * both npm's target and its post-install version; never update source/npx or
 * a second global prefix merely because npm is on PATH. */
export async function applyGlobalUpdate(version, {
  env = process.env,
  packageRoot = fileURLToPath(new URL('../../', import.meta.url)),
  exec = promisify(execFile),
  current = pkg.version,
} = {}) {
  if (isSea() || exactVersion(version) !== version || compareVersions(version, current) <= 0) return { ok: false, status: 'invalid_update_target' };
  let installedRoot;
  try {
    const args = { env, timeout: 10000, maxBuffer: 65536 };
    const root = await exec('npm', ['root', '-g'], args);
    installedRoot = fs.realpathSync(path.join(String(root.stdout).trim(), PACKAGE_NAME));
    if (installedRoot !== fs.realpathSync(packageRoot)) return { ok: false, status: 'global_install_not_current' };
    const metadata = JSON.parse(fs.readFileSync(path.join(installedRoot, 'package.json'), 'utf8'));
    if (metadata.name !== PACKAGE_NAME || metadata.version !== current) return { ok: false, status: 'global_install_not_current' };
  } catch {
    return { ok: false, status: 'global_install_not_verified' };
  }
  try {
    await exec('npm', ['install', '-g', PACKAGE_NAME + '@' + version], { env, timeout: 180000, maxBuffer: 1024 * 1024 });
  } catch {
    return { ok: false, status: 'install_failed' };
  }
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(installedRoot, 'package.json'), 'utf8'));
    if (metadata.name === PACKAGE_NAME && metadata.version === version) return { ok: true, status: 'applied', installedVersion: version };
  } catch { /* verification below */ }
  return { ok: false, status: 'install_not_verified' };
}

export async function fetchLatest({ fetchImpl = globalThis.fetch, name = PACKAGE_NAME } = {}) {
  if (typeof fetchImpl !== 'function') return null;
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`, {
      signal: ctl.signal, headers: { accept: 'application/json' },
    });
    if (!res.ok) return null;
    const body = await res.json();
    return typeof body?.version === 'string' && exactVersion(body.version) !== 'latest' ? body.version : null;
  } catch { return null; } finally { clearTimeout(t); }
}

export function releaseNotesUrl(version) {
  return `https://github.com/SamPrimeaux/agentsam-sdk/releases/tag/v${version}`;
}

// Only an exact semver may reach the installer argument or the printed
// recovery command; anything else (poisoned cache/registry value) falls
// back to the dist-tag rather than being interpolated into a shell line.
function exactVersion(version) {
  const v = String(version || '');
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.test(v) ? v : 'latest';
}

export const BINARY_UPDATE_HINT = 'This is a standalone executable: replace it with a newer build (npm is not used).';

export function updateCommand(version = 'latest') {
  return `npm install -g ${PACKAGE_NAME}@${exactVersion(version)}`;
}

/**
 * Returns { current, latest, install } when an update should be offered, else null.
 * Uses the cache unless stale; a failed fetch never blocks or throws.
 */
export async function checkForUpdate({ home, env = process.env, now = Date.now(), current = pkg.version, fetchImpl, install = detectInstall() } = {}) {
  if (env.CI || env.AGENTSAM_NO_UPDATE_CHECK || env.NO_UPDATE_NOTIFIER) return null;
  const state = readState(home);
  let latest = state.latest || null;
  if (!state.checked_at || now - Date.parse(state.checked_at) > CHECK_INTERVAL_MS) {
    const fresh = await fetchLatest({ fetchImpl });
    if (fresh) { latest = fresh; writeState({ latest: fresh, checked_at: new Date(now).toISOString() }, home); }
  }
  if (!latest || exactVersion(latest) === 'latest' || compareVersions(latest, current) <= 0) return null;
  if (state.skipped_version === latest) return null;
  return { current, latest, install };
}

export function renderUpdateHeader({ current, latest }) {
  return [
    '',
    `  ◆ Update available · ${current} → ${latest}`,
    `  Release notes: ${releaseNotesUrl(latest)}`,
    '',
  ].join('\n');
}

async function runInstall(version) {
  return (await applyGlobalUpdate(version)).ok ? 0 : 1;
}

/** Interactive prompt. Returns 'updated' | 'skipped' | 'skipped-version' | 'failed'. */
export async function promptForUpdate(info, { home, write = (s) => process.stderr.write(s), select, isCancel, install = runInstall } = {}) {
  if (!select) ({ select, isCancel } = await import('@clack/prompts'));
  write(`${renderUpdateHeader(info)}\n`);
  const options = [];
  if (info.install === 'npm-global') options.push({ value: 'now', label: '1. Update now', hint: `runs ${updateCommand(info.latest)}` });
  else if (info.install === 'binary') options.push({ value: 'now', label: '1. Show how to update', hint: 'standalone executable' });
  else options.push({ value: 'now', label: '1. Show update guidance', hint: info.install === 'npm-local' ? 'update the owning project dependency' : 'update the source checkout' });
  options.push({ value: 'skip', label: '2. Skip' }, { value: 'version', label: '3. Skip until next version' });
  const choice = await select({ message: 'Update AgentSam?  (↑↓ navigate · enter select · esc skip)', options });
  if (isCancel(choice) || choice === 'skip') return 'skipped';
  if (choice === 'version') { writeState({ skipped_version: info.latest }, home); return 'skipped-version'; }
  if (info.install === 'binary') {
    write(`  ${BINARY_UPDATE_HINT}\n`);
    return 'skipped';
  }
  if (info.install !== 'npm-global') {
    write(info.install === 'npm-local' ? '  Update the AgentSam dependency in its owning project, or rerun npx.\n' : '  Update your source checkout and dependencies.\n');
    return 'skipped';
  }
  const code = await Promise.resolve().then(() => install(info.latest)).catch(() => 1);
  if (code === 0) { write(`\n  ✓ Updated to ${info.latest}. Run \`agentsam\` again to start the new version.\n`); return 'updated'; }
  write(`\n  ✕ Update failed. Run it yourself: ${updateCommand(info.latest)}\n`);
  return 'failed';
}
