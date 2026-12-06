import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const publisher = path.join(root, 'scripts/sdk-release-publish.mjs');
const run = (...args) => spawnSync(process.execPath, [publisher, ...args], {
  cwd: root,
  encoding: 'utf8',
  env: { ...process.env, CI: '' },
});

test('default release plan is based on package source changes, not a shared SDK version', () => {
  const result = run('--plan');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /AGENTSAM_PACKAGE_RELEASE_PLAN changed-packages-only/);
  assert.doesNotMatch(result.stdout, /AGENTSAM_STABLE_RELEASE|AGENTSAM_INDEPENDENT_RELEASES/);
  const candidates = result.stdout.split('\n').filter((line) => /^\d{2} @inneranimalmedia\//.test(line));
  assert.ok(candidates.length > 0, 'the current checkout has independently changed packages to inspect');
  assert.ok(candidates.length < 64, 'unrelated public packages must not be pulled into a release');
  assert.doesNotMatch(candidates.join('\n'), /@inneranimalmedia\/ecommerce-cms-agentsam@/,
    'the Ecommerce product is managed by its own release workflow');
});

test('explicit package selection cannot pull unrelated packages into its release plan', () => {
  const result = run('--plan', '--package', '@inneranimalmedia/agentsam-sdk');
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /AGENTSAM_PACKAGE_RELEASE_PLAN explicit/);
  const candidates = result.stdout.split('\n').filter((line) => /^\d{2} @inneranimalmedia\//.test(line));
  assert.ok(candidates.every((line) => line.includes('@inneranimalmedia/agentsam-sdk@')));
  assert.doesNotMatch(candidates.join('\n'), /@inneranimalmedia\/agentsam-contracts@/);
});

test('manual publishing refuses a noninteractive terminal before querying a release plan', () => {
  const result = run('--publish-local');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /local_publish_requires_interactive_terminal/);
});

test('CI publishing requires approved main and GitHub OIDC rather than a forged CI flag', () => {
  const result = run('--publish');
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /publish_requires_approved_main_and_github_oidc/);
});
