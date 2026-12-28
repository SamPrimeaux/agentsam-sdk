import assert from 'node:assert/strict';
import test from 'node:test';
import { ANALYTICS_DASHBOARD_SECTIONS, normalizeAnalyticsDashboardSection } from '../dist/frontend/index.js';
import { startAnalyticsRequest } from '../dist/frontend/request.js';

test('every platform dashboard has a stable navigable key', () => {
  const keys = ANALYTICS_DASHBOARD_SECTIONS.map((section) => section.key);
  assert.deepEqual(keys, ['overview', 'usage', 'tool-usage', 'performance', 'health', 'scores', 'finance', 'security']);
  for (const key of keys) assert.equal(normalizeAnalyticsDashboardSection(key), key);
  for (const invalid of [undefined, null, '', 'workers', '../health', ['health']]) {
    assert.equal(normalizeAnalyticsDashboardSection(invalid), 'overview');
  }
});

test('cancel aborts an in-flight read and discards an uncooperative transport result', async () => {
  let resolve, signal;
  const events = [];
  const cancel = startAnalyticsRequest((s) => {
    signal = s;
    return new Promise((r) => { resolve = r; });
  }, { success: (data) => events.push(data), failure: (error) => events.push(error) });
  await Promise.resolve();
  cancel();
  assert.equal(signal.aborted, true);
  resolve('obsolete');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, []);
});

test('stalled reads time out, abort and cannot overwrite the timeout with late success', async () => {
  let resolve, signal;
  const events = [];
  await new Promise((done) => {
    startAnalyticsRequest((s) => {
      signal = s;
      return new Promise((r) => { resolve = r; });
    }, {
      success: (data) => events.push(data),
      failure: (error) => { events.push(error.message); done(); },
    }, 5);
  });
  assert.equal(signal.aborted, true);
  resolve('late');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(events, ['analytics_request_timeout']);
});

test('successful and rejected requests settle once', async () => {
  const result = await new Promise((resolve, reject) => {
    startAnalyticsRequest(async () => 'ready', { success: resolve, failure: reject });
  });
  assert.equal(result, 'ready');
  const error = await new Promise((resolve) => {
    startAnalyticsRequest(async () => { throw new Error('denied'); }, { success: () => assert.fail('unexpected success'), failure: resolve });
  });
  assert.equal(error.message, 'denied');
});
