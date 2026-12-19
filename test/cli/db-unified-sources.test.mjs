import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runDb, resolveLocalSqliteTarget } from '../../src/commands/db.js';

async function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-db-'));
  fs.mkdirSync(path.join(root, '.agentsam'), { recursive: true });
  fs.writeFileSync(path.join(root, '.agentsam', 'config.json'), JSON.stringify({ storage: { driver: 'sqlite' } }));
  fs.mkdirSync(path.join(root, 'db'), { recursive: true });
  fs.writeFileSync(path.join(root, 'db', 'schema.sql'), 'CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT);\n');
  return root;
}
const run = async (argv, cwd) => { const out = []; const result = await runDb(argv, { cwd, write: (value) => out.push(value) }); return result; };

test('one selector reaches local SQLite for query, write, delete and inspect', async () => {
  const root = await project();
  await run(['init'], root);
  assert.equal((await resolveLocalSqliteTarget('local', root))?.name.includes('sqlite'), true);
  const created = await run(['write', 'local', 'CREATE TABLE IF NOT EXISTS notes (id INTEGER PRIMARY KEY, body TEXT)'], root);
  assert.equal(created.database.driver, 'sqlite');
  assert.equal((await run(['write', 'local', "INSERT INTO notes (body) VALUES ('hello')"], root)).result.changes, 1);
  const rows = await run(['query', 'local', 'SELECT id, body FROM notes'], root);
  assert.deepEqual(rows.result.rows.map((row) => ({ ...row })), [{ id: 1, body: 'hello' }]);
  const schema = await run(['inspect', 'local'], root);
  assert.ok(schema.result.rows.some((row) => row.name === 'notes'));
  assert.equal((await run(['delete', 'local', 'DELETE FROM notes WHERE id = 1'], root)).result.changes, 1);
});

test('local SQLite keeps the same statement guards as D1', async () => {
  const root = await project();
  await run(['init'], root);
  await assert.rejects(() => run(['query', 'local', 'DELETE FROM x'], root), /db_query_read_only_only/);
  await assert.rejects(() => run(['write', 'local', 'UPDATE notes SET body = 1'], root), /db_write_update_where_required/);
  await assert.rejects(() => run(['delete', 'local', 'DELETE FROM notes'], root), /db_delete_where_required/);
  await assert.rejects(() => run(['query', 'local', 'SELECT 1; SELECT 2'], root), /single|statement/i);
});

test('an explicit .sqlite path is a selector and an unknown name still falls through to D1', async () => {
  const root = await project();
  const file = path.join(root, 'scratch.sqlite');
  fs.writeFileSync(file, '');
  assert.equal((await resolveLocalSqliteTarget('scratch.sqlite', root)).path, file);
  assert.equal(await resolveLocalSqliteTarget('example-d1-db', root), null);
});
