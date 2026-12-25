import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stagePlan, RC_SERVICE_LABEL } from './stage-rc-helper.mjs';
import { resolveSigningIdentity } from './signing-identity.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHELL = path.resolve(HERE, '..');
const read = (...parts) => readFileSync(path.join(...parts), 'utf8');

const swiftCore = read(SHELL, 'swift-rc-helper/Sources/AgentSamRCHelperCore/Protocol.swift');
const swiftKeyStore = read(SHELL, 'swift-rc-helper/Sources/AgentSamRCHelper/KeyStore.swift');
const swiftService = read(SHELL, 'swift-rc-helper/Sources/AgentSamRCHelper/ServiceAndPower.swift');
const rustContract = read(SHELL, 'src-tauri/src/rc_helper.rs');
const plist = read(SHELL, 'swift-rc-helper/launchd/com.inneranimalmedia.agentsam-rc.plist');
const islandCore = read(SHELL, 'swift-island/Sources/AgentSamIslandCore/Bridge.swift');

function quotedIds(block) {
  return [...block.matchAll(/"([a-z][a-z0-9_.]*)"/g)].map((m) => m[1]);
}

test('Swift and Rust command allowlists match exactly', () => {
  const swift = quotedIds(swiftCore.match(/allowlist: Set<String> = \[([\s\S]*?)\]/)[1]).sort();
  const rust = quotedIds(rustContract.match(/ALLOWED_COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/)[1]).sort();
  assert.deepEqual(swift, rust);
  assert.deepEqual(swift, [
    'key.ensure', 'key.sign', 'key.status',
    'power.hold', 'power.release',
    'service.register', 'service.status', 'service.unregister',
  ]);
});

test('status vocabulary agrees across languages', () => {
  for (const value of [
    'secure_enclave', 'keychain', 'unavailable',
    'not_registered', 'enabled', 'requires_approval', 'not_found',
    'developer_id', 'ad_hoc', 'unsigned', 'unknown',
  ]) {
    assert.ok(swiftCore.includes('"' + value + '"'), 'Swift missing ' + value);
  }
  for (const variant of [
    'SecureEnclave', 'Keychain', 'Unavailable',
    'NotRegistered', 'Enabled', 'RequiresApproval', 'NotFound',
    'DeveloperId', 'AdHoc', 'Unsigned', 'Unknown',
  ]) {
    assert.ok(rustContract.includes(variant), 'Rust missing ' + variant);
  }
  assert.match(swiftCore, /static let version = 1/);
  assert.match(rustContract, /HELPER_BRIDGE_VERSION: u32 = 1/);
});

test('service label and plist agree everywhere', () => {
  assert.equal(RC_SERVICE_LABEL, 'com.inneranimalmedia.agentsam-rc');
  assert.ok(swiftCore.includes('"com.inneranimalmedia.agentsam-rc"'));
  assert.ok(rustContract.includes('"com.inneranimalmedia.agentsam-rc"'));
  assert.match(plist, /<string>com\.inneranimalmedia\.agentsam-rc<\/string>/);
  assert.match(plist, /<string>Contents\/MacOS\/agentsam-rc-helper<\/string>/);
});

test('key store never falls back to plaintext file storage', () => {
  assert.match(swiftKeyStore, /SecureEnclave\.P256\.Signing\.PrivateKey/);
  assert.match(swiftKeyStore, /SecKeyCreateRandomKey/);
  assert.doesNotMatch(swiftKeyStore, /FileManager|write\(to:|rawRepresentation.*Data\(\)/);
  // Private material members never appear in public JWK encoding.
  assert.doesNotMatch(swiftCore, /"d":/);
});

test('service lifecycle reports requiresApproval and ad-hoc truth', () => {
  assert.match(swiftService, /SMAppService\.agent\(plistName:/);
  assert.match(swiftService, /case \.requiresApproval: return \.requiresApproval/);
  assert.match(swiftService, /kSecCodeInfoTeamIdentifier/);
  assert.match(swiftService, /IOPMAssertionCreateWithName/);
  assert.match(swiftService, /kIOPMAssertionTypePreventUserIdleSystemSleep/);
});

test('island stays presentation-only; helper is the auth owner', () => {
  const forbidden = /keychain|oauth|token|password|credential|agentsamd|fetch\(|URLSession/i;
  assert.doesNotMatch(islandCore, forbidden);
});

test('stage plan signs inside-out and targets LaunchAgents', () => {
  const plan = stagePlan({ app: '/tmp/AgentSam.app', helper: '/tmp/agentsam-rc-helper' });
  assert.equal(plan.helperDest, '/tmp/AgentSam.app/Contents/MacOS/agentsam-rc-helper');
  assert.equal(
    plan.plistDest,
    '/tmp/AgentSam.app/Contents/Library/LaunchAgents/com.inneranimalmedia.agentsam-rc.plist',
  );
  assert.deepEqual(plan.signOrder, ['helper', 'app']);
  assert.equal(plan.identity, resolveSigningIdentity().identity);
});
