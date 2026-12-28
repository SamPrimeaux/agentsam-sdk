import assert from 'node:assert/strict';
import test from 'node:test';
import { BUILD_VIEWS, buildHref, normalizeBuildSearch } from './build-search.mjs';

const tunnel = '5a470b07-7aeb-47e1-b04d-000000000001';
test('Build navigation publishes only the four implemented surfaces', () => {
  assert.deepEqual(BUILD_VIEWS.map(view => view.id), ['workers', 'tunnels', 'machines', 'operations']);
  for (const {id} of BUILD_VIEWS) {
    assert.equal(buildHref(id), '/admin/build?view=' + id);
    assert.equal(normalizeBuildSearch({view:id}).view, id);
  }
  assert.deepEqual(normalizeBuildSearch({view:'unimplemented'}), {view:'workers'});
});

test('Build links preserve valid resource identifiers but do not accept owner or foreign selectors', () => {
  assert.deepEqual(normalizeBuildSearch({view:'workers', worker:'worker-a', tunnel, account_id:'foreign'}), {view:'workers', worker:'worker-a'});
  assert.deepEqual(normalizeBuildSearch({view:'workers', worker:123}), {view:'workers', worker:'123'});
  assert.deepEqual(normalizeBuildSearch({view:'workers', worker:'../../private'}), {view:'workers'});
  assert.deepEqual(normalizeBuildSearch({view:'tunnels', tunnel, worker:'wrong'}), {view:'tunnels', tunnel});
  assert.deepEqual(normalizeBuildSearch({view:'tunnels', tunnel:['fake']}), {view:'tunnels'});
});

test('OAuth return status and operations section survive safe route normalization', () => {
  assert.deepEqual(normalizeBuildSearch({view:'operations', section:'email', connection:'cloudflare', result:'connected'}), {view:'operations', section:'email', connection:'cloudflare', result:'connected'});
  assert.deepEqual(normalizeBuildSearch({view:'operations', section:'unknown', result:'connected'}), {view:'operations', section:'webhooks'});
  assert.deepEqual(normalizeBuildSearch({view:'machines', connection:'evil', result:'error'}), {view:'machines'});
});
