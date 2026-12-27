import fs from 'node:fs/promises';
import path from 'node:path';
import { ignoreGeneratedState } from '../generated-state.js';
import { randomBytes } from 'node:crypto';
import { comparePaths } from './hash.js';
import { validPath, normalizePolicy, isIgnored } from './policy.js';
import { buildMerkleTree } from './tree.js';
import { validateSnapshot } from './validate.js';
export { validateSnapshot } from './validate.js';

// `.agentsam/` can also hold files a project commits, so only snapshot output is ignored.
const SNAPSHOT_IGNORE = '# AgentSam generated snapshots\n/.gitignore\n/merkle.json\n/merkle/\n';

export async function readSnapshot(filename) {
  const stat = await fs.stat(filename);
  if (stat.size > 128 * 1024 * 1024) throw new Error('Snapshot exceeds the 128 MiB limit.');
  return validateSnapshot(JSON.parse(await fs.readFile(filename, 'utf8')));
}

export async function saveSnapshot(root, { out, force = false, ...options } = {}) {
  const rootPath = await fs.realpath(root);
  if (!(await fs.stat(rootPath)).isDirectory()) throw new Error('Merkle root must be a directory.');
  let output = path.resolve(out || path.join(rootPath, '.agentsam/merkle.json'));
  await fs.mkdir(path.dirname(output), { recursive: true });
  output = path.join(await fs.realpath(path.dirname(output)), path.basename(output));
  const existing = await fs.lstat(output).catch((error) => { if (error.code !== 'ENOENT') throw error; return null; });
  if (existing && (!force || !existing.isFile())) throw new Error('Snapshot output exists; use --force to replace a regular file.');
  const policy = normalizePolicy(options.policy || options);
  const relative = path.relative(rootPath, output).split(path.sep).join('/');
  if (validPath(relative) && !relative.startsWith('../') && !isIgnored(relative, policy)) {
    policy.exclude = [...new Set([...policy.exclude, relative])].sort(comparePaths);
  }
  if (relative === '.agentsam/merkle.json' || relative.startsWith('.agentsam/merkle/')) {
    const state = path.join(rootPath, '.agentsam');
    ignoreGeneratedState(state, SNAPSHOT_IGNORE);
    const marker = await fs.readFile(path.join(state, '.gitignore'), 'utf8').catch(() => '');
    if (marker === SNAPSHOT_IGNORE) policy.exclude = [...new Set([...policy.exclude, '.agentsam/.gitignore'])].sort(comparePaths);
  }
  const snapshot = await buildMerkleTree(rootPath, { ...options, policy });
  const temp = output + '.tmp-' + randomBytes(8).toString('hex');
  try {
    await fs.writeFile(temp, JSON.stringify(snapshot, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (force) await fs.rename(temp, output);
    else await fs.link(temp, output); // Atomic no-clobber publication.
  } finally { await fs.unlink(temp).catch((error) => { if (error.code !== 'ENOENT') throw error; }); }
  return { snapshot, output };
}
