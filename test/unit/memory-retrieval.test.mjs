import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MEMORY_BACKENDS,
  PROJECTION_RETRY,
  assertMemoryBackend,
  canReuseProjection,
  decideProjection,
  embeddingTextForRecord,
  ftsMatchExpression,
  mergeRetrievalCandidates,
  projectionRetryDelaySeconds,
  resolveRetrievalOptions,
  vectorMetadataForRecord,
  resolveCloudflareMemoryProfile,
  embedCloudflareMemoryText,
} from '../../src/memory/retrieval.js';

/* ------------------------------------------------------------------ */
/* Projection decisions + sensitivity                                  */
/* ------------------------------------------------------------------ */

const record = (overrides = {}) => ({
  id: 'mem_1', account_id: 'au_1', memory_key: 'fact:ui:dark',
  memory_type: 'fact', title: 'Dark', summary: null,
  content: 'Prefers dark interfaces.', sensitivity: 'normal',
  status: 'active', revision: 2, ...overrides,
});

test('confidential/secret records are never projected', () => {
  for (const sensitivity of ['confidential', 'secret']) {
    const decision = decideProjection(
      { operation: 'upsert', revision: 2 }, record({ sensitivity }));
    assert.equal(decision.action, 'delete');
    assert.equal(decision.reason, 'withheld_sensitivity');
  }
});

test('projection decisions: upsert, deactivate, gone, stale revision', () => {
  assert.equal(decideProjection({ operation: 'upsert', revision: 2 }, record()).action, 'upsert');
  assert.equal(decideProjection({ operation: 'deactivate', revision: 3 }, record()).action, 'delete');
  assert.equal(decideProjection({ operation: 'upsert', revision: 2 }, null).action, 'delete');
  assert.equal(
    decideProjection({ operation: 'upsert', revision: 1 }, record()).action, 'skip');
  assert.equal(
    decideProjection({ operation: 'upsert', revision: 2 }, record({ status: 'archived' })).action,
    'delete');
});

test('retry backoff is bounded and dead-letters', () => {
  assert.equal(projectionRetryDelaySeconds(0), 60);
  assert.equal(projectionRetryDelaySeconds(1), 120);
  assert.equal(projectionRetryDelaySeconds(4), 960);
  assert.equal(projectionRetryDelaySeconds(PROJECTION_RETRY.maxAttempts), null);
  assert.equal(projectionRetryDelaySeconds(99), null);
});

test('embedding text and vector metadata carry account + sensitivity', () => {
  assert.match(embeddingTextForRecord(record()), /Dark\nPrefers dark/);
  const metadata = vectorMetadataForRecord(record());
  assert.equal(metadata.account_id, 'au_1');
  assert.equal(metadata.sensitivity, 'normal');
  assert.equal(metadata.memory_type, 'fact');
  assert.equal(metadata.revision, undefined);
});

test('embedding reuse requires a completed upsert and identical semantic/filter metadata', () => {
  const current = record({ semantic_hash: 'semantic-v1' });
  const previous = {
    operation: 'upsert',
    status: 'completed',
    semantic_hash: 'semantic-v1',
    payload_json: JSON.stringify({
      account_id: 'au_1',
      memory_key: 'fact:ui:dark',
      memory_type: 'fact',
      sensitivity: 'normal',
    }),
  };
  assert.equal(canReuseProjection(previous, current), true);
  assert.equal(canReuseProjection({ ...previous, operation: 'delete' }, current), false);
  assert.equal(canReuseProjection({ ...previous, status: 'failed' }, current), false);
  assert.equal(canReuseProjection({ ...previous, semantic_hash: 'different' }, current), false);
  assert.equal(canReuseProjection({
    ...previous,
    payload_json: JSON.stringify({ account_id: 'au_1', memory_key: 'fact:ui:dark', memory_type: 'fact', sensitivity: 'secret' }),
  }, current), false);
});

/* ------------------------------------------------------------------ */
/* FTS5 query safety                                                   */
/* ------------------------------------------------------------------ */

