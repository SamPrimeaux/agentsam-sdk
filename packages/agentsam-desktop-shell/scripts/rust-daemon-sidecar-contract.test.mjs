import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ensureTauriConf } from './ensure-tauri-conf.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.resolve(HERE, '..');
const REPO = path.resolve(SHELL, '../..');
const read = (...parts) => readFileSync(path.join(...parts), 'utf8');

const prepare = read(HERE, 'prepare-sidecars.mjs');
const buildBrand = read(HERE, 'build-brand.mjs');
ensureTauriConf();
const tauriConf = JSON.parse(read(SHELL, 'src-tauri/tauri.conf.json'));
const agentsamdRs = read(SHELL, 'src-tauri/src/commands/agentsamd.rs');
const mainRs = read(SHELL, 'src-tauri/src/main.rs');
const runtimePage = read(
  REPO,
  'apps/local-studio/frontend/src/components/runtime/RuntimeManagerPage.tsx',
);

test('prepare-sidecars builds the Rust daemon as a required sidecar', () => {
  assert.match(prepare, /native\/agentsam-machine\/Cargo\.toml/);
  assert.match(prepare, /'-p', 'agentsam-machine-cli', '--bin', 'agentsam-machine'/);
  assert.match(prepare, /'agentsamd-rust-' \+ target \+ ext/);
  // Required like Go: failure exits the build, never silently ships without.
  assert.match(prepare, /fail\('Rust daemon build failed/);
  assert.doesNotMatch(prepare, /skip-rust|Rust daemon not bundled|Rust daemon.*fallback/i);
});

test('both Tauri config paths declare the Rust sidecar', () => {
  assert.ok(tauriConf.bundle.externalBin.includes('binaries/agentsamd'));
  assert.ok(tauriConf.bundle.externalBin.includes('binaries/agentsamd-rust'));
  assert.match(buildBrand, /'binaries\/agentsamd-rust',/);
});

test('app-server is mandatory and uses sealed provenance rather than separate MCP daemons', () => {
  assert.match(prepare, /'-p', 'agentsam-app-server', '--bin', 'agentsam-app-server'/);
  assert.match(prepare, /native app-server build failed/);
  assert.ok(tauriConf.bundle.externalBin.includes('binaries/agentsam-app-server'));
  assert.equal(tauriConf.bundle.resources['generated/runtime/native/app-server.json'], 'runtime/native/app-server.json');
  assert.ok(!tauriConf.bundle.externalBin.includes('binaries/agentsam-mcp'));
  assert.ok(!tauriConf.bundle.externalBin.includes('binaries/agentsam-rmcp-client'));
});

test('Go is the default daemon and Rust is an explicit persisted choice', () => {
  assert.match(agentsamdRs, /impl Default for DaemonImplementation \{\s*fn default\(\) -> Self \{\s*DaemonImplementation::Go/);
  assert.match(agentsamdRs, /desktop-daemon\.json/);
  assert.match(agentsamdRs, /"daemon-serve"\.into\(\), "--listen"\.into\(\)/);
  assert.match(agentsamdRs, /agentsamd_running_other_implementation/);
  assert.match(mainRs, /agentsamd::agentsamd_daemon_preference,/);
  assert.match(mainRs, /agentsamd::agentsamd_set_daemon_preference,/);
});

test('daemon choice is advanced-only in the Runtime page', () => {
  assert.match(runtimePage, /Advanced: local daemon/);
  assert.match(runtimePage, /Go \(default\)/);
  assert.match(runtimePage, /agentsamd_set_daemon_preference/);
});
