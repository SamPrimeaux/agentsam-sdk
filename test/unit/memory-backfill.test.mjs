import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLegacyMemoryRecord,
  shouldProjectLegacyMemoryRecord,
} from '../../apps/local-studio/backend/worker/studio-memory-backfill.js';

const legacy = {
  id: 'mem_legacy_1', account_id: 'acct_1',
  memory_key: 'preference:ui:dark-mode', memory_type: 'preference',
  title: 'Dark mode', content: 'Prefers dark interfaces.', summary: 'UI preference',
  importance: 7, tags: JSON.stringify(['ui', 'theme']), status: 'active',
  is_pinned: 1, sensitivity: 'normal', revision: 4, source: 'user',
  source_ref: 'conversation:123', repository_id: 'repo_1', project_id: 'project_1',
  idempotency_key: 'idem_1', source_client: 'cli', scope_type: 'project',
  scope_id: 'project_1', metadata_json: JSON.stringify({ origin: 'legacy' }),
  created_at: 100, updated_at: 200,
};

test('legacy backfill preserves account ownership, identity, revision and metadata', () => {
  const record = buildLegacyMemoryRecord(legacy, {
    contentHash: 'a'.repeat(64), semanticHash: 'b'.repeat(64), hashVersion: 1,
  });
  assert.equal(record.id, legacy.id);
  assert.equal(record.account_id, legacy.account_id);
  assert.equal(record.memory_key, legacy.memory_key);
  assert.equal(record.revision, 4);
  assert.equal(record.repository_id, 'repo_1');
  const unscoped = buildLegacyMemoryRecord({ ...legacy, repository_id: 'account-owned' }, {
    contentHash: 'c'.repeat(64), semanticHash: 'd'.repeat(64), hashVersion: 1,
  });
  assert.equal(unscoped.repository_id, null);
  assert.equal(record.project_id, 'project_1');
  assert.equal(record.idempotency_key, 'idem_1');
  assert.deepEqual(JSON.parse(record.tags), ['ui', 'theme']);
  const metadata = JSON.parse(record.metadata_json);
  assert.equal(metadata.origin, 'legacy');
  assert.equal(metadata.hash_version, 1);
  assert.equal(metadata.migrated_from, 'agentsam_memory');
  assert.equal(metadata.legacy_source_client, 'cli');
  assert.equal(metadata.legacy_scope_type, 'project');
  assert.equal(metadata.legacy_scope_id, 'project_1');
});

test('legacy idempotency collisions are preserved in metadata, not copied as authority', () => {
  const record = buildLegacyMemoryRecord(legacy, {
    contentHash: 'a'.repeat(64), semanticHash: 'b'.repeat(64), hashVersion: 1,
  }, { idempotencyKey: null, idempotencyConflict: true });
  assert.equal(record.idempotency_key, null);
  assert.equal(JSON.parse(record.metadata_json).legacy_idempotency_key, 'idem_1');
});

test('only active normal/internal legacy records are projected', () => {
  assert.equal(shouldProjectLegacyMemoryRecord(legacy, 'cloudflare_vectorize'), true);
  assert.equal(shouldProjectLegacyMemoryRecord({ ...legacy, sensitivity: 'internal' }, 'cloudflare_vectorize'), true);
  for (const sensitivity of ['confidential', 'secret']) {
    assert.equal(shouldProjectLegacyMemoryRecord({ ...legacy, sensitivity }, 'cloudflare_vectorize'), false);
  }
  assert.equal(shouldProjectLegacyMemoryRecord({ ...legacy, status: 'archived' }, 'cloudflare_vectorize'), false);
  assert.equal(shouldProjectLegacyMemoryRecord(legacy, 'none'), false);
});
