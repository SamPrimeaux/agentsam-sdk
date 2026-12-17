// Only trusted host code can bind a workspace grant. A manifest or tool input cannot.
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { registerAuthorizedTool } from './tools/index.js';

const MAX_BYTES = 512 * 1024;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.agentsam', '.next', 'dist', 'build', 'coverage', '.venv', 'venv']);
const PROTECTED = new Set(['.git', 'node_modules', '.env', '.npmrc', '.pypirc', '.netrc', '.ssh', '.aws', '.config', '.agentsam']);
const unsafePart = part => PROTECTED.has(part) || part.startsWith('.env.') || part.endsWith('.pem') || part.endsWith('.key');

const operations = {
  'workspace.read': [readWorkspaceFile, { path: z.string().min(1) }],
  'workspace.stat': [statWorkspaceFile, { path: z.string().min(1) }],
  'workspace.list': [listWorkspaceFiles, { path: z.string().optional(), depth: z.number().int().min(1).max(5).optional(), max_entries: z.number().int().min(1).max(300).optional() }],
};

function relativePath(root, requested = '.') {
  if (typeof requested !== 'string' || !requested || path.isAbsolute(requested) || requested.includes('\0')) {
    throw new Error('workspace_relative_path_required');
  }
  const absolute = path.resolve(root, requested);
  const relative = path.relative(root, absolute);
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
    throw new Error('workspace_path_outside_root');
  }
  if (relative.split(path.sep).filter(Boolean).some(unsafePart)) throw new Error('workspace_protected_path');
  let cursor = root;
  for (const part of relative.split(path.sep).filter(Boolean)) {
    cursor = path.join(cursor, part);
    try {
      if (fs.lstatSync(cursor).isSymbolicLink()) throw new Error('workspace_symlink_not_allowed');
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  return { absolute, relative: relative.split(path.sep).join('/') || '.' };
}

async function runtimeOperation(grant, operation, input = {}) {
  if (!grant?.runtime || !grant?.accountId || !grant?.connectionId || !grant?.root) {
    throw new Error('workspace_runtime_unavailable');
  }
  return grant.runtime.invoke({
    accountId: grant.accountId,
    connectionId: grant.connectionId,
    operation,
    input: { ...input, base: grant.root },
  });
}

async function readWorkspaceFile(input, grant) {
  const target = relativePath(grant.root, input.path);
  const result = await runtimeOperation(grant, 'filesystem.read', { path: target.relative, max_bytes: MAX_BYTES, encoding: 'text' });
  if (typeof result.content !== 'string' || result.content.includes('\0')) throw new Error('workspace_binary_file_unsupported');
  return {
    path: target.relative,
    content: result.content,
    sha256: result.sha256,
    bytes: result.bytes,
    verified: true,
  };
}

async function statWorkspaceFile(input, grant) {
  const target = relativePath(grant.root, input.path);
  const result = await runtimeOperation(grant, 'filesystem.stat', { path: target.relative });
  const entry = result.entry || {};
  if (entry.kind === 'directory') return { path: target.relative, type: 'directory', bytes: null, sha256: null };
  if (entry.kind !== 'file') throw new Error('workspace_not_regular_file');
  return {
    path: target.relative,
    type: 'file',
    bytes: Number(entry.bytes) || 0,
    sha256: entry.content_hash || null,
  };
}

async function listWorkspaceFiles(input, grant) {
  const target = relativePath(grant.root, input.path || '.');
  const maxEntries = Math.max(1, Math.min(300, Number.isInteger(input.max_entries) ? input.max_entries : 100));
  const maxDepth = Math.max(1, Math.min(5, Number.isInteger(input.depth) ? input.depth : 3));
  const result = await runtimeOperation(grant, 'filesystem.list', {
    path: target.relative,
    depth: maxDepth,
    limit: maxEntries,
  });
  const entries = [];
  for (const item of result.entries || []) {
    if (item.kind === 'symlink') continue;
    const absolute = path.resolve(String(item.path || ''));
    const relative = path.relative(grant.root, absolute).split(path.sep).join('/');
    const parts = relative.split('/').filter(Boolean);
    if (!relative || relative === '..' || relative.startsWith('../') || parts.some(part => unsafePart(part) || SKIP_DIRS.has(part) || part.startsWith('.'))) continue;
    if (!['file', 'directory'].includes(item.kind)) continue;
    entries.push({
      path: relative,
      type: item.kind,
      ...(item.kind === 'file' ? { bytes: Number(item.bytes) || 0 } : {}),
    });
  }
  return {
    schema: 'sam.workspace.list.v1',
    root: target.relative,
    entries,
    truncated: result.truncated === true || entries.length >= maxEntries,
    limit: maxEntries,
    depth: maxDepth,
  };
}

/**
 * The MCP surface is deliberately read-only and workspace-scoped. Account
 * policy is checked on every call, then the operation is delegated to
 * the selected runtime adapter through agentsam.runtime.v1; this adapter
 * does not implement a second filesystem or runtime dispatcher.
 */
export function registerWorkspaceReadTools(server, { manifest, principal, authorize }) {
  if (typeof authorize !== 'function') throw new Error('mcp_workspace_authority_required');
  for (const [name, [run, schema]] of Object.entries(operations)) {
    if (!manifest.tools.some(tool => tool.name === name)) continue;
    registerAuthorizedTool(server, manifest, principal, name, schema, async input => {
      try {
        if (!principal || principal.kind === 'public') throw new Error('mcp_workspace_access_denied');
        const grant = await authorize({ principal, operation: name, input });
        if (grant?.allowed !== true || typeof grant.root !== 'string' || !grant.root) throw new Error('mcp_workspace_access_denied');
        const result = await run(input, grant);
        return { content: [{ type: 'text', text: JSON.stringify(result) }], structuredContent: result };
      } catch {
        return { isError: true, content: [{ type: 'text', text: 'mcp_workspace_access_denied_or_unavailable' }] };
      }
    });
  }
}
