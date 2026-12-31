/** Explicit no-copy native state continuity for the AgentSam macOS bundle cutover.
 * The marker contains only fixed identities and filesystem metadata. Never copy
 * local Identity stores, credentials, browser data, grants, or preferences.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const CURRENT_BUNDLE_ID = 'com.inneranimalmedia.agentsam';
export const LEGACY_BUNDLE_ID = 'com.inneranimalmedia.local-studio';
const SCHEMA = 'agentsam.desktop.bundle-continuity.v1';
const MARKER = '.' + CURRENT_BUNDLE_ID + '.bundle-continuity.json';

function fail(code) { throw Object.assign(new Error(code), { code }); }
function metadata(file, fsImpl = fs) {
  try { return fsImpl.lstatSync(file); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
function roots(home, fsImpl = fs) {
  const library = path.join(home, 'Library');
  const parent = path.join(library, 'Application Support');
  for (const value of [home, library, parent]) {
    const stat = metadata(value, fsImpl);
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) fail('desktop-continuity-unsafe-root');
  }
  return { parent, legacy: path.join(parent, LEGACY_BUNDLE_ID), current: path.join(parent, CURRENT_BUNDLE_ID), marker: path.join(parent, MARKER) };
}
function nativeState(file, fsImpl = fs) {
  const stat = metadata(file, fsImpl);
  if (!stat) return 'missing';
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('desktop-continuity-unsafe-root');
  return fsImpl.readdirSync(file, { withFileTypes: true }).some(entry => entry.name !== 'handoffs' || !entry.isDirectory()) ? 'durable' : 'ephemeral';
}
function fingerprint(file, fsImpl = fs) {
  const stat = fsImpl.lstatSync(file, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink()) fail('desktop-continuity-unsafe-root');
  return { device: String(stat.dev), inode: String(stat.ino) };
}

/** Metadata-only preflight, except for the bounded, explicitly created marker. */
export function inspectDesktopContinuity({ home = os.homedir(), fsImpl = fs } = {}) {
  try {
    const locations = roots(home, fsImpl);
    const stat = metadata(locations.marker, fsImpl);
    if (!stat) return { status: 'absent' };
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2048 || (stat.mode & 0o077) ||
        (typeof process.getuid === 'function' && stat.uid !== process.getuid()) || stat.nlink !== 1) return { status: 'invalid' };
    // Validate the opened inode before reading any bytes (no-follow, bounded).
    const fd = fsImpl.openSync(locations.marker, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
    let marker;
    try {
      const opened = fsImpl.fstatSync(fd);
      if (opened.dev !== stat.dev || opened.ino !== stat.ino || !opened.isFile() || opened.size > 2048 ||
          (opened.mode & 0o077) || opened.uid !== stat.uid || opened.nlink !== 1) return { status: 'invalid' };
      const bytes = Buffer.alloc(2049);
      const n = fsImpl.readSync(fd, bytes, 0, bytes.length, 0);
      if (n > 2048) return { status: 'invalid' };
      marker = JSON.parse(bytes.subarray(0, n).toString('utf8'));
    } finally { fsImpl.closeSync(fd); }
    if (marker.schema !== SCHEMA || marker.current_bundle_id !== CURRENT_BUNDLE_ID ||
        marker.legacy_bundle_id !== LEGACY_BUNDLE_ID || marker.os_reauthentication_acknowledged !== true ||
        !['retain_legacy', 'fresh_native'].includes(marker.mode)) return { status: 'invalid' };
    const legacy = nativeState(locations.legacy, fsImpl);
    const current = nativeState(locations.current, fsImpl);
    if (marker.mode === 'retain_legacy') {
      if (legacy === 'missing' || current === 'durable') return { status: 'conflict' };
      const identity = fingerprint(locations.legacy, fsImpl);
      if (marker.legacy_root?.device !== identity.device || marker.legacy_root?.inode !== identity.inode) return { status: 'invalid' };
    } else if (legacy === 'durable' || marker.legacy_root !== null) return { status: 'conflict' };
    return { status: 'prepared', mode: marker.mode };
  } catch { return { status: 'invalid' }; }
}

export function verifyDesktopContinuityCandidate(appPath, run = spawnSync) {
  if (!appPath || path.extname(appPath) !== '.app') fail('desktop-continuity-candidate-required');
  const requirement = 'anchor apple generic and identifier "' + CURRENT_BUNDLE_ID + '" and certificate leaf[subject.OU] = "976AFBHK78"';
  const result = run('/usr/bin/codesign', ['--verify', '--deep', '--strict', '-R=' + requirement, appPath],
    { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) fail('desktop-continuity-candidate-signature-invalid');
  const contract = run('/usr/libexec/PlistBuddy', ['-c', 'Print :AgentSamDesktopContinuityContract', path.join(appPath, 'Contents/Info.plist')],
    { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'pipe'] });
  if (contract.status !== 0 || String(contract.stdout).trim() !== SCHEMA) fail('desktop-continuity-candidate-contract-missing');
}

/** Check only product-owned live processes and open native data handles.
 * Never terminate processes, read a database or print command lines. */
