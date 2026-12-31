import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { requiredBundleEntries, verifyAppBundle } from './verify-app-bundle.mjs';

const SHELL = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(path.join(SHELL, 'manifests/local-studio.json'), 'utf8'));
const RC = manifest.native.background_services.find((service) => service.mechanism === 'smappservice');

// A fake bundle on disk, and a `run` that plays plutil and codesign.
function fakeApp({ omit = [], plist = {}, info = {}, signed = true, entitled = ['app', 'agentsamd'], wrongTeam, wrongIdentifier } = {}) {
  const app = path.join(mkdtempSync(path.join(tmpdir(), 'bundle-')), 'AgentSam.app');
  const { executables, launchAgents } = requiredBundleEntries(manifest);
  for (const entry of executables.filter((e) => !omit.includes(e.id))) {
    const file = path.join(app, entry.path);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '#!/bin/sh\n' + entry.id + '\n');
    chmodSync(file, 0o755);
  }
  const provenance = path.join(app, 'Contents/Resources/runtime/native/app-server.json');
  if (!omit.includes('app-server-provenance')) {
    mkdirSync(path.dirname(provenance), { recursive: true });
    writeFileSync(provenance, JSON.stringify({ schema: 'agentsam.native.app-server.v1', version: '0.1.0', machine_version: '0.1.1', target: 'aarch64-apple-darwin', source_commit: 'a'.repeat(40), source_dirty: false, cargo_lock_sha256: 'b'.repeat(64) }));
  }
  const plists = new Map();
  for (const agent of launchAgents.filter((a) => !omit.includes(a.id))) {
    const file = path.join(app, agent.path);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'plist');
    plists.set(file, { Label: agent.label, BundleProgram: agent.program, ...plist });
  }
  mkdirSync(path.join(app, 'Contents/MacOS'), { recursive: true });
  writeFileSync(path.join(app, 'Contents/MacOS/AgentSam'), 'app');
  const infoFile = path.join(app, 'Contents/Info.plist');
  mkdirSync(path.dirname(infoFile), { recursive: true });
  writeFileSync(infoFile, 'plist');
  plists.set(infoFile, { CFBundleIdentifier: manifest.bundle_identifier, CFBundleShortVersionString: manifest.version, CFBundleExecutable: 'AgentSam', NSAppleEventsUsageDescription: 'sends iMessages', AgentSamDesktopContinuityContract: 'agentsam.desktop.bundle-continuity.v1', ...info });
  const run = (command, args) => {
    if (command === 'plutil') return { status: 0, stdout: JSON.stringify(plists.get(args.at(-1))) };
    if (command === 'codesign' && args.includes('--verbose=4')) {
      const name = path.basename(args.at(-1));
      const declared = manifest.native.sidecars.find(sidecar => sidecar.id === name);
      const id = name === 'AgentSam.app' ? manifest.bundle_identifier :
        declared?.macos_signing_suffix ? manifest.bundle_identifier + '.' + declared.macos_signing_suffix : name;
      return { status: 0, stderr: 'Identifier=' + (wrongIdentifier === name ? 'unrelated' : id) +
        '\nTeamIdentifier=' + (wrongTeam === name ? 'OTHERTEAM' : 'TESTTEAM') + '\n' };
    }
    if (command === 'codesign' && args[0] === '-d') {
      const id = args.at(-1).endsWith('/agentsamd') ? 'agentsamd' : 'app';
      return { status: 0, stdout: entitled.includes(id) ? '<key>com.apple.security.automation.apple-events</key>' : '' };
    }
    if (command === 'codesign') return { status: signed ? 0 : 1, stdout: '' };
    throw new Error('unexpected ' + command);
  };
  return { app, run };
}

test('the required entries come from the manifest, not a second list', () => {
  const { executables, launchAgents } = requiredBundleEntries(manifest);
  assert.ok(executables.some((e) => e.path === 'Contents/MacOS/agentsam-rc-helper'));
  assert.ok(!executables.some((e) => e.id === 'agentsam-swift-island'), 'optional sidecars are not required');
  assert.deepEqual(launchAgents.map((a) => a.id), ['agentsam-rc']);
  assert.equal(launchAgents[0].path, 'Contents/Library/LaunchAgents/' + RC.plist);
  assert.deepEqual(requiredBundleEntries({}), { executables: [], launchAgents: [] });
});

