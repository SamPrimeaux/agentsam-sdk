import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SETTINGS_SNAPSHOT_TIMEOUT_MS,
  snapshotSettingsWithTimeout,
} from '../src/frontend/snapshot-timeout.ts';

const fakeSnapshot = () => ({ ok: true });

test('a hung snapshot settles as an error instead of loading forever', async () => {
  const hangingHost = { snapshot: () => new Promise(() => {}) };
  await assert.rejects(
    snapshotSettingsWithTimeout(hangingHost, 25),
    /settings_snapshot_timeout/,
  );
});

test('a healthy snapshot still resolves through the timeout wrapper', async () => {
  const host = { snapshot: async () => fakeSnapshot() };
  assert.deepEqual(await snapshotSettingsWithTimeout(host, 1000), fakeSnapshot());
});

test('a rejecting snapshot still rejects (error + retry path)', async () => {
  const host = { snapshot: async () => { throw new Error('host_down'); } };
  await assert.rejects(snapshotSettingsWithTimeout(host, 1000), /host_down/);
});

test('default snapshot budget is twenty seconds', () => {
  assert.equal(SETTINGS_SNAPSHOT_TIMEOUT_MS, 20_000);
});