function assertQuiescent(locations, { run = spawnSync, fsImpl = fs } = {}) {
  const result = run('/bin/ps', ['-axo', 'comm='], { encoding: 'utf8', timeout: 5000 });
  if (result.status !== 0) fail('desktop-continuity-quiescence-unverified');
  if (String(result.stdout).split('\n').some(line => {
    const exe = line.trim();
    return ['agentsam-desktop-shell', 'agentsam-swift-island'].includes(path.basename(exe)) ||
      /\/AgentSam\.app\/Contents\/MacOS\/(agentsam-rc-helper|node)$/.test(exe);
  })) fail('desktop-continuity-app-running');
  for (const root of [locations.legacy, locations.current]) {
    if (!metadata(root, fsImpl)) continue;
    const handles = run('/usr/sbin/lsof', ['-t', '+D', root], { encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024 });
    if (String(handles.stdout || '').trim()) fail('desktop-continuity-data-in-use');
    if (handles.status !== 1 || String(handles.stderr || '').trim()) fail('desktop-continuity-quiescence-unverified');
  }
}

export function prepareDesktopContinuity({ home = os.homedir(), platform = process.platform, appPath, acknowledgeOSReauthentication = false,
  verify = verifyDesktopContinuityCandidate, quiesce = assertQuiescent, fsImpl = fs } = {}) {
  if (!appPath) fail('desktop-continuity-candidate-required');
  if (platform !== 'darwin' || !acknowledgeOSReauthentication) fail('desktop-continuity-explicit-os-reauthentication-required');
  const locations = roots(home, fsImpl);
  const receipt = inspectDesktopContinuity({ home, fsImpl });
  if (receipt.status !== 'absent') fail('desktop-continuity-marker-' + receipt.status);
  let old = nativeState(locations.legacy, fsImpl);
  if (nativeState(locations.current, fsImpl) === 'durable') fail('desktop-continuity-conflicting-current-state');
  verify(appPath);
  quiesce(locations, { fsImpl });
  old = nativeState(locations.legacy, fsImpl);
  if (nativeState(locations.current, fsImpl) === 'durable' || inspectDesktopContinuity({ home, fsImpl }).status !== 'absent') fail('desktop-continuity-state-changed');
  const mode = old === 'durable' ? 'retain_legacy' : 'fresh_native';
  const marker = { schema: SCHEMA, current_bundle_id: CURRENT_BUNDLE_ID, legacy_bundle_id: LEGACY_BUNDLE_ID,
    mode, legacy_root: mode === 'retain_legacy' ? fingerprint(locations.legacy, fsImpl) : null, os_reauthentication_acknowledged: true };
  // The only mutation is a private, non-overwriting metadata receipt. All old
  // app-native, Keychain, WebKit, preference and browser data remains in place.
  fsImpl.mkdirSync(locations.parent, { recursive: true, mode: 0o700 });
  const stage = locations.marker + '.tmp-' + randomBytes(12).toString('hex');
  let descriptor;
  try {
    descriptor = fsImpl.openSync(stage, 'wx', 0o600);
    fsImpl.writeFileSync(descriptor, JSON.stringify(marker) + '\n');
    fsImpl.fsyncSync(descriptor);
    fsImpl.closeSync(descriptor); descriptor = undefined;
    fsImpl.linkSync(stage, locations.marker);
  } finally {
    if (descriptor !== undefined) fsImpl.closeSync(descriptor);
    fsImpl.rmSync(stage, { force: true });
  }
  const prepared = inspectDesktopContinuity({ home, fsImpl });
  if (prepared.status !== 'prepared') fail('desktop-continuity-marker-verification-failed');
  return { ...prepared, stateCopied: false, keychain: 'not_probed', osState: 'preserved_reauthentication_required',
    next: 'The verified renamed app can now be installed manually after backing up the existing app. No app has been installed or launched.' };
}

export function rollbackDesktopContinuity({ home = os.homedir(), platform = process.platform, quiesce = assertQuiescent, fsImpl = fs } = {}) {
  if (platform !== 'darwin') fail('desktop-continuity-unsupported-platform');
  const locations = roots(home, fsImpl);
  const receipt = inspectDesktopContinuity({ home, fsImpl });
  if (receipt.status !== 'prepared') fail('desktop-continuity-marker-' + receipt.status);
  // Never abandon newly created independent native data. With retained legacy
  // data, revoking the marker does not undo edits or database schema changes.
  if (nativeState(locations.current, fsImpl) === 'durable') fail('desktop-continuity-current-state-review-required');
  quiesce(locations, { fsImpl });
  if (inspectDesktopContinuity({ home, fsImpl }).status !== 'prepared' || nativeState(locations.current, fsImpl) === 'durable') fail('desktop-continuity-state-changed');
  fsImpl.unlinkSync(locations.marker);
  return { status: 'rolled_back', stateCopied: false, appRestored: false,
    next: 'Reinstall the backed-up legacy app only after verifying its data-schema compatibility. Native state and OS stores were not changed.' };
}
