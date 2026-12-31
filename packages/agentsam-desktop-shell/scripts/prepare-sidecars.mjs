#!/usr/bin/env node
import { chmodSync, copyFileSync, existsSync, mkdirSync, realpathSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { agentsamdBuildLdflags } from '../../../src/go/build-metadata.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(SHELL_ROOT, '../..');
const GO_RUNTIME = path.join(REPO_ROOT, 'apps/agentsam-go-worker/runtime');
const OUT_DIR = path.join(SHELL_ROOT, 'src-tauri/binaries');

const { values: flags } = parseArgs({
  args: process.argv.slice(2),
  options: {
    target: { type: 'string' },
    'node-sidecar': { type: 'string' },
  },
  allowPositionals: false,
  strict: true,
});


function fail(message) {
  console.error('[prepare-sidecars] ERROR:', message);
  process.exit(1);
}

function rustHostTriple() {
  const explicit =
    flags.target ||
    process.env.CARGO_BUILD_TARGET ||
    process.env.TAURI_ENV_TARGET_TRIPLE;
  if (explicit) return explicit.trim();

  const r = spawnSync('rustc', ['-vV'], { encoding: 'utf8' });
  if (r.status !== 0) fail('rustc -vV failed; pass --target <rust-target-triple>');
  const match = String(r.stdout || '').match(/^host:\s*(\S+)/m);
  if (!match) fail('could not resolve Rust host target triple');
  return match[1];
}

function goTarget(triple) {
  const table = {
    'aarch64-apple-darwin': ['darwin', 'arm64'],
    'x86_64-apple-darwin': ['darwin', 'amd64'],
    'aarch64-pc-windows-msvc': ['windows', 'arm64'],
    'x86_64-pc-windows-msvc': ['windows', 'amd64'],
    'aarch64-unknown-linux-gnu': ['linux', 'arm64'],
    'x86_64-unknown-linux-gnu': ['linux', 'amd64'],
  };
  return table[triple] || null;
}

const target = rustHostTriple();
const mapped = goTarget(target);
if (!mapped) fail('unsupported Tauri target for agentsamd sidecar: ' + target);
if (!existsSync(path.join(GO_RUNTIME, 'go.mod'))) fail('missing Go runtime: ' + GO_RUNTIME);

mkdirSync(OUT_DIR, { recursive: true });
const [goos, goarch] = mapped;
const ext = goos === 'windows' ? '.exe' : '';
const output = path.join(OUT_DIR, 'agentsamd-' + target + ext);

console.log('[prepare-sidecars] building agentsamd for ' + target + ' (' + goos + '/' + goarch + ')');
const r = spawnSync(
  'go',
  ['build', '-trimpath', '-buildvcs=false', '-ldflags', agentsamdBuildLdflags(REPO_ROOT, GO_RUNTIME), '-o', output, './cmd/agentsamd'],
  {
    cwd: GO_RUNTIME,
    stdio: 'inherit',
    env: {
      ...process.env,
      GOOS: goos,
      GOARCH: goarch,
      CGO_ENABLED: '0',
    },
  },
);
if (r.status !== 0) process.exit(r.status || 1);
console.log('[prepare-sidecars] ready: ' + output);

// Rust daemon sidecar: the same agentsam.runtime.v1 protocol implemented by
// native/agentsam-machine (bin `agentsam-machine`, subcommand `daemon-serve`).
// Go remains the invisible default for user123; this binary only runs when an
// advanced user selects the Rust daemon in Runtime settings, and terminal
// sessions then record daemon_implementation='rust'. Like the Go sidecar it
// is required: a build that cannot produce it fails here instead of silently
// shipping a desktop whose Rust choice can never work.
const RUST_DAEMON_MANIFEST = path.join(REPO_ROOT, 'native/agentsam-machine/Cargo.toml');
if (!existsSync(RUST_DAEMON_MANIFEST)) fail('missing Rust daemon crate: ' + RUST_DAEMON_MANIFEST);
console.log('[prepare-sidecars] building agentsamd-rust for ' + target);
const cargo = spawnSync(
  'cargo',
  [
    'build', '--release', '--locked',
    '--manifest-path', RUST_DAEMON_MANIFEST,
    '-p', 'agentsam-machine-cli', '--bin', 'agentsam-machine',
    '--target', target,
  ],
  { stdio: 'inherit', env: process.env },
);
if (cargo.status !== 0) {
  fail('Rust daemon build failed (exit ' + cargo.status + ') for ' + target
    + '; install the Rust target (rustup target add ' + target + ') and its linker, then rebuild');
}
const cargoTargetDir = process.env.CARGO_TARGET_DIR
  ? path.resolve(process.env.CARGO_TARGET_DIR)
  : path.join(REPO_ROOT, 'native/agentsam-machine/target');
const rustBuilt = path.join(cargoTargetDir, target, 'release', 'agentsam-machine' + ext);
if (!existsSync(rustBuilt)) fail('Rust daemon binary not found after build: ' + rustBuilt);
const rustOutput = path.join(OUT_DIR, 'agentsamd-rust-' + target + ext);
copyFileSync(rustBuilt, rustOutput);
if (goos !== 'windows') chmodSync(rustOutput, 0o755);
console.log('[prepare-sidecars] ready: ' + rustOutput);

// The native app protocol is one executable; MCP/RMCP are linked libraries,
// not separately installed daemons. It is required for the AgentSam bundle.
console.log('[prepare-sidecars] building agentsam-app-server for ' + target);
const appServerBuild = spawnSync('cargo', [
  'build', '--release', '--locked', '--manifest-path', RUST_DAEMON_MANIFEST,
  '-p', 'agentsam-app-server', '--bin', 'agentsam-app-server', '--target', target,
], { stdio: 'inherit', env: process.env });
if (appServerBuild.status !== 0) fail('native app-server build failed for ' + target);
const appServerBuilt = path.join(cargoTargetDir, target, 'release', 'agentsam-app-server' + ext);
if (!existsSync(appServerBuilt)) fail('native app-server binary not found: ' + appServerBuilt);
const appServerOutput = path.join(OUT_DIR, 'agentsam-app-server-' + target + ext);
copyFileSync(appServerBuilt, appServerOutput);
if (goos !== 'windows') chmodSync(appServerOutput, 0o755);
// Signed resource provenance. Record the Cargo-lock digest here; executable
// digests are measured AFTER signing by verify-app-bundle (signing changes bytes).
const cargoMeta = spawnSync('cargo', ['metadata', '--locked', '--no-deps', '--format-version', '1', '--manifest-path', RUST_DAEMON_MANIFEST], { encoding: 'utf8' });
const source = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' });
const dirty = spawnSync('git', ['status', '--porcelain', '--', 'native/agentsam-machine'], { cwd: REPO_ROOT, encoding: 'utf8' });
if (cargoMeta.status !== 0 || source.status !== 0 || dirty.status !== 0) fail('cannot establish native app-server build provenance');
const appPackage = JSON.parse(cargoMeta.stdout).packages.find(pkg => pkg.name === 'agentsam-app-server');
const machinePackage = JSON.parse(cargoMeta.stdout).packages.find(pkg => pkg.name === 'agentsam-machine-cli');
if (!appPackage || !machinePackage) fail('native package metadata missing');
const provenanceDir = path.join(SHELL_ROOT, 'src-tauri/generated/runtime/native');
mkdirSync(provenanceDir, { recursive: true });
writeFileSync(path.join(provenanceDir, 'app-server.json'), JSON.stringify({
  schema: 'agentsam.native.app-server.v1', version: appPackage.version, machine_version: machinePackage.version, target,
  source_commit: source.stdout.trim(), source_dirty: Boolean(dirty.stdout.trim()),
  cargo_lock_sha256: createHash('sha256').update(readFileSync(path.join(path.dirname(RUST_DAEMON_MANIFEST), 'Cargo.lock'))).digest('hex'),
}, null, 2) + '\n');
console.log('[prepare-sidecars] ready: ' + appServerOutput);



// The JS bridges are part of the packaged desktop product. Bundle a Node
// runtime for the TARGET platform so customers do not need Node installed.
// Native-host builds can reuse process.execPath; cross-target builds pass
// --node-sidecar pointing at a target-compatible Node binary.
const nodeHostTriples = {
  'darwin:arm64': 'aarch64-apple-darwin',
  'darwin:x64': 'x86_64-apple-darwin',
  'win32:arm64': 'aarch64-pc-windows-msvc',
  'win32:x64': 'x86_64-pc-windows-msvc',
  'linux:arm64': 'aarch64-unknown-linux-gnu',
  'linux:x64': 'x86_64-unknown-linux-gnu',
};
const currentNodeTarget = nodeHostTriples[process.platform + ':' + process.arch] || null;
let nodeSource = flags['node-sidecar']
  ? path.resolve(flags['node-sidecar'])
  : null;
if (!nodeSource) {
  if (currentNodeTarget !== target) {
    fail('cross-target desktop build requires --node-sidecar <path> for ' + target
      + ' (current Node target is ' + (currentNodeTarget || 'unknown') + ')');
  }
  nodeSource = realpathSync(process.execPath);
}
if (!existsSync(nodeSource)) fail('Node sidecar not found: ' + nodeSource);
const nodeOutput = path.join(OUT_DIR, 'node-' + target + ext);
copyFileSync(nodeSource, nodeOutput);
if (goos !== 'windows') chmodSync(nodeOutput, 0o755);
console.log('[prepare-sidecars] bundled node runtime: ' + nodeOutput);

// Swift island (macOS menu bar extra + notification actions). Built only for
// darwin targets on a darwin host with a Swift toolchain; build-brand only
// bundles it (externalBin) when this step produced the binary, and the shell
// falls back to its Tauri tray when it is absent. Ad-hoc signing is the
// shipping identity: Tauri signs the sidecar with the app, and the island
// reports its real notification authorization at runtime either way.
if (goos === 'darwin' && process.platform === 'darwin') {
  const swiftArch = target.startsWith('aarch64-') ? 'arm64' : 'x86_64';
  const islandDir = path.join(SHELL_ROOT, 'swift-island');
  const probe = spawnSync('swift', ['--version'], { encoding: 'utf8' });
  if (probe.status !== 0) {
    console.log('[prepare-sidecars] swift toolchain not found; Swift island not bundled (tray fallback)');
  } else {
    console.log('[prepare-sidecars] building Swift island for ' + target);
    const build = spawnSync(
      'swift',
      ['build', '--package-path', islandDir, '-c', 'release', '--arch', swiftArch],
      { stdio: 'inherit' },
    );
    if (build.status !== 0) fail('Swift island build failed (exit ' + build.status + ')');
    const candidates = [
      path.join(islandDir, '.build', swiftArch + '-apple-macosx', 'release', 'agentsam-swift-island'),
      path.join(islandDir, '.build', 'release', 'agentsam-swift-island'),
    ];
    const built = candidates.find((candidate) => existsSync(candidate));
    if (!built) fail('Swift island binary not found after build: ' + candidates.join(', '));
    const islandOutput = path.join(OUT_DIR, 'agentsam-swift-island-' + target);
    copyFileSync(built, islandOutput);
    chmodSync(islandOutput, 0o755);
    console.log('[prepare-sidecars] bundled Swift island: ' + islandOutput);

    // RC native helper (device key / SMAppService / power assertions).
    // Same darwin+toolchain gating as the island; build-brand bundles it
    // (externalBin) only when produced here, and scripts/stage-rc-helper.mjs
    // installs the LaunchAgents plist + re-signs inside-out post-bundle.
    // Absence is reported truthfully by helper status, never faked.
    const helperDir = path.join(SHELL_ROOT, 'swift-rc-helper');
    console.log('[prepare-sidecars] building RC native helper for ' + target);
    const helperBuild = spawnSync(
      'swift',
      ['build', '--package-path', helperDir, '-c', 'release', '--arch', swiftArch],
      { stdio: 'inherit' },
    );
    if (helperBuild.status !== 0) fail('RC native helper build failed (exit ' + helperBuild.status + ')');
    const helperCandidates = [
      path.join(helperDir, '.build', swiftArch + '-apple-macosx', 'release', 'agentsam-rc-helper'),
      path.join(helperDir, '.build', 'release', 'agentsam-rc-helper'),
    ];
    const helperBuilt = helperCandidates.find((candidate) => existsSync(candidate));
    if (!helperBuilt) fail('RC native helper binary not found after build: ' + helperCandidates.join(', '));
    const helperOutput = path.join(OUT_DIR, 'agentsam-rc-helper-' + target);
    copyFileSync(helperBuilt, helperOutput);
    chmodSync(helperOutput, 0o755);
    console.log('[prepare-sidecars] bundled RC native helper: ' + helperOutput);
  }
}
