/**
 * Filesystem permission grants versus canonical operations.
 *
 * Operations are the 13 `filesystem.*` ids in operations.js. A grant is a
 * persisted capability/scope (`workspace.read`, `file.write`, ...). The two are
 * deliberately separate: this module is the one place that says which exact
 * grant authorizes a canonical operation on the read-only workspace MCP
 * surface, and which legacy `workspace.*` names are accepted as aliases.
 *
 * Grants are never widened: `workspace.read` authorizes `filesystem.read` only,
 * never list or stat, and an unmapped operation has no grant (fail closed).
 */
import { RUNTIME_FILESYSTEM_OPERATIONS } from './operations.js';

/** Legacy workspace operation name -> canonical filesystem operation. */
export const WORKSPACE_OPERATION_ALIASES = Object.freeze({
  'workspace.read': 'filesystem.read',
  'workspace.list': 'filesystem.list',
  'workspace.search': 'filesystem.search',
  'workspace.stat': 'filesystem.stat',
  'workspace.write': 'filesystem.write',
  'workspace.patch': 'filesystem.patch',
  'workspace.remove': 'filesystem.remove',
});

/**
 * Exact persisted grant required per canonical operation on the bounded
 * read-only MCP workspace surface. Only operations that surface actually serves
 * appear here; everything else has no grant on that surface.
 */
export const FILESYSTEM_MCP_OPERATION_GRANTS = Object.freeze({
  'filesystem.read': 'workspace.read',
  'filesystem.list': 'workspace.list',
  'filesystem.stat': 'workspace.stat',
});

/** Canonical filesystem operation id for a canonical or legacy name, else null. */
export function canonicalFilesystemOperation(name) {
  const value = typeof name === 'string' ? name.trim() : '';
  if (RUNTIME_FILESYSTEM_OPERATIONS.includes(value)) return value;
  return WORKSPACE_OPERATION_ALIASES[value] || null;
}

/** Exact grant for the read-only MCP workspace surface, else null. */
export function mcpWorkspaceGrantFor(name) {
  const operation = canonicalFilesystemOperation(name);
  return (operation && FILESYSTEM_MCP_OPERATION_GRANTS[operation]) || null;
}
