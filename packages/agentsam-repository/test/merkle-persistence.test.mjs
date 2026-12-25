import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MERKLE_PERSISTENCE_SCHEMA_VERSION,
  MERKLE_SNAPSHOT_SCHEMA_SQL,
  MERKLE_SNAPSHOT_STORAGE_PREFIX,
  MERKLE_SNAPSHOT_TABLE,
  MERKLE_WEBSITE_ASSETS_BINDING,
  buildMerklePersistencePlan,
  merklePersistenceUpsertSql,
  persistMerkleSnapshotCloudflare,
  buildMerkleTree,
  merkleSnapshotStorageKey,
  resolveWranglerMerklePersistence,
} from '../src/merkle/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('portable Merkle persistence names one table, prefix, and logical asset role', () => {
  assert.equal(MERKLE_PERSISTENCE_SCHEMA_VERSION, 2);
  assert.equal(MERKLE_SNAPSHOT_TABLE, 'agentsam_fs_merkle_snapshots');
  assert.equal(MERKLE_SNAPSHOT_STORAGE_PREFIX, 'agentsam_fs_merkle_snapshots');
  assert.equal(MERKLE_WEBSITE_ASSETS_BINDING, 'WEBSITE_ASSETS');
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /account_id TEXT NOT NULL/);
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /repository_id TEXT,/);
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /agentsam_fs_merkle_edges/);
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /manifest_hash TEXT/);
  assert.doesNotMatch(MERKLE_SNAPSHOT_SCHEMA_SQL, /owner_user_id|\brepo_id\b/);
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /metadata_root TEXT/);
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /classifier_format TEXT/);
  assert.match(MERKLE_SNAPSHOT_SCHEMA_SQL, /storage_namespace TEXT/);
  assert.doesNotMatch(MERKLE_SNAPSHOT_SCHEMA_SQL, /resolved_commit_sha|storage_backend|storage_bucket/);
});

test('snapshot storage keys stay beneath the canonical prefix and encode repo identity', () => {
  const key = merkleSnapshotStorageKey({
    accountId: 'au_example',
    repositoryId: 'github:owner/repo',
    snapshotId: 'mrs_example',
  });
  assert.equal(key, 'agentsam_fs_merkle_snapshots/au_example/github%3Aowner%2Frepo/mrs_example.json');
  const escaped = merkleSnapshotStorageKey({ accountId: '../oops', repositoryId: 'repo', snapshotId: 'snap' });
  assert.ok(!escaped.includes('/../'));
  assert.ok(escaped.includes('..%2Foops'));
});

