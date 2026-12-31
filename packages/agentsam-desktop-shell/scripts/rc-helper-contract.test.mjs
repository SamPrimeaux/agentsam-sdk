import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stagePlan, signArgs, stageRcHelper, nativeSigningPlan, RC_SERVICE_LABEL } from './stage-rc-helper.mjs';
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
    'platform.status', 'power.hold', 'power.release',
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

test('the manifest, plist, Swift and Rust all describe the same background services', () => {
  const manifest = JSON.parse(read(SHELL, 'manifests/local-studio.json'));
  const services = manifest.native.background_services;
  const rc = services.find((service) => service.mechanism === 'smappservice');
  assert.equal(rc.label, RC_SERVICE_LABEL);
  assert.equal(rc.plist, RC_SERVICE_LABEL + '.plist');
  assert.ok(rustContract.includes('"' + rc.plist + '"'), 'Rust looks for the declared plist name');
  assert.ok(rustContract.includes('"' + rc.sidecar + '"'), 'Rust launches the declared helper binary');
  assert.ok(plist.includes('<string>Contents/MacOS/' + rc.sidecar + '</string>'), 'plist runs the declared helper');

  const daemon = services.find((service) => service.mechanism === 'launchd_user_agent');
  const daemonRust = read(SHELL, 'src-tauri/src/commands/agentsamd.rs');
  assert.ok(daemonRust.includes('LAUNCH_LABEL: &str = "' + daemon.label + '"'), 'agentsamd.rs registers the declared launchd label');

  for (const service of services) {
    assert.ok(
      manifest.native.sidecars.some((sidecar) => sidecar.id === service.sidecar && service.platforms.every((os) => sidecar.required_on.includes(os))),
      service.id + ' program is a sidecar required on every platform of the service',
    );
  }
});

test('key store never falls back to plaintext file storage', () => {
  assert.match(swiftKeyStore, /SecureEnclave\.P256\.Signing\.PrivateKey/);
  assert.match(swiftKeyStore, /SecKeyCreateRandomKey/);
  assert.match(swiftKeyStore, /kSecAttrIsExtractable as String: false/);
  assert.doesNotMatch(swiftKeyStore, /SecItemDelete\(attributes/);
  assert.doesNotMatch(swiftKeyStore, /FileManager|write\(to:|rawRepresentation.*Data\(\)/);
  // Private material members never appear in public JWK encoding.
  assert.doesNotMatch(swiftCore, /"d":/);
});

test('service lifecycle reports requiresApproval and ad-hoc truth', () => {
  assert.match(swiftService, /SMAppService\.agent\(plistName:/);
  assert.match(swiftService, /case \.requiresApproval: return \.requiresApproval/);
  assert.match(swiftService, /kSecCodeInfoTeamIdentifier/);
  assert.match(swiftService, /IOPMAssertionCreateWithDescription/);
  assert.match(swiftService, /kIOPMAssertionTypePreventUserIdleSystemSleep/);
  assert.match(swiftService, /kIOPMAssertionTimeoutActionRelease/);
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
  assert.deepEqual(plan.signOrder, ['agentsamd', 'agentsamd-rust', 'agentsam-app-server', 'agentsam-swift-island', 'agentsam-rc-helper', 'app']);
  assert.equal(plan.identity, resolveSigningIdentity().identity);
});

test('re-signing keeps the hardened runtime and entitlements for real identities only', () => {
  assert.deepEqual(signArgs('ABCDEF', '/x.app'), [
    '--force', '--options', 'runtime', '--preserve-metadata=identifier,entitlements', '--sign', 'ABCDEF', '/x.app',
  ]);
  assert.deepEqual(signArgs('-', '/x.app'), ['--force', '--sign', '-', '/x.app']);
});

test('helper defaults to the copy already bundled, and the plist is the one Rust looks for', () => {
  const plan = stageRcHelper({ app: '/tmp/AgentSam.app', dryRun: true, identity: '-' });
  assert.equal(plan.helper, '/tmp/AgentSam.app/Contents/MacOS/agentsam-rc-helper');
  assert.equal(plan.helperDest, plan.helper);
  assert.ok(rustContract.includes('"' + path.basename(plan.plistDest) + '"'));
  assert.throws(() => stageRcHelper({ dryRun: true }), /--app is required/);
});

test('local bundle stages the LaunchAgent; release scripts are untouched', () => {
  const scripts = JSON.parse(read(SHELL, 'package.json')).scripts;
  assert.match(scripts['bundle:app:local'], /stage-rc-helper\.mjs --app src-tauri\/target\/release\/bundle\/macos\/AgentSam\.app$/);
  assert.ok(!scripts['bundle:app'].includes('stage-rc-helper'));
  assert.ok(!scripts.bundle.includes('stage-rc-helper'));
});

test('first-party executable identifiers are children of the new AgentSam bundle identity', () => {
  const plan = nativeSigningPlan('/x.app/Contents');
  assert.deepEqual(plan.map(p => p.identifier), [
    'com.inneranimalmedia.agentsam.daemon',
    'com.inneranimalmedia.agentsam.daemon.rust',
    'com.inneranimalmedia.agentsam.app-server',
    'com.inneranimalmedia.agentsam.island',
    'com.inneranimalmedia.agentsam.remote',
  ]);
  assert.ok(!plan.some(p => p.name === 'node'));
  assert.ok(plan.find(p => p.name === 'agentsam-rc-helper').required);
  assert.deepEqual(signArgs('ABCDEF', '/x', plan.find(p => p.name === 'agentsam-rc-helper').identifier), [
    '--force', '--options', 'runtime', '--preserve-metadata=entitlements',
    '--identifier', 'com.inneranimalmedia.agentsam.remote', '--sign', 'ABCDEF', '/x',
  ]);
});
