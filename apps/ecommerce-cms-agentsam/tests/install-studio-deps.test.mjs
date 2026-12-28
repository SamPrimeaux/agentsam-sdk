import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { cleanInstallEnvironment, checkoutSourcePackages, linkHostedSourcePackages, installStudioDependencies } from '../scripts/install-studio-deps.mjs';

function makePackage(cwd, name, requiredPackages) {
  mkdirSync(cwd, { recursive: true });
  const packages = { '': { name, version: '1.0.0' } };
  for (const packageName of requiredPackages) packages[`node_modules/${packageName}`] = { version: '1.0.0', resolved: `https://registry.npmjs.org/${packageName}/-/${packageName}-1.0.0.tgz`, integrity: `sha512-${packageName}` };
  const lock = { name, version: '1.0.0', lockfileVersion: 3, packages };
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name, version: '1.0.0' }));
  writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify(lock, null, 2));
  for (const packageName of requiredPackages) {
    const packageDirectory = path.join(cwd, 'node_modules', packageName);
    mkdirSync(packageDirectory, { recursive: true });
    writeFileSync(path.join(packageDirectory, 'package.json'), JSON.stringify({ name: packageName, version: '1.0.0' }));
  }
  writeFileSync(path.join(cwd, 'node_modules/.package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }, null, 2));
}

function makeFixture() {
  const appDirectory = mkdtempSync(path.join(os.tmpdir(), 'agentsam-ecommerce-install-'));
  makePackage(appDirectory, 'ecommerce-app', ['esbuild']);
  makePackage(path.join(appDirectory, 'frontend'), 'ecommerce-frontend', ['vite', 'react']);
  return appDirectory;
}

function clean(appDirectory) {
  rmSync(appDirectory, { recursive: true, force: true });
}

function fakeInstaller(calls) {
  return (program, args, options) => {
    calls.push({ program, args, options });
    const lock = JSON.parse(readFileSync(path.join(options.cwd, 'package-lock.json'), 'utf8'));
    const required = options.cwd.endsWith(`${path.sep}frontend`) ? ['vite', 'react'] : ['esbuild'];
    for (const name of required) {
      const directory = path.join(options.cwd, 'node_modules', name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(path.join(directory, 'package.json'), JSON.stringify({ name, version: lock.packages[`node_modules/${name}`].version }));
    }
    writeFileSync(path.join(options.cwd, 'node_modules/.package-lock.json'), JSON.stringify({ lockfileVersion: lock.lockfileVersion, packages: lock.packages }, null, 2));
  };
}

test('nested npm script strips inherited allow-scripts without mutating the caller', () => {
  const incoming = { PATH: '/usr/bin', npm_config_allow_scripts: 'esbuild', NPM_CONFIG_ALLOW_SCRIPTS: 'fsevents', npm_config_offline: 'true' };
  assert.deepEqual(cleanInstallEnvironment(incoming), { PATH: '/usr/bin', npm_config_offline: 'true' });
  assert.equal(incoming.npm_config_allow_scripts, 'esbuild');
});

test('studio installer clean-installs Ecommerce app and frontend in order when no verified tree exists', () => {
  const appDirectory = mkdtempSync(path.join(os.tmpdir(), 'agentsam-ecommerce-clean-'));
  mkdirSync(path.join(appDirectory, 'frontend'), { recursive: true });
  const appPackages = { '': { name: 'ecommerce-app', version: '1.0.0' }, 'node_modules/esbuild': { version: '1.0.0' } };
  const frontendPackages = { '': { name: 'ecommerce-frontend', version: '1.0.0' }, 'node_modules/vite': { version: '1.0.0' }, 'node_modules/react': { version: '1.0.0' } };
  writeFileSync(path.join(appDirectory, 'package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: appPackages }));
  writeFileSync(path.join(appDirectory, 'frontend/package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages: frontendPackages }));
  const calls = [];
  try {
    const results = installStudioDependencies({
      appDirectory,
      environment: { PATH: '/usr/bin', npm_config_allow_scripts: 'esbuild' },
      npmVersion: '10.9.11',
      run: fakeInstaller(calls),
      log: () => {},
    });
    assert.equal(results.length, 2);
    assert.deepEqual(calls.map(({ options }) => options.cwd), [appDirectory, path.join(appDirectory, 'frontend')]);
    for (const { program, args, options } of calls) {
      assert.ok(program === 'npm' || program === 'npm.cmd');
      assert.deepEqual(args, ['ci', '--ignore-scripts', '--no-audit', '--no-fund', '--prefer-offline', '--fetch-retries=4', '--fetch-timeout=120000']);
      assert.equal(options.env.npm_config_allow_scripts, undefined);
      assert.equal(options.stdio, 'inherit');
    }
  } finally { clean(appDirectory); }
});

test('studio installer reuses both matching app and frontend dependency trees', () => {
  const appDirectory = makeFixture();
  try {
    const calls = [];
    const results = installStudioDependencies({ appDirectory, environment: {}, npmVersion: '10.9.11', run: fakeInstaller(calls), log: () => {} });
    assert.equal(results.every((result) => result.reused), true);
    assert.equal(results.every((result) => result.adopted), true);
    assert.equal(calls.length, 0);
    const second = installStudioDependencies({ appDirectory, environment: {}, npmVersion: '10.9.11', run: fakeInstaller(calls), log: () => {} });
    assert.equal(second.every((result) => result.reused), true);
    assert.equal(second.some((result) => result.adopted), false);
    assert.equal(calls.length, 0);
  } finally { clean(appDirectory); }
});

test('studio installer invalidates only the changed package lock and CI forces clean installs', () => {
  const appDirectory = makeFixture();
  try {
    const calls = [];
    const run = fakeInstaller(calls);
    installStudioDependencies({ appDirectory, environment: {}, npmVersion: '10.9.11', run, log: () => {} });
    calls.length = 0;
    const frontendLock = path.join(appDirectory, 'frontend/package-lock.json');
    const lock = JSON.parse(readFileSync(frontendLock, 'utf8'));
    lock.packages['node_modules/vite'].version = '2.0.0';
    writeFileSync(frontendLock, JSON.stringify(lock, null, 2));
    const changed = installStudioDependencies({ appDirectory, environment: {}, npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(changed[0].reused, true);
    assert.equal(changed[1].installed, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].options.cwd, path.join(appDirectory, 'frontend'));
    calls.length = 0;
    const cleanCi = installStudioDependencies({ appDirectory, environment: { CI: 'true' }, npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(cleanCi.every((result) => result.installed), true);
    assert.equal(calls.length, 2);
  } finally { clean(appDirectory); }
});

test('studio installer unlinks a symlinked node_modules instead of installing through it', () => {
  const appDirectory = makeFixture();
  // Shared tree standing in for the monorepo root workspace node_modules.
  const shared = mkdtempSync(path.join(os.tmpdir(), 'agentsam-shared-root-'));
  mkdirSync(path.join(shared, 'react'), { recursive: true });
  writeFileSync(path.join(shared, 'react/package.json'), JSON.stringify({ name: 'react', version: '19.3.0' }));
  rmSync(path.join(appDirectory, 'node_modules'), { recursive: true, force: true });
  symlinkSync(shared, path.join(appDirectory, 'node_modules'), 'dir');
  try {
    const calls = [];
    const results = installStudioDependencies({
      appDirectory,
      environment: { CI: 'true' },
      npmVersion: '10.9.11',
      run: fakeInstaller(calls),
      log: () => {},
    });
    assert.equal(results.every((result) => result.installed), true);
    assert.equal(calls.length, 2);
    // The shared root tree is untouched and the app got its own real tree.
    assert.equal(existsSync(path.join(shared, 'react/package.json')), true);
    assert.equal(existsSync(path.join(shared, 'esbuild')), false);
    assert.equal(existsSync(path.join(shared, '.package-lock.json')), false);
    assert.equal(lstatSync(path.join(appDirectory, 'node_modules')).isSymbolicLink(), false);
    assert.equal(existsSync(path.join(appDirectory, 'node_modules/esbuild/package.json')), true);
  } finally { clean(appDirectory); clean(shared); }
});


test('hosted SDK checkout overlays exact source packages without changing standalone package manifests', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'ecommerce-source-overlay-'));
  try {
    const app = path.join(root, 'apps', 'ecommerce-cms-agentsam');
    mkdirSync(app, { recursive: true });
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({name:'@inneranimalmedia/agentsam-sdk'}));
    writeFileSync(path.join(app, 'package.json'), JSON.stringify({name:'@inneranimalmedia/ecommerce-cms-agentsam'}));
    for (const [name, relative] of [
      ['@inneranimalmedia/agentsam-provider-completeful','packages/providers/completeful'],
      ['@inneranimalmedia/agentsam-cms','packages/agentsam-cms'],
      ['@inneranimalmedia/agentsam-merch','packages/agentsam-merch'],
    ]) {
      const src=path.join(root,relative), installed=path.join(app,'node_modules',name);
      mkdirSync(src,{recursive:true}); mkdirSync(installed,{recursive:true});
      writeFileSync(path.join(src,'package.json'),JSON.stringify({name,version:'1.0.0'}));
      writeFileSync(path.join(installed,'package.json'),JSON.stringify({name,version:'0.1.0'}));
    }
    const standalone=path.join(root,'standalone');
    mkdirSync(standalone);
    assert.equal(checkoutSourcePackages(standalone),null);
    const checkout=checkoutSourcePackages(app);
    assert.equal(checkout.sources.length,3);
    const before=readFileSync(path.join(app,'package.json'),'utf8');
    linkHostedSourcePackages(app,checkout,()=>{});
    linkHostedSourcePackages(app,checkout,()=>{});
    for (const {name,source} of checkout.sources) assert.equal(realpathSync(path.join(app,'node_modules',name)),realpathSync(source));
    assert.equal(readFileSync(path.join(app,'package.json'),'utf8'),before);
  } finally { rmSync(root,{recursive:true,force:true}); }
});

test('a single clean source-build invocation installs each Ecommerce tree once; next run or changed input installs again', () => {
  const appDirectory = makeFixture();
  try {
    const calls=[];
    const opts={appDirectory,npmVersion:'10.9.11',run:fakeInstaller(calls),log:()=>{}};
    const env={CI:'true',AGENTSAM_INSTALL_RUN_ID:'11111111-1111-4111-8111-111111111111'};
    assert.ok(installStudioDependencies({...opts,environment:env}).every(row=>row.installed));
    assert.ok(installStudioDependencies({...opts,environment:env}).every(row=>row.reused));
    assert.equal(calls.length,2);
    const lockPath=path.join(appDirectory,'frontend/package-lock.json');
    const lock=JSON.parse(readFileSync(lockPath,'utf8'));
    lock.packages['node_modules/vite'].version='2.0.0';
    writeFileSync(lockPath,JSON.stringify(lock));
    const changed=installStudioDependencies({...opts,environment:env});
    assert.ok(changed[0].reused && changed[1].installed);
    assert.equal(calls.length,3);
    assert.ok(installStudioDependencies({...opts,environment:{...env,AGENTSAM_INSTALL_RUN_ID:'22222222-2222-4222-8222-222222222222'}}).every(row=>row.installed));
    assert.equal(calls.length,5);
  } finally {clean(appDirectory);}
});