test('Wrangler persistence resolves logical WEBSITE_ASSETS and DB bindings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-wrangler-'));
  const config = path.join(dir, 'wrangler.toml');
  fs.writeFileSync(config, `name = "fixture"\n\n[[d1_databases]]\nbinding = "DB"\ndatabase_name = "fixture-db"\ndatabase_id = "db-id"\n\n[[r2_buckets]]\nbinding = "WEBSITE_ASSETS"\nbucket_name = "fixture-assets"\n`);
  try {
    const resolved = resolveWranglerMerklePersistence({ configPath: config });
    assert.equal(resolved.r2_binding, 'WEBSITE_ASSETS');
    assert.equal(resolved.storage_bucket, 'fixture-assets');
    assert.equal(resolved.d1_binding, 'DB');
    assert.equal(resolved.database_name, 'fixture-db');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('persistence plan keeps content, policy, and metadata identities separate', () => {
  const snapshot = {
    format: 'agentsam-merkle', version: 1, algorithm: 'sha256',
    rootHash: `sha256:${'1'.repeat(64)}`,
    policyHash: `sha256:${'2'.repeat(64)}`,
    entries: [{ path: 'src/a.js', type: 'file', size: 10, hash: `sha256:${'4'.repeat(64)}` }],
    stats: { files: 1, directories: 1, symlinks: 0, bytes: 10 },
    semantic: {
      format: 'agentsam-filemeta', version: 1, rootHash: `sha256:${'3'.repeat(64)}`,
      classifier: { format: 'agentsam-filemeta', version: 1, source: 'path+package+ast' }, entries: [],
    },
  };
  const plan = buildMerklePersistencePlan({
    snapshot, root: process.cwd(), accountId: 'au_test', repositoryId: 'github:owner/repo', source: 'github',
    captureKind: 'agent', connectionId: 'conn_test',
    wrangler: { storage_bucket: 'customer-assets', r2_binding: 'WEBSITE_ASSETS', database_name: 'customer-db', d1_binding: 'DB' },
  });
  assert.equal(plan.row.root_hash, snapshot.rootHash);
  assert.equal(plan.row.policy_hash, snapshot.policyHash);
  assert.equal(plan.row.metadata_root, snapshot.semantic.rootHash);
  assert.equal(plan.row.classifier_format, 'agentsam-filemeta');
  assert.equal(plan.row.storage_namespace, 'customer-assets');
  assert.equal(plan.row.storage_provider, 'r2');
  assert.equal(plan.row.status, 'ready');
  assert.match(plan.row.manifest_hash, /^sha256:[0-9a-f]{64}$/);
  assert.equal(plan.row.capture_source_kind, 'repository');
  assert.match(plan.row.storage_key, /^agentsam_fs_merkle_snapshots\//);
  const sql = merklePersistenceUpsertSql(plan.row);
  assert.match(sql, /INSERT INTO agentsam_fs_merkle_snapshots/);
  assert.match(sql, /metadata_root/);
  assert.match(sql, /classifier_source/);
  assert.match(sql, /\(SELECT id FROM code_repositories WHERE account_id = 'au_test'/);
  assert.doesNotMatch(sql, /resolved_commit_sha|storage_bucket|storage_backend/);
  assert.doesNotMatch(sql, /agentsam_fs_merkle_edges/);
});

test('deploy captures map to manual with linkage in metadata, and a parent adds a DAG edge', () => {
  const snapshot = {
    format: 'agentsam-merkle', version: 1, algorithm: 'sha256', rootHash: `sha256:${'1'.repeat(64)}`,
    entries: [], stats: { files: 0, directories: 0, symlinks: 0, bytes: 0 },
  };
  const plan = buildMerklePersistencePlan({
    snapshot, root: process.cwd(), accountId: 'au_test', repositoryId: 'local:demo', source: 'local',
    captureKind: 'deploy', deploymentId: 'dep1', parentSnapshotId: 'mrs_parent',
    wrangler: { storage_bucket: 'b', r2_binding: 'WEBSITE_ASSETS', database_name: 'd', d1_binding: 'DB' },
  });
  assert.equal(plan.row.capture_kind, 'manual');
  assert.equal(plan.row.capture_source_kind, 'filesystem');
  assert.equal(plan.row.metadata.deployment_id, 'dep1');
  const sql = merklePersistenceUpsertSql(plan.row);
  assert.match(sql, /INSERT OR IGNORE INTO agentsam_fs_merkle_edges/);
  assert.match(sql, /graph_generation \+ 1 FROM agentsam_fs_merkle_snapshots/);
});

test('non-deploy persistence requires execution provenance', () => {
  const snapshot = {
    format: 'agentsam-merkle', version: 1, algorithm: 'sha256', rootHash: `sha256:${'1'.repeat(64)}`,
    policyHash: `sha256:${'2'.repeat(64)}`, entries: [], stats: { files: 0, directories: 0, symlinks: 0, bytes: 0 },
  };
  assert.throws(() => buildMerklePersistencePlan({
    snapshot, root: process.cwd(), accountId: 'au_test', repositoryId: 'github:owner/repo', captureKind: 'agent',
    wrangler: { storage_bucket: 'customer-assets', r2_binding: 'WEBSITE_ASSETS', database_name: 'customer-db', d1_binding: 'DB' },
  }), /execution_provenance_required/);
});

test('explicit environment cannot fall through to base host storage', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-env-'));
  try {
    for (const [ext, body] of [
      ['toml', '[[r2_buckets]]\nbinding = "WEBSITE_ASSETS"\nbucket_name = "platform"\n'],
      ['json', JSON.stringify({ r2_buckets: [{ binding: 'WEBSITE_ASSETS', bucket_name: 'platform' }], env: { customer: {} } })],
    ]) {
      const config = path.join(dir, 'wrangler.' + ext); fs.writeFileSync(config, body);
      assert.throws(() => resolveWranglerMerklePersistence({ configPath: config, environment: 'customer', r2Only: true }), /wrangler_r2_binding_not_found/);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('account-scoped immutable snapshots and ancestry execute against SQLite', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON; CREATE TABLE code_repositories(id TEXT PRIMARY KEY, account_id TEXT, provider TEXT, repo_full_name TEXT, source_uri TEXT);' + MERKLE_SNAPSHOT_SCHEMA_SQL);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-merkle-sql-'));
  try {
    fs.writeFileSync(path.join(root, 'a'), 'a');
    const snapshot = await buildMerkleTree(root);
    const plan = (accountId, repositoryId = 'local:demo', parentSnapshotId = null) => buildMerklePersistencePlan({ snapshot, root, accountId, repositoryId, parentSnapshotId, captureKind: 'agent', connectionId: 'conn', wrangler: { storage_bucket: 'b', database_name: 'd' } });
    const a = plan('acct_a'), b = plan('acct_b');
    assert.notEqual(a.snapshot_id, b.snapshot_id);
    db.exec(merklePersistenceUpsertSql(a.row)); db.exec(merklePersistenceUpsertSql(b.row));
    db.exec(merklePersistenceUpsertSql({ ...a.row, storage_namespace: 'evil' }));
    assert.equal(db.prepare('SELECT storage_namespace FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=?').get(a.snapshot_id).storage_namespace, 'b');
    assert.throws(() => db.exec(merklePersistenceUpsertSql(plan('acct_b','local:demo', a.snapshot_id).row)));
    assert.throws(() => db.exec(merklePersistenceUpsertSql(plan('acct_a','local:other', a.snapshot_id).row)));
    const child = plan('acct_a','local:demo',a.snapshot_id);
    db.exec(merklePersistenceUpsertSql(child.row));
    assert.equal(db.prepare('SELECT graph_generation FROM agentsam_fs_merkle_snapshots WHERE snapshot_id=?').get(child.snapshot_id).graph_generation, 1);
    assert.equal(db.prepare('SELECT count(*) AS count FROM agentsam_fs_merkle_edges').get().count, 1);
    db.exec(merklePersistenceUpsertSql(child.row));
    assert.equal(db.prepare('SELECT count(*) AS count FROM agentsam_fs_merkle_edges').get().count, 1);
  } finally { db.close(); fs.rmSync(root, { recursive: true, force: true }); }
});

test('publication uses the resolved bucket, exact manifest bytes and never deletes on ambiguous D1 failure', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-merkle-upload-'));
  try {
    fs.writeFileSync(path.join(root, 'source'), 'data');
    const snapshot = await buildMerkleTree(root);
    const snapshotPath = path.join(root, 'snapshot.json'); fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2));
    const plan = buildMerklePersistencePlan({ snapshot, root, accountId: 'acct', repositoryId: 'local:demo', captureKind: 'agent', connectionId: 'conn', wrangler: { config_path: path.join(root, 'wrangler.json'), storage_bucket: 'customer-assets', r2_binding: 'WEBSITE_ASSETS', database_name: 'customer-db', d1_binding: 'DB' } });
    const log = path.join(root, 'calls'), uploaded = path.join(root, 'uploaded');
    const bin = path.join(root, 'wrangler');
    fs.writeFileSync(bin, '#!/bin/sh\nprintf "%s\\n" "$*" >> "' + log + '"\nif [ "$1" = r2 ] && [ "$3" = put ]; then cp "$6" "' + uploaded + '"; exit 0; fi\nif [ "$1" = d1 ]; then exit 1; fi\nexit 99\n', { mode: 0o700 });
    assert.equal(persistMerkleSnapshotCloudflare({ snapshotPath, snapshot, plan, dryRun: true }).storage_bucket, 'customer-assets');
    assert.throws(() => persistMerkleSnapshotCloudflare({ snapshotPath, snapshot, plan, wranglerBin: bin }));
    const calls = fs.readFileSync(log,'utf8');
    assert.match(calls, /r2 object put customer-assets\//);
    assert.match(calls, /d1 execute DB/);
    assert.doesNotMatch(calls, /object delete/);
    assert.equal(fs.readFileSync(uploaded, 'utf8'), JSON.stringify(snapshot));
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
