import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BETA, IDEMPOTENCY, LIST_LIMITS, METADATA_LIMITS, ERROR_KIND_NAMES, SCHEMAS,
  applyMetadataUpdate, parseListQuery, paginate, requireBeta, requireKeyClass,
  idempotencyKeyFrom, validateMetadata, validateListEnvelope, v1Error, withIdempotency,
} from '../../protocol/v1/index.mjs';

const pairs = (n, keyLen = 5, valLen = 5) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`k${i}`.padEnd(keyLen, 'x'), 'v'.repeat(valLen)]));

test('limits are read from the schemas, not restated', () => {
  assert.deepEqual(METADATA_LIMITS, { maxPairs: 16, maxKeyLength: 64, maxValueLength: 512 });
  assert.equal(LIST_LIMITS.maxLimit, 100);
  assert.equal(LIST_LIMITS.defaultLimit, 20);
  assert.equal(LIST_LIMITS.maxStatusFilter, 16384);
  assert.equal(LIST_LIMITS.maxData, 2000);
  assert.deepEqual(IDEMPOTENCY, { header: 'Idempotency-Key', minLength: 1, maxLength: 256 });
  assert.deepEqual(BETA, { header: 'AgentSam-Beta', value: 'agents=v1' });
});

// Every documented min/max/enum boundary: [name, value, expected field, expected constraint | null when valid]
const metadataCases = [
  ['16 pairs ok', pairs(16), null, null],
  ['17 pairs', pairs(17), 'metadata', 'maxProperties'],
  ['key length 64 ok', { ['k'.repeat(64)]: 'v' }, null, null],
  ['key length 65', { ['k'.repeat(65)]: 'v' }, 'metadata.' + 'k'.repeat(65), 'maxLength'],
  ['empty key', { '': 'v' }, 'metadata.""', 'minLength'],
  ['value length 512 ok', { a: 'v'.repeat(512) }, null, null],
  ['value length 513', { a: 'v'.repeat(513) }, 'metadata.a', 'maxLength'],
  ['non-string value', { a: 1 }, 'metadata.a', 'type'],
  ['not an object', 'x', 'metadata', 'type'],
];
for (const [name, value, field, constraint] of metadataCases) {
  test(`metadata: ${name}`, () => {
    const result = validateMetadata(value);
    if (!constraint) return assert.equal(result.ok, true);
    assert.equal(result.ok, false);
    assert.equal(result.error.http_status, 400);
    assert.equal(result.error.code, 'INVALID_ARGUMENT');
    assert.equal(result.error.details.field, field);
    assert.equal(result.error.details.constraint, constraint);
  });
}

test('metadata update: omit preserves, {} clears, object replaces ALL', () => {
  const current = { a: '1', b: '2' };
  assert.deepEqual(applyMetadataUpdate(current, undefined).value, current);
  assert.deepEqual(applyMetadataUpdate(current, {}).value, {});
  assert.deepEqual(applyMetadataUpdate(current, { c: '3' }).value, { c: '3' });
  const bad = applyMetadataUpdate(current, { c: 3 });
  assert.equal(bad.ok, false);
  assert.equal(bad.error.details.field, 'metadata.c');
});

const queryCases = [
  ['limit 1 ok', { limit: '1' }, null],
  ['limit 100 ok', { limit: '100' }, null],
  ['limit 0', { limit: '0' }, ['limit', 'minimum']],
  ['limit 101', { limit: '101' }, ['limit', 'maximum']],
  ['limit non-numeric', { limit: 'abc' }, ['limit', 'type']],
  ['order asc ok', { order: 'asc' }, null],
  ['order sideways', { order: 'sideways' }, ['order', 'enum']],
  ['status archived ok', { status: 'archived' }, null],
  ['status unknown', { status: 'deleted' }, ['status', 'enum']],
  ['unknown param', { cursor: 'x' }, ['cursor', 'additionalProperties']],
  ['empty after', { after: '' }, ['after', 'minLength']],
];
for (const [name, query, expected] of queryCases) {
  test(`list query: ${name}`, () => {
    const result = parseListQuery(query);
    if (!expected) return assert.equal(result.ok, true);
    assert.equal(result.ok, false);
    assert.equal(result.error.details.field, expected[0]);
    assert.equal(result.error.details.constraint, expected[1]);
  });
}

