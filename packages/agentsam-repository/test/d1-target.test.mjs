import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveD1Target } from '../src/d1-target.js';
import { readGoapState } from '../src/goap.js';

function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'd1-target-'));
  for (const [name, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), body);
  }
  return root;
}

test('an unconfigured project gets no database, never a built-in one', async () => {
  const cwd = project({});
  assert.throws(() => resolveD1Target({ cwd }), { code: 'd1_database_not_configured' });
  const calls = [];
  await readGoapState({ cwd, accountId: 'au_test', repositoryId: 'github:someone/theirs', query: async (sql) => (calls.push(sql), [{ results: [] }]) });
  assert.ok(calls.length >= 1, 'an injected query still works without configuration');
});

test('reads the DB binding from the project config, jsonc or toml', () => {
  const jsonc = project({ 'wrangler.jsonc': '{ // note\n "d1_databases": [{"binding":"DB","database_name":"their-db",},], }' });
  assert.equal(resolveD1Target({ cwd: jsonc }).databaseName, 'their-db');
  const toml = project({ 'wrangler.toml': '[[d1_databases]]\nbinding = "DB"\ndatabase_name = "toml-db"\n' });
  assert.equal(resolveD1Target({ cwd: toml }).databaseName, 'toml-db');
});

test('.agentsam/config.json points at the config; explicit names win', () => {
  const cwd = project({
    '.agentsam/config.json': '{"deployment":{"cloudflare":{"config":"api/wrangler.jsonc"}}}',
    'api/wrangler.jsonc': '{"d1_databases":[{"binding":"DB","database_name":"nested-db"}]}',
  });
  assert.equal(resolveD1Target({ cwd }).databaseName, 'nested-db');
  assert.equal(resolveD1Target({ cwd, databaseName: 'chosen' }).databaseName, 'chosen');
});
