import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MEMORY_HASH_VERSION,
  canonicalContentInput,
  decideMemoryCommit,
  hashMemoryRecord,
  memoryFieldsEqual,
  normalizeSemanticText,
  sensitivityDowngrade,
  validateMemoryInput,
  MEMORY_SCHEMA_SQL,
  resolveMemoryProjectionTarget,
} from '../../src/memory/commit.js';

const base = {
  key: 'preference:ui:dark-mode',
  type: 'preference',
  title: 'Dark mode',
  content: 'Sam prefers dark interfaces.',
  summary: null,
  importance: 7,
  tags: ['ui', 'theme'],
  pinned: false,
  sensitivity: 'normal',
};

test('validation follows the table CHECK, not the wider CLI type set', () => {
  assert.ok(validateMemoryInput(base));
  assert.equal(validateMemoryInput({ ...base, type: 'event' }), null);
  assert.equal(validateMemoryInput({ ...base, type: 'error' }), null);
  assert.equal(validateMemoryInput({ ...base, key: 'no-colons' }), null);
  assert.equal(validateMemoryInput({ ...base, content: '   ' }), null);
  assert.equal(validateMemoryInput({ ...base, importance: 11 }), null);
  assert.equal(validateMemoryInput({ ...base, sensitivity: 'public' }), null);
});

test('validation normalizes key, tags, and defaults', () => {
  const input = validateMemoryInput({
    key: 'Fact:Sam:City', title: ' City ', content: ' Lafayette. ', tags: ['LA', 'la', ' Home '],
  });
  assert.equal(input.key, 'fact:sam:city');
  assert.equal(input.type, 'fact');
  assert.equal(input.title, 'City');
  assert.equal(input.content, 'Lafayette.');
  assert.deepEqual(input.tags, ['la', 'home']);
  assert.equal(input.importance, 5);
  assert.equal(input.sensitivity, 'normal');
});

test('canonical content input is order-stable and tag-order independent', () => {
  assert.equal(
    canonicalContentInput(base),
    canonicalContentInput({ ...base, tags: ['theme', 'ui'] }),
  );
  assert.notEqual(
    canonicalContentInput(base),
    canonicalContentInput({ ...base, content: 'Sam prefers light interfaces.' }),
  );
});

test('semantic normalization ignores case and formatting', () => {
  assert.equal(
    normalizeSemanticText({ title: 'Dark  Mode', summary: null, content: 'SAM prefers\ndark interfaces.' }),
    normalizeSemanticText({ title: 'dark mode', summary: '', content: 'Sam prefers dark interfaces.' }),
  );
});

test('hashes are deterministic, versioned, and distinct per kind', async () => {
  const first = await hashMemoryRecord(base);
  const second = await hashMemoryRecord({ ...base, tags: ['theme', 'ui'] });
  assert.equal(first.contentHash, second.contentHash);
  assert.equal(first.semanticHash, second.semanticHash);
  assert.match(first.contentHash, /^[0-9a-f]{64}$/);
  assert.notEqual(first.contentHash, first.semanticHash);
  assert.equal(first.hashVersion, MEMORY_HASH_VERSION);
  const changed = await hashMemoryRecord({ ...base, content: 'Sam prefers light interfaces.' });
  assert.notEqual(first.contentHash, changed.contentHash);
  assert.notEqual(first.semanticHash, changed.semanticHash);
});

const existingRow = {
  id: 'mem_1',
  memory_key: base.key,
  memory_type: base.type,
  title: base.title,
  content: base.content,
  summary: null,
  importance: 7,
  tags: JSON.stringify(base.tags),
  is_pinned: 0,
  sensitivity: 'normal',
  status: 'active',
  revision: 3,
  content_hash: 'hosted-algorithm-hash',
  idempotency_key: null,
};

test('commit decision: create, unchanged noop despite hosted hash, update', async () => {
  const hashes = await hashMemoryRecord(base);
  assert.equal(decideMemoryCommit(null, base, hashes).action, 'create');
  // Field equality wins over hash-algorithm drift: re-saving identical
  // content must not bump revision just because hashes were recomputed.
  assert.equal(decideMemoryCommit(existingRow, base, hashes).action, 'noop');
  const edited = { ...base, content: 'Sam prefers dark interfaces everywhere.' };
  assert.equal(
    decideMemoryCommit(existingRow, edited, await hashMemoryRecord(edited)).action,
    'update',
  );
});

test('commit decision: idempotency replay is noop, reuse with new content conflicts', async () => {
  const row = { ...existingRow, idempotency_key: 'cli_abc' };
  const replay = { ...base, idempotencyKey: 'cli_abc' };
  assert.equal(decideMemoryCommit(row, replay, await hashMemoryRecord(replay)).action, 'noop');
  const reused = { ...base, content: 'Different.', idempotencyKey: 'cli_abc' };
  assert.equal(decideMemoryCommit(row, reused, await hashMemoryRecord(reused)).action, 'conflict');
});

test('field equality covers importance, pinning, and archived status', () => {
  assert.ok(memoryFieldsEqual(existingRow, base));
  assert.ok(!memoryFieldsEqual(existingRow, { ...base, importance: 8 }));
  assert.ok(!memoryFieldsEqual(existingRow, { ...base, pinned: true }));
  assert.ok(!memoryFieldsEqual({ ...existingRow, status: 'archived' }, base));
});

test('sensitivity downgrade is detected, upgrade is not', () => {
  assert.ok(sensitivityDowngrade({ sensitivity: 'internal' }, { sensitivity: 'normal' }));
  assert.ok(!sensitivityDowngrade({ sensitivity: 'normal' }, { sensitivity: 'internal' }));
  assert.ok(!sensitivityDowngrade({ sensitivity: 'internal' }, { sensitivity: 'internal' }));
});

test('projection target registry is pluggable with a safe default', async () => {
  assert.equal(resolveMemoryProjectionTarget('cloudflare_vectorize'), 'cloudflare_vectorize');
  assert.equal(resolveMemoryProjectionTarget('none'), 'none');
  assert.equal(resolveMemoryProjectionTarget('bogus'), 'cloudflare_vectorize');
  assert.equal(resolveMemoryProjectionTarget(undefined), 'cloudflare_vectorize');
  assert.equal(resolveMemoryProjectionTarget('node_api_pgvector'), 'node_api_pgvector');
  assert.match(MEMORY_SCHEMA_SQL, /agentsam_memory_records/);
  assert.match(MEMORY_SCHEMA_SQL, /hash_version INTEGER NOT NULL/);
  assert.match(MEMORY_SCHEMA_SQL, /CREATE UNIQUE INDEX IF NOT EXISTS idx_agentsam_memory_records_idempotency/);
  assert.match(MEMORY_SCHEMA_SQL, /claim_token TEXT/);
  assert.match(MEMORY_SCHEMA_SQL, /status IN \\('pending','failed','processing'\\)/);
  assert.doesNotMatch(MEMORY_SCHEMA_SQL, /projection_target = 'node_api_pgvector'/);
  assert.equal(resolveMemoryProjectionTarget('cloudflare_vectorize', { canonical: false }), 'node_api_pgvector');
  assert.equal(resolveMemoryProjectionTarget('none', { canonical: false }), 'none');
});