test('a complete, signed bundle passes and records digests only', () => {
  const { app, run } = fakeApp();
  const result = verifyAppBundle({ appPath: app, manifest, run });
  rmSync(path.dirname(app), { recursive: true, force: true });
  assert.deepEqual(result.problems, []);
  assert.equal(result.ok, true);
  assert.match(result.evidence.executables['agentsam-rc-helper'], /^[0-9a-f]{64}$/);
  assert.equal(result.evidence.signature_valid, true);
  assert.equal(result.evidence.app_server.version, '0.1.0');
  assert.match(result.evidence.executables['agentsam-app-server'], /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(result.evidence), /Authority|@/);
});

test('a bundle missing the RC helper or its LaunchAgents plist fails by name', () => {
  for (const [omit, pattern] of [
    [['agentsam-app-server'], /required sidecar missing from the app: agentsam-app-server/],
    [['app-server-provenance'], /app-server build provenance missing or invalid/],
    [['agentsam-rc-helper'], /required sidecar missing from the app: agentsam-rc-helper/],
    [['agentsam-rc'], /background-service file missing for agentsam-rc/],
  ]) {
    const { app, run } = fakeApp({ omit });
    const result = verifyAppBundle({ appPath: app, manifest, run });
    rmSync(path.dirname(app), { recursive: true, force: true });
    assert.equal(result.ok, false);
    assert.match(result.problems.join(';'), pattern);
  }
});

test('plist, identity, version and signature mismatches are all reported', () => {
  const { app, run } = fakeApp({
    plist: { Label: 'com.example.wrong', BundleProgram: 'Contents/MacOS/other' },
    info: { CFBundleIdentifier: 'com.example.app', CFBundleShortVersionString: '0.0.1' },
    signed: false,
  });
  const result = verifyAppBundle({ appPath: app, manifest, run });
  rmSync(path.dirname(app), { recursive: true, force: true });
  const text = result.problems.join(';');
  assert.match(text, /plist Label is com\.example\.wrong/);
  assert.match(text, /BundleProgram is Contents\/MacOS\/other/);
  assert.match(text, /bundle identifier is com\.example\.app/);
  assert.match(text, /app version is 0\.0\.1/);
  assert.match(text, /codesign --verify --deep --strict failed/);
  assert.equal(result.evidence.signature_valid, false);
});

test('the daemon sends iMessages, so the app needs the Apple-events entitlement and usage string', () => {
  const ok = fakeApp();
  const good = verifyAppBundle({ appPath: ok.app, manifest, run: ok.run });
  rmSync(path.dirname(ok.app), { recursive: true, force: true });
  assert.deepEqual(good.problems, []);
  assert.deepEqual(good.evidence.apple_events_entitlement, { app: true, agentsamd: true });

  const bad = fakeApp({ entitled: ['app'], info: { NSAppleEventsUsageDescription: '' } });
  const result = verifyAppBundle({ appPath: bad.app, manifest, run: bad.run });
  rmSync(path.dirname(bad.app), { recursive: true, force: true });
  const text = result.problems.join(';');
  assert.match(text, /no NSAppleEventsUsageDescription/);
  assert.match(text, /agentsamd is signed without com\.apple\.security\.automation\.apple-events/);
  assert.doesNotMatch(text, /app is signed without/);
});

test('the verifier refuses a nested executable with a foreign signing team or wrong first-party identifier', () => {
  const { app, run } = fakeApp({ wrongTeam: 'node', wrongIdentifier: 'agentsam-rc-helper' });
  const result = verifyAppBundle({ appPath: app, manifest, run });
  rmSync(path.dirname(app), { recursive: true, force: true });
  assert.equal(result.ok, false);
  assert.match(result.problems.join(';'), /node signing team does not match/);
  assert.match(result.problems.join(';'), /agentsam-rc-helper signing identifier does not match/);
});
