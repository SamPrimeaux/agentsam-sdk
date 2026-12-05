import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { invalidatePendingPluginOAuthStatesStatement } from './plugin-oauth-state-lifecycle.js';

test('plugin disconnect invalidates only pending OAuth states for the exact account and plugin', () => {
  const db = { prepare(sql) { return { sql, bind(...args) { return { sql, args }; } }; } };
  const statement = invalidatePendingPluginOAuthStatesStatement(db, 'acct_a', 'plg_plugin_a');
  assert.match(statement.sql, /UPDATE agentsam_plugin_oauth_states/);
  assert.match(statement.sql, /SET consumed_at=unixepoch\(\)/);
  assert.match(statement.sql, /WHERE account_id=\? AND plugin_id=\? AND consumed_at IS NULL/);
  assert.deepEqual(statement.args, ['acct_a', 'plg_plugin_a']);
});

test('plugin OAuth state invalidation requires a D1 binding and explicit ownership keys', () => {
  assert.throws(() => invalidatePendingPluginOAuthStatesStatement({}, 'acct_a', 'plg_a'), /database_required/);
  const db = { prepare() { return { bind() { return this; } }; } };
  assert.throws(() => invalidatePendingPluginOAuthStatesStatement(db, '', 'plg_a'), /account_required/);
  assert.throws(() => invalidatePendingPluginOAuthStatesStatement(db, 'acct_a', ''), /plugin_required/);
});

test('disconnect, custom MCP removal and uninstall all invalidate pending OAuth states in their D1 batch', () => {
  const owners = [
    ['plugin-oauth.js', /invalidatePendingPluginOAuthStatesStatement\(env\.DB, accountId, pluginId\)/],
    ['custom-mcp.js', /invalidatePendingPluginOAuthStatesStatement\(env\.DB, accountId, row\.id\)/],
    ['plugin-package.js', /invalidatePendingPluginOAuthStatesStatement\(env\.DB, accountId, row\.id\)/],
  ];
  for (const [file, pattern] of owners) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), 'utf8');
    assert.match(source, /await env\.DB\.batch\(\[/, `${file} must batch lifecycle writes`);
    assert.match(source, pattern, `${file} must invalidate pending OAuth state`);
  }
});
