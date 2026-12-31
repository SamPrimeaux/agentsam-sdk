/**
 * Explicit desktop launcher: `agentsam open` opens AgentSam (Tauri app).
 *
 * Contract (macOS):
 *  - Discover the installed app by bundle identifier (never a hardcoded path
 *    as the only source of truth); ignore backup/installer copies.
 *  - Pin the launch to that exact bundle with `open -a <app> [url]`, passed as
 *    an argv array (no shell). LaunchServices starts the app when closed and
 *    delivers the URL to the running instance, so no duplicate windows.
 *  - A project handoff is written as a short-lived, mode-0600 record in the
 *    desktop app-data directory. Only its 256-bit one-time token is sent over
 *    agentsamstudio://open; native redeems and revalidates the path exactly once.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectDesktopMigration } from './desktop-migration.js';
import { prepareDesktopContinuity, rollbackDesktopContinuity, verifyDesktopContinuityCandidate, CURRENT_BUNDLE_ID, LEGACY_BUNDLE_ID } from './desktop-continuity.js';

export const DESKTOP_BUNDLE_ID = CURRENT_BUNDLE_ID;
export const LEGACY_DESKTOP_BUNDLE_ID = LEGACY_BUNDLE_ID;
const SUPPORTED_BUNDLE_IDS = new Set([DESKTOP_BUNDLE_ID, LEGACY_DESKTOP_BUNDLE_ID]);
export const DESKTOP_URL_SCHEME = 'agentsamstudio';
const APP_NAME = 'AgentSam.app';
// Old names may share the bundle identifier, but are never automatic launch targets.
const APP_NAMES = [APP_NAME];
const MAX_PATH = 4096;

export class DesktopLaunchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DesktopLaunchError';
    this.code = code;
  }
}

/** True only for unambiguous path forms so real command names never collide. */
export function isDirectoryArg(arg) {
  return typeof arg === 'string' && (
    arg === '.' || arg === '..' || arg === '~' ||
    arg.startsWith('./') || arg.startsWith('../') ||
    arg.startsWith('/') || arg.startsWith('~/')
  );
}

export function resolveProjectDir(arg, { cwd = process.cwd(), home = os.homedir(), fsImpl = fs } = {}) {
  if (arg == null) return null;
  if (typeof arg !== 'string' || !arg.length || arg.length > MAX_PATH || arg.includes('\0')) {
    throw new DesktopLaunchError('invalid_path', 'Invalid directory argument.');
  }
  const expanded = arg === '~' ? home : arg.startsWith('~/') ? path.join(home, arg.slice(2)) : arg;
  const absolute = path.resolve(cwd, expanded);
  let real;
  try { real = fsImpl.realpathSync(absolute); }
  catch { throw new DesktopLaunchError('path_not_found', `Directory not found: ${absolute}`); }
  if (!fsImpl.statSync(real).isDirectory()) {
    throw new DesktopLaunchError('path_not_directory', `Not a directory: ${real}`);
  }
  return real;
}

/** Parse only desktop-open arguments; never interpret an app path as a command. */
export function parseDesktopOpenArgs(argv = [], options = {}) {
  let projectArg = null;
  let appPath = null;
  let json = false;
  let quiet = false;
  let migrationStatus = false;
  let migrationPrepare = false;
  let migrationRollback = false;
  let acknowledgeOSReauthentication = false;
  let literal = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!literal && arg === '--') { literal = true; continue; }
    if (!literal && arg === '--prepare-identity-migration') { migrationPrepare = true; continue; }
    if (!literal && arg === '--rollback-identity-migration') { migrationRollback = true; continue; }
    if (!literal && arg === '--acknowledge-os-reauthentication') { acknowledgeOSReauthentication = true; continue; }
    if (!literal && arg === '--migration-status') { migrationStatus = true; continue; }
    if (!literal && arg === '--json') { json = true; continue; }
    if (!literal && (arg === '--quiet' || arg === '-q')) { quiet = true; continue; }
    if (!literal && ['--no-color', '--non-interactive', '--verbose', '--debug'].includes(arg)) continue;
    if (!literal && arg === '--app') {
      if (appPath !== null || !argv[i + 1] || argv[i + 1].startsWith('-')) {
        throw new DesktopLaunchError('invalid_app_path', '--app requires exactly one AgentSam .app bundle path.');
      }
      appPath = argv[++i];
    } else if (!literal && arg.startsWith('-')) {
      throw new DesktopLaunchError('invalid_open_option', `Unknown open option: ${arg}`);
    } else {
      if (projectArg !== null) throw new DesktopLaunchError('invalid_open_option', 'Specify at most one workspace directory.');
      // Old product names are not launch targets. Explicit directory syntax
      // remains available for a real directory with either of these names.
      if (!literal && ['studio', 'local-studio'].includes(arg)) {
        throw new DesktopLaunchError('invalid_path',
          'AgentSam is the desktop application. Use: agentsam open\n' +
          `To open a directory named ${arg}, use: agentsam open ./${arg}`);
      }
      projectArg = arg;
    }
  }
  if ([migrationStatus, migrationPrepare, migrationRollback].filter(Boolean).length > 1 ||
      (migrationPrepare && (projectArg !== null || appPath === null || !acknowledgeOSReauthentication)) ||
      (migrationRollback && (projectArg !== null || appPath !== null)) ||
      (acknowledgeOSReauthentication && !migrationPrepare)) {
    throw new DesktopLaunchError('invalid_open_option',
      'Prepare with --prepare-identity-migration --app <signed AgentSam.app> --acknowledge-os-reauthentication; rollback with --rollback-identity-migration. Neither launches an app.');
  }
  if (migrationStatus && (projectArg !== null || appPath !== null)) {
    throw new DesktopLaunchError('invalid_open_option', '--migration-status is read-only and cannot select an app or project.');
  }
  return {
    projectDir: resolveProjectDir(projectArg, options),
    appPath: appPath === null ? null : resolveProjectDir(appPath, options),
    json,
    quiet,
    migrationStatus, migrationPrepare, migrationRollback, acknowledgeOSReauthentication,
  };
}

