import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  cleanInstallEnvironment,
  ensureNpmDependencies,
  hiddenLockfileMatches,
  npmInstallFingerprint,
} from './npm-dependencies.mjs';

function fixture() {
  const cwd = fsTemp();
  const packages = {
    '': { name: 'fixture', version: '1.0.0' },
    'node_modules/example': { version: '1.0.0', resolved: 'https://registry.npmjs.org/example/-/example-1.0.0.tgz', integrity: 'sha512-example' },
    'node_modules/optional-platform': { version: '1.0.0', optional: true },
  };
  writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({ name: 'fixture', version: '1.0.0' }));
  writeFileSync(path.join(cwd, 'package-lock.json'), JSON.stringify({ name: 'fixture', lockfileVersion: 3, packages }, null, 2));
  mkdirSync(path.join(cwd, 'node_modules/example'), { recursive: true });
  writeFileSync(path.join(cwd, 'node_modules/example/package.json'), JSON.stringify({ name: 'example', version: '1.0.0' }));
  writeHiddenLock(cwd, packages);
  return { cwd, packages };
}

function fsTemp() {
  return requireTemp();
}

function requireTemp() {
  const directory = path.join(os.tmpdir(), `agentsam-npm-cache-${process.pid}-${Math.random().toString(16).slice(2)}`);
  mkdirSync(directory, { recursive: true });
  return directory;
}

function writeHiddenLock(cwd, packages) {
  writeFileSync(path.join(cwd, 'node_modules/.package-lock.json'), JSON.stringify({ lockfileVersion: 3, packages }, null, 2));
}

function cleanup(cwd) {
  rmSync(cwd, { recursive: true, force: true });
}

test('clean install environment removes inherited npm allow-scripts without mutating the caller', () => {
  const source = { PATH: '/usr/bin', npm_config_allow_scripts: 'esbuild', NPM_CONFIG_ALLOW_SCRIPTS: 'fsevents', CI: 'true' };
  assert.deepEqual(cleanInstallEnvironment(source), { PATH: '/usr/bin', CI: 'true' });
  assert.equal(source.npm_config_allow_scripts, 'esbuild');
});

test('existing npm hidden lockfile can seed a reusable install marker without reinstalling', () => {
  const { cwd } = fixture();
  try {
    assert.equal(hiddenLockfileMatches({ cwd, requiredPaths: ['node_modules/example/package.json'] }), true);
    const calls = [];
    const result = ensureNpmDependencies({ cwd, requiredPaths: ['node_modules/example/package.json'], npmVersion: '10.9.11', run: (...args) => calls.push(args), log: () => {} });
    assert.equal(result.reused, true);
    assert.equal(result.adopted, true);
    assert.equal(calls.length, 0);
    assert.equal(JSON.parse(readFileSync(path.join(cwd, 'node_modules/.agentsam-install.json'), 'utf8')).fingerprint, result.fingerprint);
  } finally { cleanup(cwd); }
});

