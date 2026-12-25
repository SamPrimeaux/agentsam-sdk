import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { buildMerkleTree } from '../../packages/agentsam-repository/src/merkle/tree.js';
import { recordLocal } from '../../src/commands/merkle-checkpoint.js';
import { createLocalSqliteDatabase } from '../../src/local/sqlite.js';

test('local checkpoints retain immutable account-scoped manifests and ancestry', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'merkle-checkpoint-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'source.txt'), 'first');
  const first = await buildMerkleTree(root, { exclude: ['.agentsam'] });
  const a = await recordLocal(root, 'acct_a', 'local:repo', first, null);
  const b = await recordLocal(root, 'acct_b', 'local:repo', first, null);
  assert.notEqual(a, b);
  assert.equal(await recordLocal(root, 'acct_a', 'local:repo', first, null), a);
  await fs.writeFile(path.join(root, 'source.txt'), 'second');
  const second = await buildMerkleTree(root, { exclude: ['.agentsam'] });
  const next = await recordLocal(root, 'acct_a', 'local:repo', second, null);
  const db = await createLocalSqliteDatabase(path.join(root,'.agentsam/data/agentsam.sqlite'));
  try {
    const old = await db.prepare('SELECT * FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=?').bind(a).first();
    assert.equal(old.manifest_hash, 'sha256:' + createHash('sha256').update(old.manifest_inline_json).digest('hex'));
    assert.deepEqual(JSON.parse(old.manifest_inline_json), first);
    const row = await db.prepare('SELECT * FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=?').bind(next).first();
    assert.equal(row.parent_snapshot_id, a);
    assert.equal(row.graph_generation, 1);
    assert.equal(row.storage_mode, 'inline');
    assert.equal((await db.prepare('SELECT count(*) AS n FROM agentsam_fs_merkle_edges').first()).n, 1);
  } finally { db.close(); }
});
