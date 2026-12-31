import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { DESKTOP_BUNDLE_ID, findDesktopApp } from '../cli/desktop-launch.js';
import { resolveSdkNativeRuntime } from './native-runtime-distribution.js';

export const MACHINE_RUNTIME_SCHEMA = 'agentsam.machine.runtime.v1';
export const MACHINE_PACKAGE = 'agentsam-machine-cli';
const APP_SERVER_NAME = 'agentsam-app-server';
const APP_SERVER_SCHEMA = 'agentsam.native.app-server.v1';
// Public signing identity of the official AgentSam app, not runtime/account
// configuration. A same-named third-party/ad-hoc bundle is not authority.
const AGENTSAM_SIGNING_TEAM = '976AFBHK78';
const SEMVER = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const DIGEST = /^[0-9a-f]{64}$/;
const sha256 = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function versionDirectory(state) {
  const key = state.runtime_key || state.current_version;
  return typeof key === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,180}$/.test(key) ? key : null;
}
function regularExecutable(file) {
  try { const stat = fs.lstatSync(file); return stat.isFile() && (stat.mode & 0o111) !== 0; }
  catch { return false; }
}
function validProvenance(value) {
  return value?.schema === APP_SERVER_SCHEMA && SEMVER.test(value.version) &&
    SEMVER.test(value.machine_version) && /^(aarch64|x86_64)-apple-darwin$/.test(value.target) &&
    /^[0-9a-f]{40}$/.test(value.source_commit) && typeof value.source_dirty === 'boolean' &&
    DIGEST.test(value.cargo_lock_sha256);
}
function verifyOfficialCode(file, identifier, run = spawnSync, deep = false) {
  const requirement = 'anchor apple generic and identifier "' + identifier + '" and certificate leaf[subject.OU] = "' + AGENTSAM_SIGNING_TEAM + '"';
  try {
    return run('/usr/bin/codesign', ['--verify', '--strict', ...(deep ? ['--deep'] : []), '-R=' + requirement, file],
      { encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'] }).status === 0;
  } catch { return false; }
}

// Find the canonical installed app by its new identifier, then authenticate the
// bundle and executable before trusting its sealed provenance. No PATH/Cargo,
// environment binary override, source checkout, or legacy product alias.
export function resolveBundledNativeRuntime({ platform = process.platform, arch = process.arch,
  find = findDesktopApp, run = spawnSync } = {}) {
  const failure = reason => ({ available: false, path: null, reason, source: 'desktop-bundle' });
  if (platform !== 'darwin') return failure('desktop-bundle-unsupported-platform');
  const app = find({ platform, bundleId: DESKTOP_BUNDLE_ID });
  if (!app) return failure('desktop-bundle-not-installed');
  const root = path.join(app, 'Contents', 'MacOS');
  const appServer = path.join(root, APP_SERVER_NAME);
  const machine = path.join(root, 'agentsamd-rust');
  if (!regularExecutable(appServer) || !regularExecutable(machine)) return failure('desktop-native-components-missing');
  if (!verifyOfficialCode(app, DESKTOP_BUNDLE_ID, run, true) ||
      !verifyOfficialCode(appServer, DESKTOP_BUNDLE_ID + '.app-server', run) ||
      !verifyOfficialCode(machine, DESKTOP_BUNDLE_ID + '.daemon.rust', run)) {
    return failure('desktop-native-signature-invalid');
  }
  try {
    const provenance = JSON.parse(fs.readFileSync(path.join(app, 'Contents/Resources/runtime/native/app-server.json'), 'utf8'));
    if (!validProvenance(provenance)) return failure('desktop-native-provenance-invalid');
    const expectedTarget = arch === 'arm64' ? 'aarch64-apple-darwin' : arch === 'x64' ? 'x86_64-apple-darwin' : null;
    if (provenance.target !== expectedTarget) return failure('desktop-native-target-mismatch');
    return { available: true, source: 'desktop-bundle', app, path: appServer, machine,
      version: provenance.version, provenance, sha256: sha256(appServer), machineSha256: sha256(machine) };
  } catch { return failure('desktop-native-provenance-invalid'); }
}

const BUNDLE_ABSENCE = ['desktop-bundle-unsupported-platform', 'desktop-bundle-not-installed', 'desktop-native-components-missing'];
const SDK_ABSENCE = ['sdk-native-unsupported-platform', 'sdk-native-not-in-package'];
function resolveNativeSources(options) {
  const bundle = resolveBundledNativeRuntime(options);
  if (bundle.available || !BUNDLE_ABSENCE.includes(bundle.reason)) return bundle;
  const sdk = resolveSdkNativeRuntime(options);
  return sdk.available || !SDK_ABSENCE.includes(sdk.reason) ? sdk : { ...bundle, sdk_reason: sdk.reason };
}

// Resolve the managed, release-specific app-server (same Machine state and
// version directory) or the verified official installed bundle. Corrupt managed
// metadata fails closed instead of being silently ignored. This is read-only.
export function resolveManagedAppServer({ env = process.env, platform = process.platform,
  arch = process.arch, find = findDesktopApp, run = spawnSync, sdkRoot } = {}) {
  const state = readMachineRuntimeState(env);
  const descriptor = state?.app_server;
  if (!descriptor) return resolveNativeSources({ platform, arch, find, run, sdkRoot });
  const failure = reason => ({ available: false, source: 'managed-runtime', path: null, reason });
  const key = versionDirectory(state);
  const expectedTarget = platform === 'darwin' && arch === 'arm64' ? 'aarch64-apple-darwin' :
    platform === 'darwin' && arch === 'x64' ? 'x86_64-apple-darwin' : null;
  if (!key || !validProvenance(descriptor.provenance) || !DIGEST.test(descriptor.sha256) ||
      descriptor.provenance.target !== expectedTarget || !['desktop-bundle', 'npm-sdk'].includes(state.source)) {
    return failure('managed-app-server-provenance-invalid');
  }
  if (state.source === 'npm-sdk') {
    const candidate = resolveSdkNativeRuntime({ platform, arch, sdkRoot });
    if (!candidate.available || candidate.sdkVersion !== state.sdk_version ||
        candidate.sha256 !== descriptor.sha256 || candidate.machineSha256 !== state.machine_sha256 ||
        JSON.stringify(candidate.provenance) !== JSON.stringify(descriptor.provenance)) {
      return failure('managed-app-server-sdk-candidate-mismatch');
    }
  }
  const binary = path.join(machineRuntimeRoot(env), 'versions', key, 'bin', APP_SERVER_NAME);
  try {
    if (!regularExecutable(binary) || sha256(binary) !== descriptor.sha256 ||
        (state.source === 'desktop-bundle' && !verifyOfficialCode(binary, DESKTOP_BUNDLE_ID + '.app-server', run))) {
      return failure('managed-app-server-integrity-failed');
    }
  } catch { return failure('managed-app-server-integrity-failed'); }
  return { available: true, source: 'managed-runtime', path: binary,
    version: descriptor.provenance.version, provenance: descriptor.provenance, sha256: descriptor.sha256 };
}


function expandHome(value, home) {
  if (!value) return value;
  if (value === '~') return home;
  if (value.startsWith('~/')) return path.join(home, value.slice(2));
  return value;
}

export function agentsamHome(env = process.env) {
  const home = os.homedir();
  const configured = String(env.AGENTSAM_HOME || '').trim();
  return configured ? path.resolve(expandHome(configured, home)) : path.join(home, '.agentsam');
}

export function machineRuntimeRoot(env = process.env) {
  return path.join(agentsamHome(env), 'runtimes', 'machine');
}

export function machineRuntimeStatePath(env = process.env) {
  return path.join(machineRuntimeRoot(env), 'current.json');
}

export function machineBinaryName() {
  return process.platform === 'win32' ? 'agentsam-machine.exe' : 'agentsam-machine';
}

export function machineManagedAliasPath(env = process.env) {
  return path.join(agentsamHome(env), 'bin', machineBinaryName());
}

export function readMachineRuntimeState(env = process.env) {
  const file = machineRuntimeStatePath(env);
  if (!fs.existsSync(file)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed?.schema !== MACHINE_RUNTIME_SCHEMA) return null;
    if (typeof parsed?.current_version !== 'string' || !SEMVER.test(parsed.current_version)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function managedMachineResolution(env = process.env) {
  const statePath = machineRuntimeStatePath(env);
  const state = readMachineRuntimeState(env);
  const tried = [statePath];
  if (!state) return { available: false, state: null, path: null, tried };

  const key = versionDirectory(state);
  if (!key) return { available: false, state, path: null, tried };
  const binary = path.join(
    machineRuntimeRoot(env),
    'versions',
    key,
    'bin',
    machineBinaryName(),
  );
  tried.push(binary);

  if (!fs.existsSync(binary) || !fs.statSync(binary).isFile()) {
    return { available: false, state, path: binary, tried };
  }
  return { available: true, state, path: binary, tried };
}

export function findExecutable(command, env = process.env) {
  const probe = process.platform === 'win32' ? ['where', [command]] : ['which', [command]];
  const result = spawnSync(probe[0], probe[1], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    env,
  });
  if (result.status !== 0) return null;
  return String(result.stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) || null;
}

export function machineBinaryVersion(binary, env = process.env) {
  const result = spawnSync(binary, ['--version'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  if (result.status !== 0) return null;
  const output = String(result.stdout || result.stderr || '').trim();
  const match = output.match(/(?:^|\s)(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)(?:\s|$)/);
  return match?.[1] || null;
}

export function machineRuntimeStatus(env = process.env) {
  const managed = managedMachineResolution(env);
  const cargo = findExecutable('cargo', env);
  return {
    schema: MACHINE_RUNTIME_SCHEMA,
    manager: 'agentsam',
    runtime_root: machineRuntimeRoot(env),
    state_path: machineRuntimeStatePath(env),
    installed: managed.available,
    current_version: managed.state?.current_version || null,
    binary: managed.path,
    source: managed.state?.source || null,
    installed_at_iso: managed.state?.installed_at_iso || null,
    stable_alias: machineManagedAliasPath(env),
    cargo: { available: Boolean(cargo), path: cargo },
  };
}

export function discoverLatestMachineVersion(env = process.env) {
  const cargo = findExecutable('cargo', env);
  if (!cargo) {
    const error = new Error('Cargo is required to install the current agentsam-machine crates.io distribution.');
    error.code = 'AGENTSAM_MACHINE_CARGO_MISSING';
    throw error;
  }

  const result = spawnSync(cargo, ['search', MACHINE_PACKAGE, '--limit', '1'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env,
  });
  if (result.status !== 0) {
    const error = new Error(
      String(result.stderr || '').trim() ||
      'Unable to resolve latest ' + MACHINE_PACKAGE + ' version from crates.io.',
    );
    error.code = 'AGENTSAM_MACHINE_REGISTRY_LOOKUP_FAILED';
    throw error;
  }

  const match = String(result.stdout || '').match(/^agentsam-machine-cli\s*=\s*"([^"]+)"/m);
  if (!match) {
    const error = new Error('Unable to parse crates.io version for ' + MACHINE_PACKAGE + '.');
    error.code = 'AGENTSAM_MACHINE_REGISTRY_PARSE_FAILED';
    throw error;
  }
  return match[1];
}

function writeCurrentState(version, env = process.env, details = {}) {
  const root = machineRuntimeRoot(env);
  fs.mkdirSync(root, { recursive: true });
  const state = {
    schema: MACHINE_RUNTIME_SCHEMA,
    manager: 'agentsam',
    package: MACHINE_PACKAGE,
    current_version: version,
    source: 'crates.io',
    installed_at_iso: new Date().toISOString(),
    ...details,
  };
  const target = machineRuntimeStatePath(env);
  const temp = target + '.tmp-' + process.pid;
  fs.writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, target);
  return state;
}

function syncManagedAlias(binary, env = process.env) {
  const alias = machineManagedAliasPath(env);
  fs.mkdirSync(path.dirname(alias), { recursive: true });
  const stage = fs.mkdtempSync(path.join(path.dirname(alias), '.alias-'));
  const replacement = path.join(stage, path.basename(alias));
  try {
    if (process.platform === 'win32') fs.copyFileSync(binary, replacement);
    else fs.symlinkSync(binary, replacement);
    fs.renameSync(replacement, alias);
  } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  return alias;
}

/** Explicitly install both signed components from one verified desktop release.
 * Release key includes the component digests: same semver with changed bytes
 * never overwrites a previous installation, and old runtime trees remain.
 */
export function installBundledMachine({ env = process.env, force = false, write = () => {},
  platform = process.platform, arch = process.arch, find = findDesktopApp, run = spawnSync } = {}) {
  const bundle = resolveBundledNativeRuntime({ platform, arch, find, run });
  if (!bundle.available) {
    if (BUNDLE_ABSENCE.includes(bundle.reason)) return null;
    throw Error(bundle.reason);
  }
  return installVerifiedNativeRuntime(bundle, { env, force, write });
}

function installAvailableNativeMachine({ env, force, write, ...options }) {
  const candidate = resolveNativeSources(options);
  if (candidate.available) return installVerifiedNativeRuntime(candidate, { env, force, write });
  if (!BUNDLE_ABSENCE.includes(candidate.reason)) throw Error(candidate.reason);
  if (['desktop-bundle', 'npm-sdk'].includes(readMachineRuntimeState(env)?.source)) {
    throw Error('managed-native-source-unavailable: reinstall the matching AgentSam release or explicitly select a legacy Machine version');
  }
  return null;
}

function installVerifiedNativeRuntime(bundle, { env, force, write }) {
  const version = bundle.provenance.machine_version;
  const key = version + (bundle.source === 'npm-sdk' ? '-sdk.' + bundle.sdkVersion + '.' : '-bundle.') + bundle.machineSha256.slice(0, 16) + '.' + bundle.sha256.slice(0, 16);
  const root = machineRuntimeRoot(env);
  const versions = path.join(root, 'versions');
  const finalRoot = path.join(versions, key);
  const finalBinary = path.join(finalRoot, 'bin', machineBinaryName());
  const finalAppServer = path.join(finalRoot, 'bin', APP_SERVER_NAME);
  fs.mkdirSync(versions, { recursive: true });
  const check = () => regularExecutable(finalBinary) && regularExecutable(finalAppServer) &&
    sha256(finalBinary) === bundle.machineSha256 && sha256(finalAppServer) === bundle.sha256;
  let changed = false;
  if (!check()) {
    if (fs.existsSync(finalRoot)) throw Error('managed-native-release-integrity-failed: repair the damaged release directory before installing');
    const stage = fs.mkdtempSync(path.join(root, '.install-bundle-'));
    try {
      const bin = path.join(stage, 'bin');
      fs.mkdirSync(bin, { mode: 0o700 });
      for (const [source, name, digest] of [[bundle.machine, machineBinaryName(), bundle.machineSha256], [bundle.path, APP_SERVER_NAME, bundle.sha256]]) {
        const destination = path.join(bin, name);
        fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
        fs.chmodSync(destination, 0o755);
        if (sha256(destination) !== digest) throw Error('native-release-copy-integrity-failed:' + name);
      }
      fs.renameSync(stage, finalRoot);
      changed = true;
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }
  const previous = readMachineRuntimeState(env);
  if (!changed && previous?.runtime_key === key && previous?.app_server?.sha256 === bundle.sha256 && !force) {
    const alias = syncManagedAlias(finalBinary, env);
    return { changed: false, version, binary: finalBinary, alias, state: previous, source: 'already-current' };
  }
  const state = writeCurrentState(version, env, { source: bundle.source, runtime_key: key, ...(bundle.sdkVersion ? { sdk_version: bundle.sdkVersion } : {}),
    machine_sha256: bundle.machineSha256, app_server: { sha256: bundle.sha256, provenance: bundle.provenance },
    previous_runtime_key: previous ? versionDirectory(previous) : null });
  const alias = syncManagedAlias(finalBinary, env);
  write('Verified native release: Machine ' + version + ', App Server ' + bundle.version + '\n');
  return { changed: changed || previous?.runtime_key !== key, version, binary: finalBinary, alias, state, source: bundle.source };
}

export function installManagedMachine({
  env = process.env,
  version = null,
  force = false,
  write = () => {},
  ...options
} = {}) {
  if (!version) {
    const bundled = installAvailableNativeMachine({ env, force, write, ...options });
    if (bundled) return bundled;
  }
  const cargo = findExecutable('cargo', env);
  if (!cargo) {
    const error = new Error(
      'Cargo is required by the current Machine distribution. Install Rust/Cargo, then rerun agentsam machine install.',
    );
    error.code = 'AGENTSAM_MACHINE_CARGO_MISSING';
    throw error;
  }

  const desired = version || discoverLatestMachineVersion(env);
  if (!SEMVER.test(desired)) throw Error('invalid-machine-runtime-version');
  const root = machineRuntimeRoot(env);
  const versionsRoot = path.join(root, 'versions');
  const finalRoot = path.join(versionsRoot, desired);
  const finalBinary = path.join(finalRoot, 'bin', machineBinaryName());
  fs.mkdirSync(versionsRoot, { recursive: true });

  if (!force && fs.existsSync(finalBinary)) {
    const actual = machineBinaryVersion(finalBinary, env);
    if (actual === desired) {
      const state = writeCurrentState(desired, env);
      const alias = syncManagedAlias(finalBinary, env);
      return { changed: false, version: desired, binary: finalBinary, alias, state, source: 'managed-cache' };
    }
  }

  const stage = fs.mkdtempSync(path.join(root, '.install-'));
  write('Installing ' + MACHINE_PACKAGE + '@' + desired + ' from crates.io…\n');

  const result = spawnSync(
    cargo,
    ['install', MACHINE_PACKAGE, '--root', stage, '--version', desired, '--locked', '--force'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env },
  );
  if (result.status !== 0) {
    fs.rmSync(stage, { recursive: true, force: true });
    const error = new Error(
      String(result.stderr || result.stdout || '').trim() ||
      'cargo install failed for ' + MACHINE_PACKAGE + '@' + desired,
    );
    error.code = 'AGENTSAM_MACHINE_INSTALL_FAILED';
    throw error;
  }

  const stagedBinary = path.join(stage, 'bin', machineBinaryName());
  if (!fs.existsSync(stagedBinary)) {
    fs.rmSync(stage, { recursive: true, force: true });
    const error = new Error('cargo install completed without ' + machineBinaryName());
    error.code = 'AGENTSAM_MACHINE_INSTALL_BINARY_MISSING';
    throw error;
  }

  const actual = machineBinaryVersion(stagedBinary, env);
  if (actual !== desired) {
    fs.rmSync(stage, { recursive: true, force: true });
    const error = new Error(
      'installed Machine version mismatch: expected ' + desired + ', received ' + (actual || 'unknown'),
    );
    error.code = 'AGENTSAM_MACHINE_INSTALL_VERSION_MISMATCH';
    throw error;
  }

  if (fs.existsSync(finalRoot)) fs.rmSync(finalRoot, { recursive: true, force: true });
  fs.renameSync(stage, finalRoot);
  const state = writeCurrentState(desired, env);
  const alias = syncManagedAlias(finalBinary, env);
  return { changed: true, version: desired, binary: finalBinary, alias, state, source: 'crates.io' };
}

export function updateManagedMachine({
  env = process.env,
  force = false,
  write = () => {},
  ...options
} = {}) {
  const bundled = installAvailableNativeMachine({ env, force, write, ...options });
  if (bundled) return bundled;
  const latest = discoverLatestMachineVersion(env);
  const status = machineRuntimeStatus(env);
  if (!force && status.installed && status.current_version === latest) {
    return {
      changed: false,
      version: latest,
      binary: status.binary,
      alias: machineManagedAliasPath(env),
      state: readMachineRuntimeState(env),
      source: 'already-current',
    };
  }
  return installManagedMachine({ env, version: latest, force, write });
}
