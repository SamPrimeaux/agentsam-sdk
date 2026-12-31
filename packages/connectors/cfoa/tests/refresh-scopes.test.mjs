import assert from 'node:assert/strict';
import { test } from 'node:test';
import { reconcileCloudflareRefreshScopes } from '@inneranimalmedia/agentsam-connector-cloudflare';

const prior = ['offline_access', 'd1.read', 'workers-scripts.read'];

test('absent scope field retains prior authorization', () => {
  assert.deepEqual(reconcileCloudflareRefreshScopes(prior, { access_token: 'rotated' }), prior);
});
test('explicit scope response narrows the grant and never expands it', () => {
  assert.deepEqual(reconcileCloudflareRefreshScopes(prior, { scope: 'd1.read images.read d1.read' }), ['d1.read']);
});
test('an explicit empty scope field removes effective permissions', () => {
  assert.deepEqual(reconcileCloudflareRefreshScopes(prior, { scope: '' }), []);
});
test('malformed explicit scope does not preserve stale privileges', () => {
  for (const scope of [null, [], 42]) assert.deepEqual(reconcileCloudflareRefreshScopes(prior, { scope }), []);
});
test('explicit identical scope and ordering preserve existing authority', () => {
  assert.deepEqual(reconcileCloudflareRefreshScopes(prior, { scope: 'workers-scripts.read d1.read offline_access' }), prior);
});