/** Explicit dev bundle selection: resolve and verify the owning plist before launch. */
export function validateDesktopApp(appPath, { fsImpl = fs, exec = execFileSync, home = os.homedir() } = {}) {
  const real = resolveProjectDir(appPath, { fsImpl, home });
  if (!real || path.extname(real).toLowerCase() !== '.app') {
    throw new DesktopLaunchError('invalid_app_path', 'Select an AgentSam .app bundle.');
  }
  readDesktopBundleIdentifier(real, exec);
  return real;
}

function readDesktopBundleIdentifier(app, exec = execFileSync) {
  const plist = path.join(app, 'Contents', 'Info.plist');
  let id;
  try {
    id = String(exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier', plist], {
      encoding: 'utf8', timeout: 3000,
    })).trim();
  } catch {
    throw new DesktopLaunchError('invalid_app_bundle', 'Could not validate the selected app bundle. Select a built AgentSam .app.');
  }
  if (!SUPPORTED_BUNDLE_IDS.has(id)) {
    throw new DesktopLaunchError('invalid_app_bundle', 'The selected bundle is not an AgentSam desktop app.');
  }
  return id;
}

const HANDOFF_TTL_MS = 60_000;
const HANDOFF_TOKEN_RE = /^[a-f0-9]{64}$/i;