test('list query: defaults, repeated status, metadata[key] filters', () => {
  const defaults = parseListQuery({}).value;
  assert.equal(defaults.limit, 20);
  assert.equal(defaults.order, 'desc');
  assert.deepEqual(defaults.statuses, ['active', 'archived'], 'both statuses are included by default');
  const params = new URLSearchParams('status=active&status=archived&metadata[team]=core&limit=5');
  const parsed = parseListQuery(params).value;
  assert.deepEqual(parsed.statuses, ['active', 'archived']);
  assert.deepEqual(parsed.metadata, { team: 'core' });
  assert.equal(parsed.limit, 5);
  assert.equal(parseListQuery({ 'metadata[a]': 'x'.repeat(513) }).ok, false);
  const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`metadata[k${i}]`, 'v']));
  assert.equal(parseListQuery(many).error.details.constraint, 'maxProperties');
  const tooManyStatuses = parseListQuery({ status: new Array(16385).fill('active') });
  assert.equal(tooManyStatuses.error.details.constraint, 'maxItems');
});

const items = Array.from({ length: 57 }, (_, i) => ({
  id: `item_${String(i).padStart(3, '0')}`,
  status: i % 3 === 0 ? 'archived' : 'active',
  created_at: 1000 + Math.floor(i / 4), // deliberate created_at ties; id breaks them
  metadata: i % 5 === 0 ? { team: 'core' } : {},
}));
function walk(query) {
  const seen = [];
  let after = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const page = paginate(items, { ...query, ...(after ? { after } : {}) });
    assert.equal(page.ok, true);
    assert.equal(validateListEnvelope(page.value).ok, true);
    seen.push(...page.value.data.map((x) => x.id));
    if (!page.value.has_more) return seen;
    after = page.value.last_id;
  }
  throw new Error('pagination did not terminate');
}
for (const order of ['asc', 'desc']) {
  test(`pagination ${order}: last_id as after yields every item exactly once`, () => {
    const seen = walk({ order, limit: '10' });
    assert.equal(seen.length, 57);
    assert.equal(new Set(seen).size, 57, 'no repeats');
    const all = paginate(items, { order, limit: '100' }).value.data.map((x) => x.id);
    assert.deepEqual(seen, all, 'no gaps and identical order');
  });
}
test('pagination: status and metadata filters, empty page, unknown cursor', () => {
  const archived = walk({ status: 'archived', limit: '4' });
  assert.equal(archived.length, 19);
  assert.ok(archived.every((id) => items.find((x) => x.id === id).status === 'archived'));
  const core = walk({ 'metadata[team]': 'core', limit: '3' });
  assert.equal(core.length, 12);
  const empty = paginate(items, { 'metadata[team]': 'nobody' }).value;
  assert.deepEqual(empty, { object: 'list', data: [], first_id: null, last_id: null, has_more: false });
  assert.equal(validateListEnvelope(empty).ok, true);
  const gone = paginate(items, { after: 'nope' });
  assert.equal(gone.error.http_status, 404);
  assert.equal(validateListEnvelope({ ...empty, object: 'page' }).ok, false);
  assert.equal(validateListEnvelope({ ...empty, data: new Array(2001).fill({}) }).error.details.constraint, 'maxItems');
  assert.ok(SCHEMAS.list.$id.endsWith('list.v1.schema.json'));
});

test('beta gate: header name and value come from the protocol package', () => {
  assert.equal(requireBeta({ [BETA.header]: BETA.value }).ok, true);
  assert.equal(requireBeta({ [BETA.header.toLowerCase()]: `other=v2, ${BETA.value}` }).ok, true, 'case-insensitive, comma list');
  assert.equal(requireBeta(new Headers({ [BETA.header]: BETA.value })).ok, true);
  for (const headers of [{}, { [BETA.header]: 'agents=v0' }, undefined]) {
    const result = requireBeta(headers);
    assert.equal(result.ok, false);
    assert.equal(result.error.http_status, 400);
    assert.match(result.error.message, /AgentSam-Beta: agents=v1/);
    assert.equal(result.error.details.field, 'header.AgentSam-Beta');
  }
});

