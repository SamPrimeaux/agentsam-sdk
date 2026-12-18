import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { RUNTIME_FILESYSTEM_OPERATIONS } from '../../../../packages/runtime-protocol/src/operations.js';
import {
  canonicalFilesystemOperation,
  mcpWorkspaceGrantFor,
  WORKSPACE_OPERATION_ALIASES,
  FILESYSTEM_MCP_OPERATION_GRANTS,
} from '../../../../packages/runtime-protocol/src/filesystem-grants.js';
import { runtimeToolsFromPluginMappings } from './terminal-runtime-host.js';

const read = name => fs.readFileSync(new URL(name, import.meta.url), 'utf8');
const MIGRATION = read('../migrations/1484_rc_fs_operations_canonical.sql');
const ROLLBACK = read('../migrations-rollback/1484_rc_fs_operations_canonical.rollback.sql');

// Prod state observed by a read-only query: id, capability_key, operations_json.
const PROD = [
  ['ast_rc_fs_edit', 'file.write', '["patch"]'],
  ['ast_rc_fs_list', 'file.read', '["list"]'],
  ['ast_rc_fs_mkdir', 'file.write', '["mkdir"]'],
  ['ast_rc_fs_move', 'file.write', '["rename"]'],
  ['ast_rc_fs_read', 'file.read', '["read"]'],
  ['ast_rc_fs_remove', 'file.write', '["filesystem.remove"]'],
  ['ast_rc_fs_search', 'file.read', '["filesystem.search"]'],
  ['ast_rc_fs_stat', 'file.read', '["filesystem.stat"]'],
  ['ast_rc_fs_write', 'file.write', '["write"]'],
];

function freshDb() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE agentsam_tool_capabilities(tool_id TEXT, capability_key TEXT, operations_json TEXT)');
  const ins = db.prepare('INSERT INTO agentsam_tool_capabilities VALUES (?,?,?)');
  for (const row of PROD) ins.run(...row);
  // Unrelated rows must never be touched.
  ins.run('ast_other', 'file.read', '["read"]');
  return db;
}
const rows = db => db.prepare("SELECT tool_id, capability_key, operations_json FROM agentsam_tool_capabilities WHERE tool_id LIKE 'ast_rc_fs_%' ORDER BY tool_id").all();

test('migration maps the six short aliases to canonical ids without touching grants or other rows', () => {
  const db = freshDb();
  db.exec(MIGRATION);
  const after = rows(db);
  assert.equal(after.length, 9);
  for (const row of after) {
    const ops = JSON.parse(row.operations_json);
    assert.equal(ops.length, 1);
    assert.ok(RUNTIME_FILESYSTEM_OPERATIONS.includes(ops[0]), `${row.tool_id} -> ${ops[0]}`);
  }
  const byId = Object.fromEntries(after.map(r => [r.tool_id, r]));
  assert.equal(byId.ast_rc_fs_move.operations_json, '["filesystem.rename"]');
  assert.equal(byId.ast_rc_fs_edit.operations_json, '["filesystem.patch"]');
  // Grant vocabulary is unchanged.
  assert.deepEqual(after.map(r => r.capability_key), PROD.map(r => r[1]));
  assert.equal(db.prepare("SELECT operations_json FROM agentsam_tool_capabilities WHERE tool_id='ast_other'").get().operations_json, '["read"]');
  // Idempotent.
  db.exec(MIGRATION);
  assert.deepEqual(rows(db), after);
});

test('rollback restores the exact previous mapping', () => {
  const db = freshDb();
  db.exec(MIGRATION);
  db.exec(ROLLBACK);
  assert.deepEqual(rows(db).map(r => [r.tool_id, r.capability_key, r.operations_json]), PROD);
});

test('runtime tool projection only sees filesystem tools once persisted ids are canonical', () => {
  const pluginRuntime = { resolveTool: () => true };
  const project = db => runtimeToolsFromPluginMappings(
    rows(db).map(r => ({ tool_key: r.tool_id, operations_json: r.operations_json })), pluginRuntime);
  const before = project(freshDb());
  assert.deepEqual(Object.keys(before).sort(), ['filesystem.remove', 'filesystem.search', 'filesystem.stat']);
  const db = freshDb();
  db.exec(MIGRATION);
  const after = project(db);
  assert.deepEqual(Object.keys(after).sort(), [
    'filesystem.list', 'filesystem.mkdir', 'filesystem.patch', 'filesystem.read', 'filesystem.remove',
    'filesystem.rename', 'filesystem.search', 'filesystem.stat', 'filesystem.write',
  ]);
  assert.equal(after['filesystem.read'], 'ast_rc_fs_read');
  assert.equal(after['filesystem.rename'], 'ast_rc_fs_move');
});

test('operation/grant vocabulary: aliases canonicalize, grants stay exact and fail closed', () => {
  for (const [alias, canonical] of Object.entries(WORKSPACE_OPERATION_ALIASES)) {
    assert.ok(RUNTIME_FILESYSTEM_OPERATIONS.includes(canonical), alias);
    assert.equal(canonicalFilesystemOperation(alias), canonical);
  }
  for (const id of RUNTIME_FILESYSTEM_OPERATIONS) assert.equal(canonicalFilesystemOperation(id), id);
  assert.equal(canonicalFilesystemOperation('read'), null);
  assert.equal(canonicalFilesystemOperation(undefined), null);
  assert.deepEqual(Object.keys(FILESYSTEM_MCP_OPERATION_GRANTS).sort(), ['filesystem.list', 'filesystem.read', 'filesystem.stat']);
  // read, list and stat each map to their own grant; nothing else maps.
  const granted = RUNTIME_FILESYSTEM_OPERATIONS.filter(id => mcpWorkspaceGrantFor(id));
  assert.deepEqual(granted.sort(), ['filesystem.list', 'filesystem.read', 'filesystem.stat']);
  assert.equal(new Set(granted.map(mcpWorkspaceGrantFor)).size, 3);
  assert.equal(mcpWorkspaceGrantFor('workspace.read'), 'workspace.read');
  assert.equal(mcpWorkspaceGrantFor('workspace.write'), null);
});