test('FTS expression quotes terms and strips operators', () => {
  assert.equal(ftsMatchExpression('dark mode'), '"dark" OR "mode"');
  assert.equal(ftsMatchExpression('a OR b; DROP'), '"or" OR "drop"');
  assert.equal(ftsMatchExpression('  '), null);
  assert.equal(ftsMatchExpression('x'), null);
});

/* ------------------------------------------------------------------ */
/* Relevance gating + merge                                            */
/* ------------------------------------------------------------------ */

test('semantic candidates below threshold are dropped', () => {
  const merged = mergeRetrievalCandidates({
    semantic: [{ id: 'a', score: 0.9 }, { id: 'b', score: 0.4 }],
  });
  assert.deepEqual(merged.map(hit => hit.id), ['a']);
});

test('exact key always kept; withheld always dropped; limit capped', () => {
  const merged = mergeRetrievalCandidates({
    exact: [{ id: 'exact1' }, { id: 'secret1', withheld: true }],
    semantic: Array.from({ length: 30 }, (_, i) => ({ id: `s${i}`, score: 0.99 - i / 100 })),
  }, { limit: 500 });
  assert.equal(merged[0].id, 'exact1');
  assert.ok(!merged.some(hit => hit.id === 'secret1'));
  assert.equal(merged.length, 20);
});

test('lexical bm25 order preserved, scores transparent per source', () => {
  const merged = mergeRetrievalCandidates({
    lexical: [{ id: 'best', rank: -9 }, { id: 'worse', rank: -1 }],
    semantic: [{ id: 'best', score: 0.8 }],
  });
  assert.equal(merged[0].id, 'best');
  assert.equal(merged[0].sources.semantic.score, 0.8);
  assert.ok(merged[0].sources.lexical.normalized > merged[1].sources.lexical.normalized);
});

test('threshold cannot be lowered past the floor', () => {
  assert.equal(resolveRetrievalOptions({ threshold: 0.01 }).threshold, 0.35);
  assert.equal(resolveRetrievalOptions({}).threshold, 0.55);
  assert.equal(resolveRetrievalOptions({ limit: 999 }).limit, 20);
});

/* ------------------------------------------------------------------ */
/* Backend contract — fakes, clearly labeled.                          */
/* Live backends must pass this same suite against real services       */
/* before being advertised; CI proves the contract shape and the       */
/* filter/gating semantics, not vendor availability.                   */
/* ------------------------------------------------------------------ */

function fakeBackend(name) {
  const store = new Map();
  return {
    name,
    async health() { return { ok: true, detail: 'fake' }; },
    async upsert(vectors) {
      for (const vector of vectors) store.set(vector.id, vector);
      return { upserted: vectors.length };
    },
    async query(vector, { topK = 8, filter = {} } = {}) {
      const matches = [...store.values()]
        .filter(v => !filter.account_id || v.metadata.account_id === filter.account_id)
        .filter(v => !filter.sensitivity?.$in
          || filter.sensitivity.$in.includes(v.metadata.sensitivity))
        .map(v => ({
          id: v.id,
          score: v.values.reduce((sum, x, i) => sum + x * (vector[i] ?? 0), 0),
          metadata: v.metadata,
        }))
        .sort((a, b) => b.score - a.score)
        .slice(0, topK);
      return { matches };
    },
    async delete(ids) {
      let deleted = 0;
      for (const id of ids) if (store.delete(id)) deleted += 1;
      return { deleted };
    },
  };
}

for (const name of Object.keys(MEMORY_BACKENDS)) {
  test(`backend contract (fake): ${name}`, async () => {
    const backend = assertMemoryBackend(fakeBackend(name));
    const health = await backend.health();
    assert.equal(typeof health.ok, 'boolean');

    await backend.upsert([
      { id: 'm1', values: [1, 0], metadata: { account_id: 'au_1', sensitivity: 'normal' } },
      { id: 'm2', values: [0, 1], metadata: { account_id: 'au_2', sensitivity: 'normal' } },
      { id: 'm3', values: [1, 0], metadata: { account_id: 'au_1', sensitivity: 'secret' } },
    ]);
    const { matches } = await backend.query([1, 0], {
      topK: 8,
      filter: { account_id: 'au_1', sensitivity: { $in: ['normal', 'internal'] } },
    });
    assert.deepEqual(matches.map(m => m.id), ['m1']);

    const { deleted } = await backend.delete(['m1']);
    assert.equal(deleted, 1);
    const after = await backend.query([1, 0], { filter: { account_id: 'au_1' } });
    assert.ok(!after.matches.some(m => m.id === 'm1'));
  });
}

