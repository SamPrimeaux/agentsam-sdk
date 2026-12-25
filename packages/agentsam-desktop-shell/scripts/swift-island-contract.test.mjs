import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.resolve(HERE, '..');
const REPO = path.resolve(SHELL, '../..');
const read = (...parts) => readFileSync(path.join(...parts), 'utf8');

const swiftCore = read(SHELL, 'swift-island/Sources/AgentSamIslandCore/Bridge.swift');
const swiftApp = read(SHELL, 'swift-island/Sources/AgentSamIsland/main.swift');
const rustHost = read(SHELL, 'src-tauri/src/swift_island.rs');
const rustPermissions = read(SHELL, 'src-tauri/src/macos_permissions.rs');
const registry = read(
  REPO,
  'apps/local-studio/frontend/src/lib/commands/native-commands.ts',
);

function quotedIds(block) {
  return [...block.matchAll(/"([a-z][a-z0-9_.]*)"/g)].map((m) => m[1]);
}

function swiftAllowlist() {
  const block = swiftCore.match(/allowlist: Set<String> = \[([\s\S]*?)\]/);
  assert.ok(block, 'Swift allowlist not found');
  return quotedIds(block[1]).sort();
}

function rustAllowlist() {
  const block = rustHost.match(/ALLOWED_COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/);
  assert.ok(block, 'Rust ALLOWED_COMMANDS not found');
  return quotedIds(block[1]).sort();
}

test('Swift and Rust allowlists match exactly', () => {
  assert.deepEqual(swiftAllowlist(), rustAllowlist());
});

test('every island command exists in the frontend registry', () => {
  const registryIds = new Set(
    [...registry.matchAll(/\{ id: "([a-z][a-z0-9_.]*)"/g)].map((m) => m[1]),
  );
  assert.ok(registryIds.size > 10, 'registry parse failed');
  for (const command of swiftAllowlist()) {
    assert.ok(registryIds.has(command), `${command} not in native-commands.ts registry`);
  }
});

test('quick capture converges on the existing hotkey command, not a new one', () => {
  assert.ok(swiftAllowlist().includes('chat.quick_capture'));
  const quickCapture = read(SHELL, 'src-tauri/src/quick_capture.rs');
  assert.match(quickCapture, /COMMAND: &str = "chat\.quick_capture"/);
  assert.match(rustHost, /quick_capture::trigger/);
});

test('bridge protocol version and message types agree across languages', () => {
  assert.match(swiftCore, /static let version = 1/);
  for (const type of ['state', 'notify', 'shutdown']) {
    assert.ok(swiftCore.includes(`case "${type}"`), `Swift missing host message ${type}`);
    assert.ok(rustHost.includes(`"type": "${type}"`) || type === 'shutdown');
  }
  for (const type of ['ready', 'status', 'command', 'host_action', 'notification_action', 'notification_result', 'error']) {
    assert.ok(swiftCore.includes(`type: "${type}"`), `Swift missing event ${type}`);
  }
  // Rust checks v on the raw JSON value before decoding the tagged enum
  // (serde cannot flatten an internally tagged enum); Swift checks wire.v.
  assert.match(rustHost, /value\.get\("v"\)\.and_then\(serde_json::Value::as_u64\) != Some\(1\)/);
  assert.match(swiftCore, /wire\.v == Bridge\.version/);
});

test('island holds no auth, session, or tool state', () => {
  const forbidden = /keychain|oauth|token|password|credential|agentsamd|fetch\(|URLSession/i;
  assert.doesNotMatch(swiftCore, forbidden);
  assert.doesNotMatch(swiftApp, forbidden);
});

test('notifications guard the bundle identity instead of trapping', () => {
  assert.match(swiftApp, /Bundle\.main\.bundleIdentifier != nil/);
  assert.match(swiftApp, /UNUserNotificationCenter\.current\(\)/);
  assert.match(swiftCore, /case unavailable/);
});

test('packaging bundles the island only when built, tray fallback otherwise', () => {
  const prepare = read(SHELL, 'scripts/prepare-sidecars.mjs');
  const buildBrand = read(SHELL, 'scripts/build-brand.mjs');
  assert.match(prepare, /agentsam-swift-island-/);
  assert.match(prepare, /tray fallback/);
  assert.match(buildBrand, /swiftIslandSidecar \? \['binaries\/agentsam-swift-island'\] : \[\]/);
  assert.match(rustHost, /remove_tray_by_id/);
  assert.match(rustHost, /setup_tray/);
});

test('permission menu ids agree across Swift island and Rust owner', () => {
  for (const id of ['full_disk_access', 'automation_messages', 'notifications', 'login_items']) {
    assert.ok(swiftCore.includes(`"permission.${id}"`), `Swift missing permission.${id}`);
    assert.ok(rustPermissions.includes(`"${id}"`), `Rust owner missing ${id}`);
  }
  // Every pane deep-links Apple System Settings; no lookalike UI.
  assert.match(rustPermissions, /x-apple\.systempreferences:com\.apple\.preference\.security\?Privacy_AllFiles/);
  assert.match(rustPermissions, /Privacy_Automation/);
  assert.match(rustHost, /macos_permissions::handle_action/);
});