test('matching lockfile marker reuses dependencies; a lockfile change triggers npm ci', () => {
  const { cwd, packages } = fixture();
  try {
    const calls = [];
    const run = (program, args, options) => {
      calls.push({ program, args, options });
      const lock = JSON.parse(readFileSync(path.join(cwd, 'package-lock.json'), 'utf8'));
      mkdirSync(path.join(cwd, 'node_modules/example'), { recursive: true });
      writeFileSync(path.join(cwd, 'node_modules/example/package.json'), JSON.stringify({ name: 'example', version: lock.packages['node_modules/example'].version }));
      writeHiddenLock(cwd, lock.packages);
    };
    const first = ensureNpmDependencies({ cwd, requiredPaths: ['node_modules/example/package.json'], npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(first.installed, false, 'the pre-existing matching tree should be adopted');
    const second = ensureNpmDependencies({ cwd, requiredPaths: ['node_modules/example/package.json'], npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(second.reused, true);
    assert.equal(calls.length, 0);

    const lockPath = path.join(cwd, 'package-lock.json');
    const lock = JSON.parse(readFileSync(lockPath, 'utf8'));
    lock.packages['node_modules/example'].version = '1.1.0';
    writeFileSync(lockPath, JSON.stringify(lock, null, 2));
    const third = ensureNpmDependencies({ cwd, requiredPaths: ['node_modules/example/package.json'], npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(third.installed, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].args.includes('--prefer-offline'));
    assert.ok(calls[0].args.includes('--fetch-retries=4'));
    assert.ok(calls[0].args.includes('--fetch-timeout=120000'));
    assert.equal(JSON.parse(readFileSync(path.join(cwd, 'node_modules/.package-lock.json'), 'utf8')).packages['node_modules/example'].version, '1.1.0');
  } finally { cleanup(cwd); }
});

test('clean CI installs never reuse an existing local dependency tree', () => {
  const { cwd, packages } = fixture();
  try {
    const calls = [];
    const run = (program, args, options) => {
      calls.push({ program, args, options });
      writeHiddenLock(cwd, packages);
    };
    const result = ensureNpmDependencies({ cwd, requiredPaths: ['node_modules/example/package.json'], environment: { CI: 'true' }, npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(result.installed, true);
    assert.equal(calls.length, 1);
  } finally { cleanup(cwd); }
});

test('fingerprint changes when lockfile, Node, or npm version changes', () => {
  const { cwd } = fixture();
  try {
    const base = npmInstallFingerprint({ cwd, npmVersion: '10.9.11', nodeVersion: 'v24.22.1' });
    assert.notEqual(npmInstallFingerprint({ cwd, npmVersion: '10.9.12', nodeVersion: 'v24.22.1' }), base);
    assert.notEqual(npmInstallFingerprint({ cwd, npmVersion: '10.9.11', nodeVersion: 'v24.22.2' }), base);
    const lockPath = path.join(cwd, 'package-lock.json');
    writeFileSync(lockPath, readFileSync(lockPath, 'utf8') + '\n');
    assert.notEqual(npmInstallFingerprint({ cwd, npmVersion: '10.9.11', nodeVersion: 'v24.22.1' }), base);
    const manifestPath = path.join(cwd, 'package.json');
    writeFileSync(manifestPath, JSON.stringify({ name: 'fixture', version: '1.0.1' }));
    assert.notEqual(npmInstallFingerprint({ cwd, npmVersion: '10.9.11', nodeVersion: 'v24.22.1' }), base);
  } finally { cleanup(cwd); }
});

test('symlinked node_modules is unlinked, never reused or installed through', () => {
  const { cwd, packages } = fixture();
  // Shared tree standing in for the monorepo root workspace node_modules.
  const shared = fsTemp();
  mkdirSync(path.join(shared, 'react'), { recursive: true });
  writeFileSync(path.join(shared, 'react/package.json'), JSON.stringify({ name: 'react', version: '19.3.0' }));
  rmSync(path.join(cwd, 'node_modules'), { recursive: true, force: true });
  symlinkSync(shared, path.join(cwd, 'node_modules'), 'dir');
  try {
    const calls = [];
    const run = (program, args, options) => {
      calls.push({ program, args, options });
      mkdirSync(path.join(cwd, 'node_modules/example'), { recursive: true });
      writeFileSync(path.join(cwd, 'node_modules/example/package.json'), JSON.stringify({ name: 'example', version: '1.0.0' }));
      writeHiddenLock(cwd, packages);
    };
    const result = ensureNpmDependencies({ cwd, requiredPaths: ['node_modules/example/package.json'], environment: { CI: 'true' }, npmVersion: '10.9.11', run, log: () => {} });
    assert.equal(result.installed, true);
    assert.equal(calls.length, 1);
    assert.equal(existsSync(path.join(shared, 'react/package.json')), true);
    assert.equal(existsSync(path.join(shared, 'example')), false);
    assert.equal(lstatSync(path.join(cwd, 'node_modules')).isSymbolicLink(), false);
  } finally { cleanup(cwd); cleanup(shared); }
});
