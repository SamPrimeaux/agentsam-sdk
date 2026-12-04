import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';
import { getLocalGitDiff, getLocalGitStatus } from '../../src/local-pty/git-workspace.js';

function git(cwd, args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || `git ${args.join(' ')} failed`);
  return result.stdout;
}

describe('authorized local Git workspace inspection', () => {
  let root;
  before(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-git-workspace-'));
    git(root, ['init']);
    git(root, ['config', 'user.name', 'AgentSam Test']);
    git(root, ['config', 'user.email', 'agentsam-git-test@local']);
    fs.mkdirSync(path.join(root, 'src'));
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const value = 1;\n');
    fs.writeFileSync(path.join(root, 'README.md'), '# Workspace\n');
    git(root, ['add', '.']);
    git(root, ['commit', '-m', 'initial workspace']);
  });
  beforeEach(() => { git(root, ['reset', '--hard', 'HEAD']); git(root, ['clean', '-fd']); });
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it('reports the actual branch and modified/untracked/deleted files from Git', async () => {
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const value = 2;\nexport const next = true;\n');
    fs.writeFileSync(path.join(root, 'new.txt'), 'first line\nsecond line\n');
    fs.unlinkSync(path.join(root, 'README.md'));

    const status = await getLocalGitStatus(root);
    assert.equal(status.ok, true);
    assert.equal(status.isRepository, true);
    assert.ok(status.branch);
    assert.deepEqual(status.files.map(file => [file.path, file.status]), [
      ['new.txt', 'untracked'],
      ['README.md', 'deleted'],
      ['src/app.ts', 'modified'],
    ]);
    assert.equal(status.additions, 4);
    assert.equal(status.deletions, 2);

    const diff = await getLocalGitDiff(root, 'src/app.ts');
    assert.equal(diff.path, 'src/app.ts');
    assert.match(diff.patch, /-export const value = 1;/);
    assert.match(diff.patch, /\+export const value = 2;/);
    assert.match(diff.patch, /\+export const next = true;/);
    assert.equal(diff.additions, 2);
    assert.equal(diff.deletions, 1);
    assert.equal(diff.originalText, 'export const value = 1;\n');
    assert.equal(diff.modifiedText, 'export const value = 2;\nexport const next = true;\n');

    const added = await getLocalGitDiff(root, 'new.txt');
    assert.match(added.patch, /\+first line/);
    assert.equal(added.additions, 2);
    assert.equal(added.deletions, 0);
    assert.equal(added.originalText, '');
    assert.equal(added.modifiedText, 'first line\nsecond line\n');
  });

  it('keeps staged and unstaged state distinct while returning the combined HEAD diff', async () => {
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const value = 3;\n');
    git(root, ['add', 'src/app.ts']);
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const value = 4;\n');

    const status = await getLocalGitStatus(root);
    const file = status.files.find(entry => entry.path === 'src/app.ts');
    assert.equal(file.staged, true);
    assert.equal(file.unstaged, true);
    const diff = await getLocalGitDiff(root, 'src/app.ts');
    assert.match(diff.patch, /-export const value = 1;/);
    assert.match(diff.patch, /\+export const value = 4;/);
  });

  it('reports Git renames with the previous path', async () => {
    git(root, ['reset', '--hard', 'HEAD']);
    fs.writeFileSync(path.join(root, 'src', 'app.ts'), 'export const value = 1;\nexport const keep = true;\nexport const other = 2;\n');
    git(root, ['add', 'src/app.ts']);
    git(root, ['commit', '-m', 'expand source before rename']);
    git(root, ['mv', 'src/app.ts', 'src/renamed.ts']);
    fs.writeFileSync(path.join(root, 'src', 'renamed.ts'), 'export const value = 2;\nexport const keep = true;\nexport const other = 2;\n');
    const status = await getLocalGitStatus(root);
    const renamed = status.files.find(entry => entry.path === 'src/renamed.ts');
    assert.equal(renamed?.status, 'renamed');
    assert.equal(renamed?.previousPath, 'src/app.ts');
    assert.equal(renamed?.additions, 1);
    assert.equal(renamed?.deletions, 1);
    const diff = await getLocalGitDiff(root, 'src/renamed.ts');
    assert.match(diff.patch, /rename from src\/app.ts/);
    assert.match(diff.patch, /rename to src\/renamed.ts/);
    assert.equal(diff.originalText, 'export const value = 1;\nexport const keep = true;\nexport const other = 2;\n');
    assert.equal(diff.modifiedText, 'export const value = 2;\nexport const keep = true;\nexport const other = 2;\n');
    assert.equal(diff.additions, 1);
    assert.equal(diff.deletions, 1);
  });

  it('diffs an authorized in-root symlink as its Git link target rather than following the target file', async () => {
    fs.writeFileSync(path.join(root, 'link-target-a.txt'), 'target a\n');
    fs.writeFileSync(path.join(root, 'link-target-b.txt'), 'target b\n');
    fs.symlinkSync('link-target-a.txt', path.join(root, 'workspace-link.txt'));
    git(root, ['add', 'link-target-a.txt', 'link-target-b.txt', 'workspace-link.txt']);
    git(root, ['commit', '-m', 'add workspace symlink']);
    fs.unlinkSync(path.join(root, 'workspace-link.txt'));
    fs.symlinkSync('link-target-b.txt', path.join(root, 'workspace-link.txt'));

    const diff = await getLocalGitDiff(root, 'workspace-link.txt');
    assert.equal(diff.originalText, 'link-target-a.txt');
    assert.equal(diff.modifiedText, 'link-target-b.txt');
    assert.match(diff.patch, /-link-target-a\.txt/);
    assert.match(diff.patch, /\+link-target-b\.txt/);
  });

  it('resolves original Git blobs when the authorized workspace is a repository subdirectory', async () => {
    const nestedRoot = path.join(root, 'packages', 'nested-app');
    fs.mkdirSync(path.join(nestedRoot, 'src'), { recursive: true });
    fs.writeFileSync(path.join(nestedRoot, 'src', 'entry.ts'), 'export const nested = 1;\n');
    git(root, ['add', 'packages/nested-app/src/entry.ts']);
    git(root, ['commit', '-m', 'add nested workspace']);
    fs.writeFileSync(path.join(nestedRoot, 'src', 'entry.ts'), 'export const nested = 2;\n');

    const status = await getLocalGitStatus(nestedRoot);
    assert.equal(status.files.length, 1);
    assert.equal(status.files[0].path, 'src/entry.ts');
    const diff = await getLocalGitDiff(nestedRoot, 'src/entry.ts');
    assert.equal(diff.originalText, 'export const nested = 1;\n');
    assert.equal(diff.modifiedText, 'export const nested = 2;\n');
    assert.match(diff.patch, /-export const nested = 1;/);
    assert.match(diff.patch, /\+export const nested = 2;/);
  });

  it('rejects paths outside the authorized workspace and non-repository roots', async () => {
    await assert.rejects(getLocalGitDiff(root, '../outside.txt'), error => error.code === 'git_path_invalid');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-not-git-'));
    try {
      await assert.rejects(getLocalGitStatus(outside), error => error.code === 'not_git_repository');
    } finally {
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });
});
