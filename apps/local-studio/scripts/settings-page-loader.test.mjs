import assert from 'node:assert/strict';
import test from 'node:test';
import {
  loadSettingsPageModule,
  SETTINGS_PAGE_LOAD_TIMEOUT_MS,
} from '../frontend/src/lib/settings-page-loader.js';

test('settings page loader resolves the page module when its chunk is ready', async () => {
  const module = { LocalStudioSettingsPage: function SettingsPage() {} };
  assert.equal(await loadSettingsPageModule(() => Promise.resolve(module), 100), module);
  assert.equal(SETTINGS_PAGE_LOAD_TIMEOUT_MS, 15_000);
});

test('a stalled settings page chunk becomes a retryable timeout instead of loading forever', async () => {
  await assert.rejects(
    loadSettingsPageModule(() => new Promise(() => {}), 5),
    /settings_page_load_timeout/,
  );
});

test('settings page loader preserves the actual chunk import error', async () => {
  await assert.rejects(
    loadSettingsPageModule(() => Promise.reject(new Error('settings_chunk_failed')), 100),
    /settings_chunk_failed/,
  );
});