test('external backends are opt-in; zero-config backends require nothing', () => {
  assert.equal(MEMORY_BACKENDS.local_exact.requiresIntegration, false);
  assert.equal(MEMORY_BACKENDS.cloudflare_vectorize.requiresIntegration, false);
  assert.equal(MEMORY_BACKENDS.supabase_pgvector.requiresIntegration, true);
  assert.equal(MEMORY_BACKENDS.postgres_pgvector.requiresIntegration, true);
  assert.throws(() => assertMemoryBackend({ name: 'bogus' }), /missing|unknown/);
});

test('Cloudflare memory uses direct Workers AI by default; gateway is opt-in', async () => {
  const calls = [];
  const ai = { async run(...args) {
    calls.push(args);
    return { data: [Array(1024).fill(0.1)] };
  }};
  const direct = resolveCloudflareMemoryProfile();
  assert.equal(direct.gatewayId, '');
  await embedCloudflareMemoryText(ai, 'test', direct);
  assert.deepEqual(calls[0], ['@cf/baai/bge-m3', { text: ['test'] }]);
  const gated = resolveCloudflareMemoryProfile({ AGENTSAM_MEMORY_AI_GATEWAY_ID: 'owner-configured' });
  assert.equal(gated.key, direct.key);
  await embedCloudflareMemoryText(ai, 'test', gated);
  assert.deepEqual(calls[1][2], { gateway: { id: 'owner-configured', skipCache: false } });
  let attempts = 0;
  await assert.rejects(embedCloudflareMemoryText({async run() {
    attempts++; throw Error('gateway unavailable');
  }}, 'test', gated), /gateway unavailable/);
  assert.equal(attempts, 1);
});

test('embedding profile requires compatible model dimensions and separate index', async () => {
  assert.throws(() => resolveCloudflareMemoryProfile({AGENTSAM_MEMORY_EMBED_DIMS: 384}),
    /requires_separate_index/);
  assert.throws(() => resolveCloudflareMemoryProfile({AGENTSAM_MEMORY_EMBED_DIMS: 'invalid'}),
    /profile_invalid/);
  const profile = resolveCloudflareMemoryProfile({
    AGENTSAM_MEMORY_EMBED_MODEL: '@example/model',
    AGENTSAM_MEMORY_EMBED_DIMS: '3',
    AGENTSAM_MEMORY_VECTORIZE_INDEX: 'another-index',
  });
  assert.equal(profile.dimensions, 3);
  assert.notEqual(profile.key, resolveCloudflareMemoryProfile().key);
  assert.deepEqual(await embedCloudflareMemoryText({async run(model) {
    assert.equal(model, '@example/model'); return { data: [[0, 1, 0]] };
  }}, 'test', profile), [0, 1, 0]);
  await assert.rejects(embedCloudflareMemoryText({async run() {
    return {data:[[1, 2]]};
  }}, 'test', profile), /unexpected_embedding_dimensions/);
  await assert.rejects(embedCloudflareMemoryText({async run() {
    return {data:[[1, NaN, 2]]};
  }}, 'test', profile), /unexpected_embedding_dimensions/);
});

test('embedding reuse is isolated by profile', () => {
  const current = record({ semantic_hash: 'hash' });
  const previous = {
    operation: 'upsert', status: 'completed', semantic_hash: 'hash',
    payload_json: JSON.stringify({...vectorMetadataForRecord(current), embedding_profile:'profile-a'}),
  };
  assert.equal(canReuseProjection(previous, current, 'profile-a'), true);
  assert.equal(canReuseProjection(previous, current, 'profile-b'), false);
  assert.equal(canReuseProjection({...previous,payload_json:JSON.stringify(vectorMetadataForRecord(current))},
    current, 'profile-a'), false);
});