test('key class mismatch: 401 without a key, 403 for the wrong class', () => {
  assert.equal(requireKeyClass('admin', { key_class: 'admin' }).ok, true);
  assert.equal(requireKeyClass('admin', null).error.http_status, 401);
  const wrong = requireKeyClass('admin', { key_class: 'project' });
  assert.equal(wrong.error.http_status, 403);
  assert.deepEqual([wrong.error.details.required, wrong.error.details.presented], ['admin', 'project']);
  assert.throws(() => requireKeyClass('root', null), TypeError);
});

test('idempotency key length 1-256', () => {
  assert.equal(idempotencyKeyFrom({}).key, null);
  assert.equal(idempotencyKeyFrom({ 'idempotency-key': 'k' }).ok, true);
  assert.equal(idempotencyKeyFrom({ 'Idempotency-Key': 'k'.repeat(256) }).ok, true);
  assert.equal(idempotencyKeyFrom({ 'Idempotency-Key': '' }).error.details.constraint, 'minLength');
  assert.equal(idempotencyKeyFrom({ 'Idempotency-Key': 'k'.repeat(257) }).error.details.constraint, 'maxLength');
});

test('idempotency: replay returns the original and creates nothing; different body is rejected', async () => {
  const records = new Map();
  const store = { get: async (id) => records.get(id), put: async (id, r) => { records.set(id, r); } };
  let created = 0;
  const create = async () => ({ id: `env_${++created}` });
  const run = (key, body) => withIdempotency({ store, scope: 'POST /agents/environments', headers: key ? { 'Idempotency-Key': key } : {}, body, create });
  const first = await run('abc', { name: 'a', metadata: { x: '1', y: '2' } });
  const replay = await run('abc', { metadata: { y: '2', x: '1' }, name: 'a' });
  assert.equal(first.replayed, false);
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.response, first.response);
  assert.equal(created, 1, 'replay created nothing');
  const clash = await run('abc', { name: 'different' });
  assert.equal(clash.ok, false);
  assert.equal(clash.error.http_status, 409);
  assert.equal(clash.error.details.constraint, 'idempotency_key_reuse');
  assert.equal(created, 1);
  const other = await withIdempotency({ store, scope: 'POST /agents/sessions', headers: { 'Idempotency-Key': 'abc' }, body: { name: 'different' }, create });
  assert.equal(other.replayed, false, 'keys are scoped per route');
  const unkeyed = await run(null, { n: 1 });
  assert.equal(unkeyed.ok, true);
  const emptyKey = await withIdempotency({ store, scope: 's', headers: { 'Idempotency-Key': '' }, body: {}, create });
  assert.equal(emptyKey.ok, false);
});

test('error registry maps each kind to one status and never leaks secrets', () => {
  const expected = { validation: 400, beta_required: 400, unauthenticated: 401, key_class_mismatch: 403, not_found: 404, conflict: 409, spend_limit: 429, rate_limited: 429 };
  assert.deepEqual([...ERROR_KIND_NAMES].sort(), Object.keys(expected).sort());
  for (const [kind, status] of Object.entries(expected)) assert.equal(v1Error(kind).http_status, status, kind);
  assert.equal(v1Error('rate_limited').retryable, true);
  assert.equal(v1Error('spend_limit').retryable, false, 'a hard spend limit is not retryable');
  assert.throws(() => v1Error('teapot'), TypeError);
  const secret = 'sk-live-abcdefghijklmnopqrstuvwxyz0123456789';
  const leaked = v1Error('validation', { message: 'bad', details: { field: 'credential', token: secret, authorization: `Bearer ${secret}`, access_token: secret } });
  assert.equal(JSON.stringify(leaked).includes(secret), false, 'secrets never appear in any error');
});
