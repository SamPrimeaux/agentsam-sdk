import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { createLocalSqliteDatabase } from '@inneranimalmedia/agentsam-sdk/local/sqlite';
import { buildMerkleTree } from '../../../../packages/agentsam-repository/src/merkle/tree.js';
import { createHash } from 'node:crypto';
import { handleMerkle } from './merkle-snapshots.js';

const req = (p, method = 'GET', body) => new Request(`https://studio.test${p}`, { method, body: body && JSON.stringify(body) });


test('publishing is off by default and isolated per account', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merkle-'));
  const source = path.join(dir, 'source'); fs.mkdirSync(source); fs.writeFileSync(path.join(source, 'a.txt'), 'first');
  const upload = { repository_id: 'github:o/r', snapshot: await buildMerkleTree(source), git: { commit: 'a'.repeat(40), branch: 'main', dirty: false } };
  const DB = await createLocalSqliteDatabase(path.join(dir, 'd.sqlite'));
  await DB.ensureRuntimeMigrations();
  DB.exec("CREATE TABLE IF NOT EXISTS agentsam_user_ui_preferences (account_id TEXT PRIMARY KEY, ui_preferences_json TEXT NOT NULL DEFAULT '{}', updated_at INTEGER); CREATE TABLE IF NOT EXISTS code_repositories (id TEXT, account_id TEXT, provider TEXT, repo_full_name TEXT)");
  const stored = new Map();
  const env = { DB, COMMUNICATIONS: { put: async (key, content) => stored.set(key, content) } };
  const run = async (r, account) => { const res = await handleMerkle(r, env, account); return [res.status, await res.json()]; };

  assert.equal((await run(req('/api/merkle/snapshots', 'POST', upload), 'au_a'))[0], 403);
  assert.equal((await run(req('/api/merkle/settings'), null))[0], 401);
  assert.equal((await run(req('/api/merkle/settings', 'PUT', { publish: true }), 'au_a'))[1].publish, true);
  assert.equal((await run(req('/api/merkle/settings'), 'au_b'))[1].publish, false);
  const invalid = structuredClone(upload);
  invalid.snapshot.rootHash = 'sha256:' + 'f'.repeat(64);
  assert.equal((await run(req('/api/merkle/snapshots', 'POST', invalid), 'au_a'))[0], 400);
  const tampered = structuredClone(upload);
  tampered.snapshot.entries.find(e => e.type === 'file').hash = 'sha256:' + '1'.repeat(64);
  assert.equal((await run(req('/api/merkle/snapshots', 'POST', tampered), 'au_a'))[0], 400);
  assert.equal(stored.size, 0);
  const [status, first] = await run(req('/api/merkle/snapshots', 'POST', upload), 'au_a');
  assert.equal(status, 201);
  assert.equal((await run(req('/api/merkle/snapshots', 'POST', upload), 'au_a'))[1].created, false);
  fs.writeFileSync(path.join(source, 'a.txt'), 'second');
  const secondUpload = { ...upload, snapshot: await buildMerkleTree(source) };
  secondUpload.snapshot.stats.files = 5000; // server computes the true count
  const next = await run(req('/api/merkle/snapshots', 'POST', secondUpload), 'au_a');
  assert.equal(next[1].parent_snapshot_id, first.snapshot_id);
  assert.equal((await run(req('/api/merkle/snapshots', 'POST', upload), 'au_b'))[0], 403);
  assert.equal(stored.size, 2);
  assert.ok([...stored.keys()].every(key => key.includes('/au_a/')));
  const row = await DB.prepare('SELECT * FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=?').bind(next[1].snapshot_id).first();
  const bytes = stored.get(row.storage_key);
  assert.equal(row.manifest_hash, 'sha256:' + createHash('sha256').update(bytes).digest('hex'));
  assert.equal(row.file_count, 1);
  assert.equal(row.git_native_commit_sha, null);
  assert.equal(JSON.parse(row.metadata_json).git_observation.commit, 'a'.repeat(40));
  assert.equal(JSON.parse(row.metadata_json).file_bytes_verified, false);
  assert.equal(JSON.parse(bytes).rootPath, undefined);
  assert.equal((await DB.prepare('SELECT count(*) AS n FROM agentsam_fs_merkle_edges').first()).n, 1);
  assert.equal((await run(req('/api/merkle/settings', 'PUT', { publish: true }), 'au_b'))[1].publish, true);
  const other = await run(req('/api/merkle/snapshots', 'POST', upload), 'au_b');
  assert.equal(other[0], 201);
  assert.notEqual(other[1].snapshot_id, first.snapshot_id);
  assert.equal(other[1].parent_snapshot_id, null);
  DB.close();
  fs.rmSync(dir, { recursive: true, force: true });
});
