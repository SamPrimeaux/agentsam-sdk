import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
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

test('CLI snapshot with connection or lease provenance does not attempt remote publication', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentsam-merkle-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'source.txt'), 'fixture');
  const cli = new URL('../../src/commands/merkle.js', import.meta.url).href;
  for (const option of ['--connection-id', '--runtime-lease-id']) {
    const code = `import { runMerkle } from ${JSON.stringify(cli)}; await runMerkle(['snapshot',${JSON.stringify(root)},'--force',${JSON.stringify(option)},'fixture','--json']);`;
    const result = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: { ...process.env, AGENTSAM_WRANGLER_CONFIG: '/must-not-read' } }));
    assert.equal(result.persisted, null);
    assert.match(result.rootHash, /^sha256:/);
  }
});
