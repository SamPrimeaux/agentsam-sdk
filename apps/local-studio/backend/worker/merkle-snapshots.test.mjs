import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createLocalSqliteDatabase } from '@inneranimalmedia/agentsam-sdk/local/sqlite';
import { handleMerkle } from './merkle-snapshots.js';

const req = (p, method = 'GET', body) => new Request(`https://studio.test${p}`, { method, body: body && JSON.stringify(body) });
const upload = { repository_id: 'github:o/r', snapshot: { rootHash: 'sha256:aa', entries: [{ path: 'a' }] } };

test('publishing is off by default and isolated per account', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merkle-'));
  const DB = await createLocalSqliteDatabase(path.join(dir, 'd.sqlite'));
  await DB.ensureRuntimeMigrations();
  DB.exec("CREATE TABLE IF NOT EXISTS agentsam_user_ui_preferences (account_id TEXT PRIMARY KEY, ui_preferences_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER); CREATE TABLE IF NOT EXISTS code_repositories (id TEXT, account_id TEXT, provider TEXT, repo_full_name TEXT)");
  const stored = [];
  const env = { DB, COMMUNICATIONS: { put: async (key) => stored.push(key) } };
  const run = async (r, account) => { const res = await handleMerkle(r, env, account); return [res.status, await res.json()]; };

  assert.equal((await run(req('/api/merkle/snapshots', 'POST', upload), 'au_a'))[0], 403);
  assert.equal((await run(req('/api/merkle/settings'), null))[0], 401);
  assert.equal((await run(req('/api/merkle/settings', 'PUT', { publish: true }), 'au_a'))[1].publish, true);
  assert.equal((await run(req('/api/merkle/settings'), 'au_b'))[1].publish, false);
  const [status, first] = await run(req('/api/merkle/snapshots', 'POST', upload), 'au_a');
  assert.equal(status, 201);
  assert.equal((await run(req('/api/merkle/snapshots', 'POST', upload), 'au_a'))[1].created, false);
  const next = await run(req('/api/merkle/snapshots', 'POST', { ...upload, snapshot: { rootHash: 'sha256:bb', entries: [] } }), 'au_a');
  assert.equal(next[1].parent_snapshot_id, first.snapshot_id);
  assert.equal((await run(req('/api/merkle/snapshots', 'POST', upload), 'au_b'))[0], 403);
  assert.equal(stored.length, 2);
  assert.ok(stored.every((key) => key.includes('/au_a/')));
  DB.close();
});
