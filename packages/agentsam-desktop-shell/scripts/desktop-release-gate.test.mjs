import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureTauriConf } from './ensure-tauri-conf.mjs';

const shellRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scripts = JSON.parse(readFileSync(path.join(shellRoot, 'package.json'), 'utf8')).scripts;
const manifest = JSON.parse(readFileSync(path.join(shellRoot, 'manifests/local-studio.json'), 'utf8'));

test('desktop builds always rebuild every manifest-included application before building the host', () => {
  const command = scripts['build:desktop-assets'];
  assert.ok(manifest.included_apps?.length >= 4, 'expected real included application contracts');
  assert.match(command, /npm --prefix \.\.\/\.\.\/apps\/local-studio run build:included:all/);
  assert.match(command, /run build:desktop/);
  assert.ok(command.indexOf('build:included:all') < command.indexOf('build:desktop'),
    'included applications must rebuild before the desktop host');
  assert.ok(command.indexOf('build:desktop') < command.indexOf('sync-local-studio-dist'),
    'desktop assets must be synchronized only after the host build');
});

test('Local Studio rebuilds the shared navigation package before staging the desktop host', () => {
  const studioPackage = JSON.parse(readFileSync(path.resolve(shellRoot, '../../apps/local-studio/package.json'), 'utf8'));
  const settingsBuild = studioPackage.scripts['build:settings'];
  assert.match(studioPackage.scripts['build:nav'], /npm --prefix \.\.\/\.\.\/packages\/agentsam-nav run build/);
  assert.ok(settingsBuild.includes('npm run build:nav'), 'the Local Studio host must rebuild AgentSam navigation from source');
  assert.ok(settingsBuild.indexOf('npm run build:ide') < settingsBuild.indexOf('npm run build:nav'),
    'the shared React runtime must be aligned before the navigation bundle is built');
});

test('both installable bundles depend on the full mandatory desktop asset pipeline', () => {
  // `bundle` packages the exact app that bundle:app:local built and staged.
  assert.match(scripts.bundle, /^npm run bundle:app:local && bash scripts\/package-macos-dmg\.sh$/);
  for (const name of ['bundle:app:local', 'bundle:app']) {
    assert.match(scripts[name], /npm run build:desktop-assets/, name);
    assert.ok(scripts[name].indexOf('npm run build:desktop-assets') < scripts[name].indexOf('tauri build'), name);
  }
  assert.match(scripts.build, /npm run build:desktop-assets/);
});

test('legacy shell-only installer bypass explicitly refuses to produce an artifact', async () => {
  assert.match(scripts['bundle:shell-only'], /deny-stale-desktop-bundle\.mjs/);
  const { spawnSync } = await import('node:child_process');
  const result = spawnSync(process.execPath, [path.join(shellRoot, 'scripts/deny-stale-desktop-bundle.mjs')], {
    cwd: shellRoot,
    encoding: 'utf8',
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /stale.*assets|stale.*CAD/i);
});


test('the native app, desktop manifest, lockfiles and updater share the desktop release version', () => {
  const json = (relative) => JSON.parse(readFileSync(path.resolve(shellRoot, relative), 'utf8'));
  const pkg = json('package.json');
  const app = json('../../apps/local-studio/agentsam.app.json');
  const studioPackage = json('../../apps/local-studio/package.json');
  const studioLock = json('../../apps/local-studio/package-lock.json');
  ensureTauriConf();
  const tauri = json('src-tauri/tauri.conf.json');
  const shellLock = json('package-lock.json');
  const rootLock = json('../../package-lock.json');
  const version = pkg.version;
  assert.match(version, /^\d+\.\d+\.\d+$/, 'desktop version must be a release semver');
  for (const [name, actual] of Object.entries({
    desktopManifest: manifest.version,
    tauriConfig: tauri.version,
    desktopLock: shellLock.version,
    desktopLockRoot: shellLock.packages[''].version,
    rootWorkspaceLock: rootLock.packages['packages/agentsam-desktop-shell'].version,
  })) {
    assert.equal(actual, version, `${name} must match desktop version ${version}`);
  }
  assert.equal(app.version, studioPackage.version, 'Local Studio product manifest and host package must match independently of the desktop wrapper version');
  assert.equal(studioLock.version, studioPackage.version, 'Local Studio host package and lock must match independently of the desktop wrapper version');
  assert.equal(studioLock.packages[''].version, studioPackage.version, 'Local Studio lock root must match its host package');
  assert.equal(tauri.identifier, manifest.bundle_identifier);
  assert.ok(manifest.included_apps.includes('ecommerce-cms-agentsam'), 'the CMS editor must be included in the desktop bundle');
  assert.deepEqual(tauri.plugins.updater.endpoints, [
    'https://updates.inneranimalmedia.com/updates/local-studio/{{target}}/{{arch}}/{{current_version}}',
  ]);
});

test('connected desktop uses authenticated host authority, never a second Apps database', () => {
  assert.equal(manifest.auth.authority, 'service');
  assert.equal(manifest.auth.native_session, 'bearer');
  assert.equal(manifest.auth.session_store, 'os_secure_store');
  assert.match(manifest.auth.service_origin, /^https:\/\/[^/]+$/);
  assert.equal(manifest.auth.standalone_adapter, 'sqlite', 'SQLite is explicit standalone mode only');
  assert.equal(manifest.local_state.authority, 'device');
  assert.ok(manifest.local_state.roles.includes('cache'));
  assert.ok(manifest.local_state.roles.includes('workspace_state'));
  assert.ok(!manifest.local_state.roles.includes('apps'));
  assert.ok(!manifest.local_state.roles.includes('cms'));
  assert.equal(manifest.feature_flags.offline_shell, false);
});

test('Local Studio integrated chrome is generated and additional windows inherit it', () => {
  ensureTauriConf();
  const config = JSON.parse(readFileSync(path.join(shellRoot, 'src-tauri/tauri.conf.json'), 'utf8'));
  const generator = readFileSync(path.join(shellRoot, 'scripts/build-brand.mjs'), 'utf8');
  const menu = readFileSync(path.join(shellRoot, 'src-tauri/src/menu.rs'), 'utf8');
  assert.equal(manifest.feature_flags.integrated_titlebar, true);
  assert.match(generator, /integrated_titlebar === true/);
  assert.match(generator, /createUpdaterArtifacts:\s*true/);
  assert.equal(config.app.windows[0].titleBarStyle, 'Overlay');
  assert.equal(config.app.windows[0].hiddenTitle, true);
  assert.ok(config.app.windows[0].trafficLightPosition);
  assert.equal(config.bundle.createUpdaterArtifacts, true, 'desktop releases must produce signed Tauri updater artifacts');
  assert.match(menu, /WebviewWindowBuilder::from_config/);
});
