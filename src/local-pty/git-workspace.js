/**
 * Git inspection for the already-authorized local workspace root.
 *
 * The browser never supplies a Git command, executable, cwd, or repository path.
 * Every operation runs a fixed Git argument list inside the runtime-bound root
 * and is protected by the same workspace capability as /v1/fs.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { resolveContainedPath } from '../local-fs/paths.js';

const execFileAsync = promisify(execFile);
const MAX_STATUS_BYTES = 8 * 1024 * 1024;
const MAX_DIFF_BYTES = 4 * 1024 * 1024;
const MAX_RENDERED_DIFF_BYTES = 2 * 1024 * 1024;
const MAX_DIFF_TEXT_BYTES = 1024 * 1024;
const MAX_UNTRACKED_COUNT_BYTES = 1024 * 1024;

function gitError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function runGit(root, args, { allowDiffExitCode = false, maxBuffer = MAX_STATUS_BYTES } = {}) {
  try {
    const result = await execFileAsync('git', args, {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
      maxBuffer,
    });
    return { stdout: String(result.stdout || ''), stderr: String(result.stderr || ''), exitCode: 0 };
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : null;
    const stdout = String(error?.stdout || '');
    const stderr = String(error?.stderr || '');
    if (allowDiffExitCode && Number(code) === 1) return { stdout, stderr, exitCode: 1 };
    if (code === 'ENOENT') throw gitError('git_unavailable', 'Git is not installed or is not available to the local runtime.');
    if (/not a git repository/i.test(stderr) || /not a git repository/i.test(stdout)) {
      throw gitError('not_git_repository', 'This authorized workspace is not inside a Git repository.');
    }
    if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      throw gitError('git_output_too_large', 'Git returned more data than this workspace operation can safely inspect.');
    }
    throw gitError('git_command_failed', stderr.trim().slice(0, 500) || 'Git could not inspect this workspace.');
  }
}

function workspaceRelative(repoPath, prefix) {
  const normalized = String(repoPath || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) return null;
  if (!prefix) return normalized;
  const base = `${prefix}/`;
  return normalized.startsWith(base) ? normalized.slice(base.length) : null;
}

function statusFor(xy, recordType) {
  if (recordType === '?') return 'untracked';
  if (recordType === 'u') return 'conflict';
  if (xy.includes('R') || xy.includes('C')) return 'renamed';
  if (xy.includes('D')) return 'deleted';
  if (xy.includes('A')) return 'added';
  return 'modified';
}

function parsePorcelainV2(raw, prefix) {
  const tokens = String(raw || '').split('\0');
  const result = { branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
  for (let index = 0; index < tokens.length; index++) {
    const record = tokens[index];
    if (!record) continue;
    if (record.startsWith('# branch.head ')) {
      const branch = record.slice('# branch.head '.length).trim();
      result.branch = branch && branch !== '(unknown)' ? branch : null;
      continue;
    }
    if (record.startsWith('# branch.upstream ')) {
      result.upstream = record.slice('# branch.upstream '.length).trim() || null;
      continue;
    }
    if (record.startsWith('# branch.ab ')) {
      const match = record.match(/\+(\d+)\s+-(\d+)/);
      if (match) { result.ahead = Number(match[1]); result.behind = Number(match[2]); }
      continue;
    }
    if (record.startsWith('# ') || record.startsWith('! ')) continue;

    let recordType = record[0];
    let xy = '??';
    let repoPath = '';
    let previousRepoPath = null;
    if (recordType === '?') {
      repoPath = record.slice(2);
    } else if (recordType === '1') {
      const match = record.match(/^1 (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s);
      if (!match) continue;
      xy = match[1]; repoPath = match[2];
    } else if (recordType === '2') {
      const match = record.match(/^2 (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s);
      if (!match) continue;
      xy = match[1]; repoPath = match[2];
      previousRepoPath = tokens[++index] || null;
    } else if (recordType === 'u') {
      const match = record.match(/^u (\S{2}) \S+ \S+ \S+ \S+ \S+ \S+ \S+ \S+ (.*)$/s);
      if (!match) continue;
      xy = match[1]; repoPath = match[2];
    } else {
      continue;
    }

    const filePath = workspaceRelative(repoPath, prefix);
    if (!filePath || filePath === '.git' || filePath.startsWith('.git/')) continue;
    const previousPath = previousRepoPath ? workspaceRelative(previousRepoPath, prefix) : null;
    const staged = recordType !== '?' && xy[0] !== '.' && xy[0] !== '?';
    const unstaged = recordType === '?' || xy[1] !== '.';
    result.files.push({
      path: filePath,
      status: statusFor(xy, recordType),
      ...(previousPath ? { previousPath } : {}),
      staged,
      unstaged,
      statusRaw: xy,
      additions: 0,
      deletions: 0,
    });
  }
  result.files.sort((a, b) => a.path.localeCompare(b.path));
  return result;
}

function addNumstat(map, output, prefix) {
  const records = String(output || '').split('\0');
  for (let index = 0; index < records.length; index++) {
    const record = records[index];
    if (!record) continue;
    const first = record.indexOf('\t');
    const second = record.indexOf('\t', first + 1);
    if (first < 0 || second < 0) continue;
    const additions = record.slice(0, first);
    const deletions = record.slice(first + 1, second);
    let repoPath = record.slice(second + 1);
    // With -z, Git represents a detected rename as an empty path followed by
    // the old and new paths in their own NUL-delimited records.
    if (!repoPath) {
      const previousRepoPath = records[++index] || '';
      repoPath = records[++index] || '';
      if (!previousRepoPath || !repoPath) continue;
    }
    const filePath = workspaceRelative(repoPath, prefix);
    if (!filePath) continue;
    map.set(filePath, {
      additions: additions === '-' ? null : Number(additions),
      deletions: deletions === '-' ? null : Number(deletions),
    });
  }
}

function countTextStringLines(text) {
  if (!text) return 0;
  const lines = String(text).split(/\r\n|\n|\r/);
  return lines.length - (/(?:\r\n|\n|\r)$/.test(text) ? 1 : 0);
}

function countTextLines(filePath) {
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink()) return countTextStringLines(fs.readlinkSync(filePath));
    if (!stat.isFile() || stat.size > MAX_UNTRACKED_COUNT_BYTES) return null;
    const bytes = fs.readFileSync(filePath);
    if (bytes.includes(0)) return null;
    return countTextStringLines(bytes.toString('utf8'));
  } catch {
    return null;
  }
}

async function repositoryContext(root) {
  const absoluteRoot = path.resolve(root);
  const prefixResult = await runGit(absoluteRoot, ['rev-parse', '--show-prefix']);
  const prefix = prefixResult.stdout.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const statusResult = await runGit(absoluteRoot, [
    'status', '--porcelain=v2', '-z', '--branch', '--untracked-files=all', '--', '.',
  ]);
  const parsed = parsePorcelainV2(statusResult.stdout, prefix);
  let hasHead = true;
  try { await runGit(absoluteRoot, ['rev-parse', '--verify', 'HEAD']); }
  catch { hasHead = false; }
  return { root: absoluteRoot, prefix, hasHead, parsed };
}

export async function getLocalGitStatus(root) {
  const context = await repositoryContext(root);
  const numstat = new Map();
  if (context.hasHead) {
    const result = await runGit(context.root, ['diff', '--numstat', '-z', '--find-renames', 'HEAD', '--', '.']);
    addNumstat(numstat, result.stdout, context.prefix);
  } else {
    const [staged, unstaged] = await Promise.all([
      runGit(context.root, ['diff', '--cached', '--numstat', '-z', '--find-renames', '--', '.']),
      runGit(context.root, ['diff', '--numstat', '-z', '--find-renames', '--', '.']),
    ]);
    addNumstat(numstat, staged.stdout, context.prefix);
    const unstagedCounts = new Map();
    addNumstat(unstagedCounts, unstaged.stdout, context.prefix);
    for (const [filePath, counts] of unstagedCounts) {
      const previous = numstat.get(filePath) || { additions: 0, deletions: 0 };
      numstat.set(filePath, {
        additions: previous.additions == null || counts.additions == null ? null : previous.additions + counts.additions,
        deletions: previous.deletions == null || counts.deletions == null ? null : previous.deletions + counts.deletions,
      });
    }
  }

  for (const entry of context.parsed.files) {
    if (entry.status === 'untracked') {
      const resolved = resolveContainedPath(context.root, entry.path);
      const lexicalPath = path.resolve(context.root, entry.path);
      const additions = resolved.ok ? countTextLines(lexicalPath) : null;
      entry.additions = additions;
      entry.deletions = 0;
    } else {
      const counts = numstat.get(entry.path);
      entry.additions = counts ? counts.additions : 0;
      entry.deletions = counts ? counts.deletions : 0;
    }
  }
  const knownAdditions = context.parsed.files.reduce((total, entry) => total + (typeof entry.additions === 'number' ? entry.additions : 0), 0);
  const knownDeletions = context.parsed.files.reduce((total, entry) => total + (typeof entry.deletions === 'number' ? entry.deletions : 0), 0);
  return {
    ok: true,
    isRepository: true,
    scope: 'working_tree',
    base: null,
    branch: context.parsed.branch,
    upstream: context.parsed.upstream,
    ahead: context.parsed.ahead,
    behind: context.parsed.behind,
    stagedCount: context.parsed.files.filter(entry => entry.staged).length,
    unstagedCount: context.parsed.files.filter(entry => entry.unstaged).length,
    untrackedCount: context.parsed.files.filter(entry => entry.status === 'untracked').length,
    additions: knownAdditions,
    deletions: knownDeletions,
    files: context.parsed.files,
  };
}

function countPatch(patch) {
  let additions = 0;
  let deletions = 0;
  for (const line of String(patch || '').split(/\r?\n/)) {
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('+')) additions++;
    else if (line.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}

function decodeDiffText(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_DIFF_TEXT_BYTES || bytes.includes(0)) return null;
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { return null; }
}

async function readGitText(root, relativePath) {
  try {
    const result = await execFileAsync('git', ['cat-file', 'blob', `HEAD:${relativePath}`], {
      cwd: root, encoding: 'buffer', windowsHide: true, timeout: 15000,
      maxBuffer: MAX_DIFF_TEXT_BYTES + 1,
    });
    return decodeDiffText(result.stdout);
  } catch {
    return null;
  }
}

function readWorkspaceText(root, relativePath, absolutePath) {
  const lexicalPath = path.resolve(root, relativePath);
  try {
    const link = fs.lstatSync(lexicalPath);
    if (link.isSymbolicLink()) return fs.readlinkSync(lexicalPath);
    if (!link.isFile() || link.size > MAX_DIFF_TEXT_BYTES) return null;
    return decodeDiffText(fs.readFileSync(absolutePath));
  } catch (error) {
    return error?.code === 'ENOENT' ? '' : null;
  }
}

export async function getLocalGitDiff(root, requestedPath) {
  const context = await repositoryContext(root);
  const rawPath = String(requestedPath || '').replace(/\\/g, '/');
  if (!rawPath || rawPath.startsWith('/') || /^[a-z]:/i.test(rawPath) || rawPath.split('/').includes('..')) {
    throw gitError('git_path_invalid', 'Select a file inside the authorized workspace.');
  }
  const filePath = path.posix.normalize(rawPath).replace(/^\.\//, '');
  if (!filePath || filePath === '.' || filePath === '.git' || filePath.startsWith('.git/')) {
    throw gitError('git_path_invalid', 'Select a file inside the authorized workspace.');
  }
  const checked = resolveContainedPath(context.root, filePath);
  if (!checked.ok) throw gitError('git_path_invalid', 'Select a file inside the authorized workspace.');
  const status = await getLocalGitStatus(context.root);
  const entry = status.files.find(file => file.path === filePath);
  if (!entry) throw gitError('git_file_unchanged', 'This file has no current Git changes.');

  let patch = '';
  let untrackedSymlink = false;
  if (entry.status === 'untracked') {
    const lexicalPath = path.resolve(context.root, filePath);
    try { untrackedSymlink = fs.lstatSync(lexicalPath).isSymbolicLink(); } catch { /* The read below will report a missing file. */ }
    if (!untrackedSymlink) {
      const nullDevice = os.devNull;
      const result = await runGit(context.root, [
        'diff', '--no-index', '--no-ext-diff', '--no-color', '--unified=3', '--', nullDevice, checked.abs,
      ], { allowDiffExitCode: true, maxBuffer: MAX_DIFF_BYTES });
      patch = result.stdout;
    }
  } else if (context.hasHead) {
    const paths = entry.previousPath ? [entry.previousPath, filePath] : [filePath];
    const result = await runGit(context.root, [
      'diff', '--no-ext-diff', '--no-color', '--unified=3', '--find-renames', 'HEAD', '--', ...paths,
    ], { maxBuffer: MAX_DIFF_BYTES });
    patch = result.stdout;
  } else {
    const [staged, unstaged] = await Promise.all([
      runGit(context.root, ['diff', '--cached', '--no-ext-diff', '--no-color', '--unified=3', '--', filePath], { allowDiffExitCode: true, maxBuffer: MAX_DIFF_BYTES }),
      runGit(context.root, ['diff', '--no-ext-diff', '--no-color', '--unified=3', '--', filePath], { allowDiffExitCode: true, maxBuffer: MAX_DIFF_BYTES }),
    ]);
    patch = [staged.stdout, unstaged.stdout].filter(Boolean).join('\n');
  }
  const patchBinary = /^(?:Binary files .* differ|GIT binary patch)/m.test(patch);
  const truncated = Buffer.byteLength(patch, 'utf8') > MAX_RENDERED_DIFF_BYTES;
  const counts = untrackedSymlink ? { additions: countTextStringLines(readWorkspaceText(context.root, filePath, checked.abs) || ''), deletions: 0 } : countPatch(patch);
  const oldPath = entry.previousPath || filePath;
  const repositoryOldPath = context.prefix ? `${context.prefix}/${oldPath}` : oldPath;
  const originalText = entry.status === 'added' || entry.status === 'untracked'
    ? ''
    : context.hasHead ? await readGitText(context.root, repositoryOldPath) : '';
  const modifiedText = entry.status === 'deleted' ? '' : readWorkspaceText(context.root, filePath, checked.abs);
  const binary = patchBinary || originalText === null || modifiedText === null;
  return {
    ok: true,
    path: filePath,
    status: entry.status,
    previousPath: entry.previousPath || null,
    staged: Boolean(entry.staged),
    unstaged: Boolean(entry.unstaged),
    additions: binary ? null : counts.additions,
    deletions: binary ? null : counts.deletions,
    binary,
    truncated,
    patch: patchBinary || truncated ? null : patch,
    originalText: binary ? null : originalText,
    modifiedText: binary ? null : modifiedText,
  };
}
