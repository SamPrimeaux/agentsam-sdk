import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  classifyPackageRelease,
  inspectPackageSource,
  orderPackageReleaseCandidates,
  readGitReleaseSnapshot,
} from '../../scripts/package-release-policy.mjs';

function source(state, dirtyFiles = []) {
  return { state, baseline: 'base', changedFiles: state === 'changed' ? ['src/index.js'] : [], dirtyFiles };
}

test('version-only package bumps do not become release candidates', () => {
  const result = classifyPackageRelease({
    version: '2.6.19',
    latest: '2.6.18',
    localPublished: false,
    source: source('unchanged'),
  });
  assert.deepEqual(result, {
    state: 'version_bumped_without_source_changes',
    candidate: false,
    reason: 'version changed but package source did not; likely an unrelated release-train bump',
  });
});

test('a package with source changes and its own version bump is releasable', () => {
  const result = classifyPackageRelease({
    version: '0.4.0',
    latest: '0.3.2',
    localPublished: false,
    source: source('changed'),
  });
  assert.equal(result.state, 'changed_candidate');
  assert.equal(result.candidate, true);
});

test('source changes without a version bump require only that package to bump', () => {
  const result = classifyPackageRelease({
    version: '1.4.0',
    latest: '1.4.0',
    localPublished: true,
    source: source('changed'),
  });
  assert.equal(result.state, 'version_bump_required');
  assert.equal(result.candidate, false);
});

test('unknown npm provenance is blocked automatically but explicit selection can proceed', () => {
  const automatic = classifyPackageRelease({
    version: '1.2.0',
    latest: '1.1.0',
    localPublished: false,
    source: source('baseline_unknown'),
  });
  const explicit = classifyPackageRelease({
    version: '1.2.0',
    latest: '1.1.0',
    localPublished: false,
    source: source('baseline_unknown'),
    explicit: true,
  });
  assert.equal(automatic.candidate, false);
  assert.equal(automatic.state, 'blocked_baseline_unknown');
  assert.equal(explicit.candidate, true);
  assert.equal(explicit.state, 'explicit_candidate');
});


test('a published package with missing provenance is not assumed current', () => {
  const result = classifyPackageRelease({
    version: '1.1.0',
    latest: '1.1.0',
    localPublished: true,
    source: source('baseline_unknown'),
  });
  assert.equal(result.state, 'blocked_baseline_unknown');
  assert.equal(result.candidate, false);
});

test('dirty package files block even explicitly selected releases', () => {
  const result = classifyPackageRelease({
    version: '1.2.0',
    latest: '1.1.0',
    localPublished: false,
    source: source('changed', ['packages/example/src/index.js']),
    explicit: true,
  });
  assert.equal(result.candidate, false);
  assert.equal(result.state, 'blocked_dirty_worktree');
});

test('release ordering includes only selected candidates whose dependency range accepts the selected version', () => {
  const dependency = { name: '@inneranimalmedia/contracts', version: '2.7.0', internal_dependencies: {} };
  const consumer = {
    name: '@inneranimalmedia/workbench',
    version: '4.0.0',
    internal_dependencies: { '@inneranimalmedia/contracts': { version: '^2.6.0', group: 'dependencies' } },
  };
  const unrelated = { name: '@inneranimalmedia/theme', version: '1.0.0', internal_dependencies: {} };
  const result = orderPackageReleaseCandidates([consumer, unrelated, dependency]);
  assert.deepEqual(result.cycle, []);
  assert.deepEqual(result.ordered.map((item) => item.name), [
    '@inneranimalmedia/contracts',
    '@inneranimalmedia/theme',
    '@inneranimalmedia/workbench',
  ]);
});

test('Git source inspection ignores a manifest version-only bump and detects package code changes', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-package-release-'));
  try {
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['config', 'user.email', 'release-test@example.invalid'], { cwd: root });
    execFileSync('git', ['config', 'user.name', 'Release Test'], { cwd: root });
    fs.mkdirSync(path.join(root, 'packages/example/src'), { recursive: true });
    fs.writeFileSync(path.join(root, 'packages/example/package.json'), JSON.stringify({ name: '@inneranimalmedia/example', version: '1.0.0', description: 'fixture' }, null, 2));
    fs.writeFileSync(path.join(root, 'packages/example/src/index.js'), 'export const value = 1;\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'baseline'], { cwd: root });
    const baseline = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();

    const manifestPath = path.join(root, 'packages/example/package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    manifest.version = '1.0.1';
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'version only'], { cwd: root });
    let snapshot = readGitReleaseSnapshot(root);
    let evidence = inspectPackageSource({
      root,
      packagePath: 'packages/example',
      manifest,
      registry: { checked: true, latest: '1.0.0', latestGitHead: baseline },
      snapshot,
    });
    assert.equal(evidence.state, 'unchanged');
    assert.deepEqual(evidence.changedFiles, []);

    fs.writeFileSync(path.join(root, 'packages/example/src/index.js'), 'export const value = 2;\n');
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['commit', '-qm', 'source change'], { cwd: root });
    snapshot = readGitReleaseSnapshot(root);
    evidence = inspectPackageSource({
      root,
      packagePath: 'packages/example',
      manifest,
      registry: { checked: true, latest: '1.0.0', latestGitHead: baseline },
      snapshot,
    });
    assert.equal(evidence.state, 'changed');
    assert.deepEqual(evidence.changedFiles, ['packages/example/src/index.js']);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('exact published baseline and verified non-ancestor publication are compared safely', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-publication-baseline-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  try {
    git('init', '-q');
    git('config', 'user.email', 'release-test@example.invalid');
    git('config', 'user.name', 'Release Test');
    const manifest = { name: '@inneranimalmedia/example', version: '1.0.0' };
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify(manifest));
    fs.writeFileSync(path.join(root, 'index.js'), 'initial');
    git('add', '.'); git('commit', '-qm', 'base');
    const base = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'publication');
    fs.writeFileSync(path.join(root, 'index.js'), 'published');
    git('add', '.'); git('commit', '-qm', 'publication');
    const exact = git('rev-parse', 'HEAD');
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ ...manifest, version: '2.0.0' }));
    git('add', '.'); git('commit', '-qm', 'new latest');
    const latest = git('rev-parse', 'HEAD');
    git('checkout', '-qb', 'mainline', base);
    fs.writeFileSync(path.join(root, 'index.js'), 'published');
    git('add', '.'); git('commit', '-qm', 'squashed content');
    const snapshot = readGitReleaseSnapshot(root);
    const registry = { checked: true, localPublished: true, latest: '2.0.0', latestGitHead: latest, exactGitHead: exact };
    const evidence = inspectPackageSource({ root, packagePath: '.', manifest, registry, snapshot });
    assert.equal(evidence.baseline, exact);
    assert.equal(evidence.state, 'unchanged');
    assert.equal(inspectPackageSource({ root, packagePath: '.', manifest, registry: { ...registry, exactGitHead: latest }, snapshot }).state, 'baseline_not_ancestor');
    assert.equal(inspectPackageSource({ root, packagePath: '.', manifest, registry: { ...registry, exactGitHead: null }, snapshot }).state, 'baseline_unknown');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