/** Persist the workspace target outside the URL; the native app atomically redeems this token once. */
export function writeWorkspaceHandoff(realDir, {
  home = os.homedir(),
  fsImpl = fs,
  token = randomBytes(32).toString('hex'),
  now = Date.now(),
  bundleId = DESKTOP_BUNDLE_ID,
} = {}) {
  if (!SUPPORTED_BUNDLE_IDS.has(bundleId)) {
    throw new DesktopLaunchError('invalid_app_bundle', 'Unrecognized AgentSam bundle identity.');
  }
  if (!HANDOFF_TOKEN_RE.test(token)) {
    throw new DesktopLaunchError('invalid_handoff_token', 'Invalid desktop workspace handoff token.');
  }
  const directory = path.join(home, 'Library', 'Application Support', bundleId, 'handoffs');
  fsImpl.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const directoryStat = fsImpl.lstatSync(directory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    throw new DesktopLaunchError('invalid_handoff_directory', 'Desktop workspace handoff storage must be a private directory.');
  }
  fsImpl.chmodSync(directory, 0o700);
  // Expired, unredeemed handoffs are harmless, but prune them as the CLI is reused.
  for (const entry of fsImpl.readdirSync(directory, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[a-f0-9]{64}\.json$/i.test(entry.name)) continue;
    const stalePath = path.join(directory, entry.name);
    try {
      if (fsImpl.statSync(stalePath).mtimeMs < now - HANDOFF_TTL_MS * 2) fsImpl.rmSync(stalePath, { force: true });
    } catch { /* A stale record is not allowed to block a new handoff. */ }
  }
  const filePath = path.join(directory, `${token}.json`);
  const record = { workspace_path: realDir, expires_at_ms: now + HANDOFF_TTL_MS };
  fsImpl.writeFileSync(filePath, JSON.stringify(record), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  return { token, filePath, expiresAt: record.expires_at_ms };
}

/** The URL carries no filesystem path; a random single-use token is all the native side receives. */
export function buildOpenUrl(token) {
  if (typeof token !== 'string' || !HANDOFF_TOKEN_RE.test(token)) {
    throw new DesktopLaunchError('invalid_handoff_token', 'Invalid desktop workspace handoff token.');
  }
  return `${DESKTOP_URL_SCHEME}://open?handoff=${token}`;
}

const IGNORED_APP_PATH = /\/(backups|installers|\.Trash|Trash|target|node_modules|agent-worktrees|worktrees)\//i;

export function findDesktopApp({
  platform = process.platform,
  home = os.homedir(),
  exec = execFileSync,
  exists = fs.existsSync,
  bundleId = DESKTOP_BUNDLE_ID,
  appNames = APP_NAMES,
} = {}) {
  if (platform !== 'darwin') return null;
  if (!/^[a-zA-Z0-9.-]+$/.test(bundleId)) return null;
  // Prefer the canonical install locations even when Spotlight has not indexed
  // a newly copied app yet. Never launch version-stamped test copies.
  appNames = appNames.filter(name => typeof name === 'string' && path.basename(name) === name && name.endsWith('.app'));
  const preferred = appNames.flatMap((name) => ['/Applications', path.join(home, 'Applications')].map((d) => path.join(d, name)));
  const verified = candidate => {
    if (!exists(candidate) || IGNORED_APP_PATH.test(candidate)) return false;
    try {
      return String(exec('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleIdentifier',
        path.join(candidate, 'Contents', 'Info.plist')], { encoding: 'utf8', timeout: 3000 })).trim() === bundleId;
    } catch { return false; }
  };
  for (const candidate of preferred) if (verified(candidate)) return candidate;

  let found = [];
  try {
    const out = String(exec('mdfind', [`kMDItemCFBundleIdentifier == '${bundleId}'`], { encoding: 'utf8', timeout: 5000 }));
    found = out.split('\n').map((s) => s.trim()).filter((candidate) =>
      appNames.includes(path.basename(candidate)) && verified(candidate));
  } catch { /* Spotlight disabled or unavailable: canonical locations were already checked. */ }
  return found[0] || null;
}

export function inspectAgentSamDesktopMigration(options = {}) {
  return inspectDesktopMigration({
    ...options,
    currentBundleId: DESKTOP_BUNDLE_ID,
    legacyBundleId: LEGACY_DESKTOP_BUNDLE_ID,
  });
}

export function launchDesktop({
  projectDir = null,
  appPath = null,
  platform = process.platform,
  find = findDesktopApp,
  validateApp = validateDesktopApp,
  readBundleId = readDesktopBundleIdentifier,
  migrationPreflight = inspectAgentSamDesktopMigration,
  verifyContinuityCandidate = verifyDesktopContinuityCandidate,
  run = execFileSync,
  home = os.homedir(),
  fsImpl = fs,
  now = Date.now,
  token,
} = {}) {
  if (platform !== 'darwin') {
    throw new DesktopLaunchError('unsupported_platform',
      `Desktop launch is currently supported on macOS only (this is ${platform}). Use: agentsam`);
  }
  let bundleId = DESKTOP_BUNDLE_ID;
  let app;
  if (appPath) {
    app = validateApp(appPath, { fsImpl, home });
    bundleId = readBundleId(app);
    if (!SUPPORTED_BUNDLE_IDS.has(bundleId)) {
      throw new DesktopLaunchError('invalid_app_bundle', 'The selected bundle is not an AgentSam desktop app.');
    }
  } else {
    app = find({ platform, home, bundleId });
    if (!app) {
      bundleId = LEGACY_DESKTOP_BUNDLE_ID;
      app = find({ platform, home, bundleId });
    }
  }
  if (!app) {
    throw new DesktopLaunchError('app_not_installed',
      'No installed AgentSam desktop app could be located.\n' +
      '  Install the desktop app or locate an existing AgentSam bundle with: agentsam open --app <path.app>\n' +
      '  Terminal agent (no desktop app needed): agentsam');
  }
  // Never start a renamed bundle against unresolved legacy state. This
  // checks metadata only, before writing a handoff or invoking LaunchServices.
  // The legacy installed bundle remains available during cutover preparation.
  const report = migrationPreflight({ home, fsImpl, platform });
  if (bundleId === LEGACY_DESKTOP_BUNDLE_ID && report.continuity?.status === 'prepared') {
    throw new DesktopLaunchError('desktop_identity_cutover_prepared', 'The identity cutover is prepared. Roll back with agentsam open --rollback-identity-migration before launching the legacy app.');
  }
  if (bundleId === DESKTOP_BUNDLE_ID) {
    if (report.continuity?.status === 'prepared') {
      try { verifyContinuityCandidate(app); }
      catch { throw new DesktopLaunchError('desktop_continuity_candidate_invalid', 'The selected bundle does not contain the verified native identity continuity contract. Keep your original app and state intact.'); }
    }
    if (!report.safeToSwitchBundleIdentity) {
      throw new DesktopLaunchError('desktop_state_' + report.status,
        'AgentSam desktop identity migration is blocked: ' + report.status + '.\n' +
        'Run agentsam open --migration-status --json before replacing or launching the renamed bundle.');
    }
  }
  const args = ['-a', app];
  const handoff = projectDir ? writeWorkspaceHandoff(projectDir, { home, fsImpl, token, now: now(), bundleId }) : null;
  if (handoff) args.push(buildOpenUrl(handoff.token));
  try {
    run('open', args, { stdio: 'ignore' });
  } catch (e) {
    if (handoff) {
      try { fsImpl.rmSync(handoff.filePath, { force: true }); } catch { /* Keep the launch error authoritative. */ }
    }
    throw new DesktopLaunchError('launch_failed', `Could not launch ${app}: ${e.message}`);
  }
  return { app, projectDir, handoffToken: handoff?.token ?? null };
}


