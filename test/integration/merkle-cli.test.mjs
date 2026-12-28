import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../../src/cli.js', import.meta.url));

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentsam-merkle-cli-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function write(root, name, content = name) {
  await fs.mkdir(path.dirname(path.join(root, name)), { recursive: true });
  await fs.writeFile(path.join(root, name), content);
}

function run(args, cwd) {
  return spawnSync(process.execPath, [cli, 'merkle', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 15000,
  });
}

test('CLI snapshot/verify/diff supports JSON, moved roots, and distinct mismatch/error exit codes', async (t) => {
  const root = await fixture(t), moved = await fixture(t);
  await write(root, 'a.txt', 'hello');
  await write(moved, 'a.txt', 'hello');

  const saved = run(['snapshot', '.', '--json'], root);
  assert.equal(saved.status, 0, saved.stderr);
  const manifest = JSON.parse(saved.stdout);
  assert.ok(manifest.output.endsWith('merkle.json'));

  const matching = run(['verify', manifest.output, '--root', moved, '--json'], root);
  assert.equal(matching.status, 0, matching.stderr);
  assert.equal(JSON.parse(matching.stdout).equal, true);

  await write(moved, 'a.txt', 'changed');
  await write(moved, 'b.txt', 'new');
  const changed = run(['verify', manifest.output, '--root', moved, '--json'], root);
  assert.equal(changed.status, 1, changed.stderr);
  assert.deepEqual(JSON.parse(changed.stdout).stats, { unchanged: 0, modified: 1, added: 1, removed: 0 });

  const diff = run(['diff', root, moved, '--json'], root);
  assert.equal(diff.status, 1, diff.stderr);

  const invalid = run(['root', '.', '--typo', '--json'], root);
  assert.equal(invalid.status, 2);
  assert.equal(invalid.stdout, '');
  assert.match(JSON.parse(invalid.stderr).error, /Unknown option/);

  const piped = run(['inspect', '.', '--tui'], root);
  assert.equal(piped.status, 0, piped.stderr);
  assert.ok(!piped.stdout.includes('\x1b'));
});

test('default snapshot and checkpoint state stay out of git status', async (t) => {
  const root = await fixture(t);
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  await write(root, 'a.txt');
  git('add', 'a.txt');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'init');

  assert.equal(run(['snapshot', '.'], root).status, 0);
  assert.equal(git('status', '--porcelain', '-uall').stdout, '');
  assert.equal(run(['verify', '.agentsam/merkle.json'], root).status, 0);
  assert.equal(run(['snapshot', '.', '--force'], root).status, 0);
  assert.equal(run(['verify', '.agentsam/merkle.json'], root).status, 0);
  const home = await fixture(t);
  const checkpoint = spawnSync(process.execPath, [cli, 'merkle', 'checkpoint'], {
    cwd: root, encoding: 'utf8', timeout: 30000, env: { PATH: process.env.PATH, HOME: home, USERPROFILE: home },
  });
  assert.equal(checkpoint.status, 0, checkpoint.stderr);
  assert.equal(git('status', '--porcelain', '-uall').stdout, '');
  // Files a project adds to .agentsam/ must stay visible to Git.
  await write(root, '.agentsam/app.json', '{}');
  assert.equal(git('status', '--porcelain', '-uall').stdout, '?? .agentsam/app.json\n');
});

test('session preferences and the runtime database stay out of git status', async (t) => {
  const root = await fixture(t);
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  git('init', '-q');
  const { writeCliPreferences } = await import('../../src/lib/cli-preferences.js');
  const { createLocalSqliteDatabaseSync } = await import('../../src/local/sqlite.js');
  writeCliPreferences(root, { trustedDirectory: true });
  createLocalSqliteDatabaseSync(path.join(root, '.agentsam/data/agentsam.sqlite')).close();
  assert.equal(git('status', '--porcelain', '-uall').stdout, '');
  assert.equal(run(['snapshot', '.'], root).status, 0);
  assert.equal(git('status', '--porcelain', '-uall').stdout, '');
});
