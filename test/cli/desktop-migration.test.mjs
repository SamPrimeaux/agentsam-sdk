import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DESKTOP_BUNDLE_ID as CURRENT, LEGACY_DESKTOP_BUNDLE_ID as LEGACY,
  inspectAgentSamDesktopMigration, launchDesktop, runDesktopOpen,
} from '../../src/cli/desktop-launch.js';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-migration-fixture-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = (id, ...parts) => path.join(home, 'Library', 'Application Support', id, ...parts);
  const webkit = id => path.join(home, 'Library', 'WebKit', id);
  const pref = id => path.join(home, 'Library', 'Preferences', id + '.plist');
  const dir = value => fs.mkdirSync(value, { recursive: true });
  const file = value => { dir(path.dirname(value)); fs.writeFileSync(value, 'sentinel-secret'); };
  const inspect = fsImpl => inspectAgentSamDesktopMigration({ platform: 'darwin', home, fsImpl });
  return { home, root, webkit, pref, dir, file, inspect };
}

test('clean and current-only data allow a cutover check, not authentication proof', t => {
  const f = fixture(t);
  assert.equal(f.inspect().status, 'clean');
  assert.equal(f.inspect().safeToSwitchBundleIdentity, true);
  f.dir(f.root(CURRENT, 'cad', 'projects'));
  assert.equal(f.inspect().status, 'current_state_only');
  assert.equal(f.inspect().keychain.state, 'not_probed');
  assert.equal(f.inspect().processQuiescence.state, 'not_verified');
  assert.equal(f.inspect().readOnly, true);
});

test('legacy app data, WebKit and preferences are detected without reading them', t => {
  const f = fixture(t);
  f.file(f.root(LEGACY, 'identity.sqlite'));
  f.file(f.root(LEGACY, '.agentsam', 'content-grants.json'));
  f.dir(f.root(LEGACY, '.agentsam', 'content-library'));
  f.dir(f.root(LEGACY, 'cad', 'projects'));
  f.file(f.root(LEGACY, 'browser', 'chrome-profile', 'Cookies'));
  f.file(f.root(LEGACY, 'private-unknown-name'));
  f.file(path.join(f.webkit(LEGACY), 'Cookies.sqlite'));
  f.file(f.pref(LEGACY));
  const listings = [];
  // No readFile/copy/mkdir/delete methods are available. Sensitive subtrees
  // must not be enumerated, and unknown names never leave the preflight.
  const result = f.inspect({
    lstatSync: value => fs.lstatSync(value),
    readdirSync: (value, options) => {
      listings.push(value);
      assert.equal(value, f.root(LEGACY));
      return fs.readdirSync(value, options);
    },
  });
  assert.deepEqual(listings, [f.root(LEGACY)]);
  assert.equal(result.status, 'migration_required');
  assert.equal(result.safeToSwitchBundleIdentity, false);
  assert.deepEqual(result.stores.map(store => store.legacy.state), ['present', 'present', 'present']);
  const byId = Object.fromEntries(result.components.map(entry => [entry.id, entry]));
  assert.equal(byId.identity_database.legacy.state, 'present');
  assert.equal(byId.chrome_profile.legacy.state, 'present');
  assert.equal(byId.content_grants.legacy.state, 'present');
  assert.equal(byId.cad_projects.legacy.state, 'present');
  assert.equal(result.stores[0].legacy.unknownEntryCount, 1);
  assert.doesNotMatch(JSON.stringify(result), /sentinel-secret|private-unknown-name|Cookies.sqlite/);
  assert.equal(fs.readFileSync(f.root(LEGACY, 'identity.sqlite'), 'utf8'), 'sentinel-secret');
  assert.equal(fs.existsSync(f.root(CURRENT)), false);
});

test('existing data under competing bundle identities is a hard conflict', t => {
  const f = fixture(t);
  f.file(f.root(LEGACY, 'cad', 'projects', 'old.json'));
  f.file(f.root(CURRENT, 'cad', 'projects', 'new.json'));
  const report = f.inspect();
  assert.equal(report.status, 'conflict');
  assert.equal(report.safeToSwitchBundleIdentity, false);
  assert.match(report.next, /both data trees intact/);
});

test('ephemeral handoffs alone do not imply a durable migration', t => {
  const f = fixture(t);
  f.file(f.root(LEGACY, 'handoffs', 'expired-token.json'));
  const report = f.inspect();
  assert.equal(report.stores[0].legacy.state, 'handoffs_only');
  assert.equal(report.status, 'clean');
  assert.equal(report.safeToSwitchBundleIdentity, true);
  assert.equal(fs.existsSync(f.root(LEGACY, 'handoffs', 'expired-token.json')), true);
});

test('symlink ancestors and inaccessible metadata fail closed', t => {
  const f = fixture(t);
  const elsewhere = path.join(f.home, 'elsewhere');
  f.dir(elsewhere);
  fs.symlinkSync(elsewhere, path.join(f.home, 'Library'));
  const report = f.inspect();
  assert.equal(report.status, 'inspection_blocked');
  assert.equal(report.stores[0].legacy.state, 'symlink');
  assert.equal(report.safeToSwitchBundleIdentity, false);
  const denied = f.inspect({
    lstatSync: () => { throw Object.assign(new Error('private-path-detail'), { code: 'EACCES' }); },
    readdirSync: () => assert.fail('must not enumerate on access denial'),
  });
  assert.equal(denied.status, 'inspection_blocked');
  assert.doesNotMatch(JSON.stringify(denied), /private-path-detail/);
});

test('renamed bundle launch is blocked before creating handoff or invoking LaunchServices', t => {
  const f = fixture(t);
  f.dir(f.root(LEGACY, 'cad', 'projects'));
  assert.throws(() => launchDesktop({
    home: f.home, projectDir: '/tmp/example', platform: 'darwin',
    find: () => '/Applications/AgentSam.app',
    run: () => assert.fail('must not request desktop launch'),
  }), error => error.code === 'desktop_state_migration_required' && /migration-status/.test(error.message));
  assert.equal(fs.existsSync(f.root(CURRENT)), false);
  // The actual old bundle can still be selected and launched with a private
  // per-bundle handoff. Never migrate an old handoff into the renamed app.
  const calls = [];
  launchDesktop({
    home: f.home, projectDir: '/tmp/example', platform: 'darwin',
    find: ({ bundleId }) => bundleId === LEGACY ? '/Applications/AgentSam.app' : null,
    token: 'a'.repeat(64), run: (cmd, args) => calls.push({ cmd, args }),
  });
  assert.equal(calls[0].cmd, 'open');
  assert.ok(fs.existsSync(f.root(LEGACY, 'handoffs', 'a'.repeat(64) + '.json')));
  assert.equal(fs.existsSync(f.root(CURRENT)), false);
});

test('migration-status emits one JSON document and nonzero for release gates', t => {
  const f = fixture(t);
  f.dir(f.root(LEGACY, '.agentsam', 'content-library'));
  const output = [];
  const options = {
    launch: () => assert.fail('preflight must not launch any app'),
    migration: () => f.inspect(), write: text => output.push(text),
    writeError: text => assert.fail(text),
  };
  assert.equal(runDesktopOpen(['--migration-status', '--json'], options), 1);
  assert.equal(output.length, 1);
  assert.equal(JSON.parse(output.pop()).status, 'migration_required');
  assert.equal(runDesktopOpen(['--migration-status', '.', '--json'], options), 2);
  assert.equal(JSON.parse(output.pop()).code, 'invalid_open_option');
});