/**
 * Execute the local desktop entry point. A successful macOS open request
 * does not certify that the app finished initializing.
 */
export function runDesktopOpen(argv = [], {
  cwd = process.cwd(),
  launch = launchDesktop,
  migration = inspectAgentSamDesktopMigration,
  prepare = prepareDesktopContinuity, rollback = rollbackDesktopContinuity,
  write = text => process.stdout.write(text),
  writeError = text => process.stderr.write(text),
} = {}) {
  const separator = argv.indexOf('--');
  const optionArgs = separator < 0 ? argv : argv.slice(0, separator);
  const json = optionArgs.includes('--json');
  try {
    const { projectDir, appPath, quiet, migrationStatus, migrationPrepare, migrationRollback, acknowledgeOSReauthentication } = parseDesktopOpenArgs(argv, { cwd });
    if (migrationPrepare || migrationRollback) {
      let result;
      try {
        if (migrationPrepare) {
          const report = migration();
          if (report.status !== 'migration_required') throw Error('desktop-continuity-preflight-' + report.status);
          result = prepare({ appPath, acknowledgeOSReauthentication });
        } else result = rollback();
      } catch (error) {
        const code = /^desktop-continuity-[a-z-]+$/.test(error.code || error.message) ? error.code || error.message : 'desktop-continuity-operation-failed';
        throw new DesktopLaunchError(code, 'AgentSam bundle identity continuity operation blocked: ' + code + '. Keep both data roots intact and review agentsam open --migration-status.');
      }
      if (json) write(JSON.stringify(result, null, 2) + '\n');
      else write('AgentSam desktop continuity · ' + result.status + '\n' + result.next + '\n');
      return 0;
    }
    if (migrationStatus) {
      const report = migration();
      if (json) write(JSON.stringify(report, null, 2) + '\n');
      else {
        write(`AgentSam bundle identity preflight · ${report.status}\n`);
        for (const store of report.stores) {
          write(`  ${store.id}: legacy=${store.legacy.state}; current=${store.current.state}\n`);
        }
        write(report.next + '\n');
      }
      return report.safeToSwitchBundleIdentity ? 0 : 1;
    }
    const result = launch({ projectDir, appPath });
    if (json) {
      // The one-time handoff token is a capability; never print it.
      write(JSON.stringify({ ok: true, status: 'launch_requested', app: result.app,
        projectDir: result.projectDir }) + '\n');
    } else if (!quiet) {
      write(`AgentSam launch requested${result.projectDir ? ` · ${result.projectDir}` : ''}\n`);
    }
    return 0;
  } catch (error) {
    if (!(error instanceof DesktopLaunchError)) throw error;
    if (json) write(JSON.stringify({ ok: false, code: error.code, message: error.message }) + '\n');
    else writeError(error.message + '\n');
    return ['path_not_found', 'path_not_directory', 'invalid_path',
      'invalid_app_path', 'invalid_open_option'].includes(error.code) ? 2 : 1;
  }
}
