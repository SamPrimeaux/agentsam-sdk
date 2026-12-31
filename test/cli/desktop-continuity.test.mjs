import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspectDesktopContinuity, prepareDesktopContinuity, rollbackDesktopContinuity, verifyDesktopContinuityCandidate, CURRENT_BUNDLE_ID as CURRENT, LEGACY_BUNDLE_ID as LEGACY } from '../../src/cli/desktop-continuity.js';
import { inspectAgentSamDesktopMigration, launchDesktop, runDesktopOpen } from '../../src/cli/desktop-launch.js';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-continuity-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const parent = path.join(home, 'Library/Application Support');
  const legacy = path.join(parent, LEGACY), current = path.join(parent, CURRENT);
  const marker = path.join(parent, '.' + CURRENT + '.bundle-continuity.json');
  const receipt = () => inspectDesktopContinuity({ home });
  const inspect = () => inspectAgentSamDesktopMigration({ home, platform: 'darwin' });
  fs.mkdirSync(path.join(legacy, 'cad/projects'), { recursive: true });
  fs.writeFileSync(path.join(legacy, 'identity.sqlite'), 'opaque synthetic data');
  const appPath = path.join(home, 'AgentSam.app');
  fs.mkdirSync(appPath);
  const options = { home, platform: 'darwin', appPath, acknowledgeOSReauthentication: true,
    verify: () => {}, quiesce: () => {} };
  return { home, legacy, current, marker, receipt, inspect, options };
}

test('signed explicit continuity records a private root identity without copying opaque state', t => {
  const f = fixture(t);
  const before = fs.statSync(f.legacy);
  const result = prepareDesktopContinuity(f.options);
  assert.equal(result.status, 'prepared');
  assert.equal(result.mode, 'retain_legacy');
  assert.equal(result.stateCopied, false);
  assert.equal(f.inspect().status, 'migration_prepared');
  assert.equal(f.inspect().safeToSwitchBundleIdentity, true);
  assert.equal(fs.statSync(f.marker).mode & 0o777, 0o600);
  assert.ok(!fs.existsSync(f.current));
  assert.equal(fs.statSync(f.legacy).ino, before.ino);
  assert.equal(fs.readFileSync(path.join(f.legacy, 'identity.sqlite'), 'utf8'), 'opaque synthetic data');
  assert.doesNotMatch(fs.readFileSync(f.marker, 'utf8'), /opaque synthetic data|identity.sqlite/);
  assert.throws(() => prepareDesktopContinuity(f.options), /marker-prepared/);
});

test('prepared launch requires the signed continuity contract and blocks legacy app before explicit rollback', t => {
  const f = fixture(t);
  prepareDesktopContinuity(f.options);
  let launched = false;
  const common = { home: f.home, platform: 'darwin', migrationPreflight: f.inspect,
    find: () => '/Applications/AgentSam.app', run: () => { launched = true; } };
  assert.throws(() => launchDesktop({ ...common, verifyContinuityCandidate: () => { throw Error('unsigned'); } }), /does not contain/);
  assert.equal(launched, false);
  launchDesktop({ ...common, verifyContinuityCandidate: () => {} });
  assert.equal(launched, true);
  assert.throws(() => launchDesktop({ ...common, find: ({ bundleId }) => bundleId === LEGACY ? '/Applications/AgentSam.app' : null }), /Roll back/);
  const result = rollbackDesktopContinuity(f.options);
  assert.equal(result.status, 'rolled_back');
  assert.equal(result.appRestored, false);
  assert.ok(!fs.existsSync(f.marker));
  assert.equal(f.inspect().status, 'migration_required');
  assert.equal(fs.readFileSync(path.join(f.legacy, 'identity.sqlite'), 'utf8'), 'opaque synthetic data');
});

test('conflicting destination, changed legacy inode, symlink and bad marker all fail closed', t => {
  const f = fixture(t);
  fs.mkdirSync(f.current);
  fs.writeFileSync(path.join(f.current, 'state'), 'must preserve');
  assert.throws(() => prepareDesktopContinuity(f.options), /conflicting-current-state/);
  assert.ok(!fs.existsSync(f.marker));
  fs.rmSync(f.current, { recursive: true });
  prepareDesktopContinuity(f.options);
  fs.mkdirSync(f.current);
  fs.writeFileSync(path.join(f.current, 'state'), 'must preserve');
  assert.equal(f.receipt().status, 'conflict');
  assert.throws(() => rollbackDesktopContinuity(f.options), /marker-conflict/);
  fs.rmSync(f.current, { recursive: true });
  fs.renameSync(f.legacy, f.legacy + '.backup');
  fs.mkdirSync(f.legacy);
  assert.equal(f.receipt().status, 'invalid');
  assert.throws(() => rollbackDesktopContinuity(f.options), /marker-invalid/);
  fs.unlinkSync(f.marker);
  fs.symlinkSync(path.join(f.legacy + '.backup', 'identity.sqlite'), f.marker);
  assert.equal(f.receipt().status, 'invalid');
});

test('missing explicit acknowledgment, bad signing or running app cannot create a marker', t => {
  const f = fixture(t);
  assert.throws(() => prepareDesktopContinuity({ ...f.options, acknowledgeOSReauthentication: false }), /explicit-os-reauthentication/);
  assert.throws(() => prepareDesktopContinuity({ ...f.options, verify: () => { throw Error('not signed'); } }), /not signed/);
  assert.throws(() => prepareDesktopContinuity({ ...f.options, quiesce: () => { throw Error('running'); } }), /running/);
  assert.ok(!fs.existsSync(f.marker));
});

test('verify requires signed first-party bundle and continuity contract, not just a renamed app', () => {
  const calls = [];
  const run = (command, args) => { calls.push([command, args]); return { status: 0, stdout: 'agentsam.desktop.bundle-continuity.v1' }; };
  verifyDesktopContinuityCandidate('/tmp/AgentSam.app', run);
  assert.match(calls[0][1].join(' '), /identifier "com.inneranimalmedia.agentsam".*976AFBHK78/);
  assert.match(calls[1][1].join(' '), /AgentSamDesktopContinuityContract/);
  assert.throws(() => verifyDesktopContinuityCandidate('/tmp/AgentSam.app', () => ({ status: 1 })), /signature-invalid/);
  assert.throws(() => verifyDesktopContinuityCandidate('/tmp/AgentSam.app', () => ({ status: 0, stdout: '' })), /contract-missing/);
});

test('CLI preparation/rollback emit results and never launch an app', t => {
  const f = fixture(t);
  const output = [];
  const options = { migration: f.inspect, prepare: args => prepareDesktopContinuity({ ...f.options, ...args }),
    rollback: () => rollbackDesktopContinuity(f.options), launch: () => assert.fail('must not launch'), write: text => output.push(JSON.parse(text)) };
  assert.equal(runDesktopOpen(['--prepare-identity-migration','--app',f.options.appPath,'--acknowledge-os-reauthentication','--json'], options), 0);
  assert.equal(output[0].status, 'prepared');
  assert.equal(runDesktopOpen(['--rollback-identity-migration','--json'], options), 0);
  assert.equal(output[1].status, 'rolled_back');
});
