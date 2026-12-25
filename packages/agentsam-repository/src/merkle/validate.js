import path from 'node:path';
import { directoryHash, linkHash, comparePaths, policyHash } from './hash.js';
import { validPath, normalizePolicy, isIgnored } from './policy.js';
import { validateSemanticMetadata } from './filemeta.js';

export function validateSnapshot(value, { portable = false } = {}) {
  const fail = (message) => { throw new Error(`Invalid Merkle snapshot: ${message}`); };
  if (!value || value.format !== 'agentsam-merkle' || value.version !== 1 || value.algorithm !== 'sha256') fail('unsupported format/version');
  if (!portable && (typeof value.rootPath !== 'string' || !value.rootPath || value.rootPath.includes('\0'))) fail('missing root path');
  if (portable && (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)))) fail('invalid capture time');
  if (!value.policy || !Array.isArray(value.entries) || value.entries.length === 0) fail('missing entries/policy');
  const policy = normalizePolicy(value.policy);
  const normalizedPolicyHash = policyHash(policy);
  if (value.policyHash != null && value.policyHash !== normalizedPolicyHash) fail('policy hash mismatch');
  const nodes = new Map();
  const children = new Map();
  const stats = { files: 0, symlinks: 0, directories: 0, bytes: 0 };
  for (const input of value.entries) {
    if (portable && (!input || typeof input !== 'object' || Object.keys(input).some(key => !['path', 'type', 'hash', 'mode', 'size', 'target'].includes(key)))) fail('invalid portable entry fields');
    const entry = input;
    if (!entry || !validPath(entry.path, true) || entry.path.split('/').length > 257 || nodes.has(entry.path)) fail('invalid/duplicate path');
    if (!/^sha256:[a-f0-9]{64}$/.test(entry.hash)) fail('invalid hash');
    if (entry.mode != null && (!Number.isInteger(entry.mode) || entry.mode < 0 || entry.mode > 0o7777)) fail('invalid mode');
    if (entry.path && isIgnored(entry.path, policy)) fail('entry contradicts ignore policy');
    if (entry.type === 'file') {
      if (!Number.isSafeInteger(entry.size) || entry.size < 0) fail('invalid file size');
      stats.files++; stats.bytes += entry.size;
      if (!Number.isSafeInteger(stats.bytes)) fail('total bytes exceed safe integer range');
    } else if (entry.type === 'symlink') {
      if (typeof entry.target !== 'string' || entry.hash !== linkHash(entry.target)) fail('invalid symlink');
      stats.symlinks++;
    } else if (entry.type === 'directory') stats.directories++;
    else fail('invalid entry type');
    nodes.set(entry.path, entry);
    if (entry.path) {
      const parent = path.posix.dirname(entry.path) === '.' ? '' : path.posix.dirname(entry.path);
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push({ ...entry, name: path.posix.basename(entry.path) });
    }
  }
  if (nodes.get('')?.type !== 'directory') fail('missing root directory');
  for (const [parent] of children) if (nodes.get(parent)?.type !== 'directory') fail('missing/non-directory parent');
  for (const entry of nodes.values()) {
    if (entry.type === 'directory') {
      const list = children.get(entry.path) || [];
      if (entry.path && !list.length) fail('empty directories are not recorded');
      if (entry.hash !== directoryHash(list)) fail(`directory hash mismatch: ${JSON.stringify(entry.path)}`);
    }
  }
  if (value.rootHash !== nodes.get('').hash) fail('root hash mismatch');
  const entries = [...nodes.values()].sort((a, b) => comparePaths(a.path, b.path));
  const semantic = value.semantic ? validateSemanticMetadata(value.semantic, entries) : null;
  return { format: value.format, version: 1, algorithm: 'sha256', ...(!portable ? { rootPath: value.rootPath } : {}),
    createdAt: value.createdAt, policy, policyHash: normalizedPolicyHash, rootHash: value.rootHash, stats,
    entries, ...(semantic ? { semantic } : {}) };
}
