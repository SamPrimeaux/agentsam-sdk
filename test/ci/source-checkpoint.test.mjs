import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
const source = fileURLToPath(new URL('../../.agentsam/hooks/ci-source-checkpoint.mjs', import.meta.url));
function fixture(t) {
  const root = mkdtempSync(path.join(tmpdir(), 'agentsam-ci-hook-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.hooksPath', '/dev/null');
  const hook = path.join(root, '.agentsam/hooks/ci-source-checkpoint.mjs');
  mkdirSync(path.dirname(hook), { recursive: true });
  copyFileSync(source, hook);
  const file = path.join(root, 'source.txt');
  writeFileSync(file, 'clean\n');
  git('add', '.');
  git('commit', '-qm', 'fixture');
  const invoke = event => {
    const result = spawnSync(process.execPath, [hook], { cwd: root, input: JSON.stringify({ hook: event }), encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { root, file, git, invoke };
}
test('source hooks distinguish source evidence from full CI', t => {
  const { git, invoke } = fixture(t);
  const evidence = invoke('session_start');
  assert.equal(evidence.metadata.source_sha, git('rev-parse', 'HEAD'));
  assert.equal(evidence.metadata.dirty, false);
  assert.equal(evidence.metadata.full_ci_verified, false);
  assert.match(evidence.additional_context, /CI has not been verified/);
  assert.equal(invoke('agent_stop').metadata.diff_check, 'passed');
  assert.match(invoke('session_end').session_summary, /full CI not verified/);
});
test('source hooks report dirty checkout and staged or unstaged whitespace failure', t => {
  const { file, git, invoke } = fixture(t);
  writeFileSync(file, 'bad  \n');
  assert.equal(invoke('session_start').metadata.dirty, true);
  let output = invoke('agent_stop');
  assert.equal(output.metadata.diff_check, 'failed_or_unavailable');
  assert.match(output.user_notification, /Git diff check failed/);
  git('add', 'source.txt');
  output = invoke('agent_stop');
  assert.equal(output.metadata.diff_check, 'failed_or_unavailable');
  assert.equal(output.metadata.full_ci_verified, false);
});
