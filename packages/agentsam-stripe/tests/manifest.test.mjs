import test from 'node:test';
import assert from 'node:assert/strict';
import { STRIPE_PLUGIN_MANIFEST } from '../src/manifest.js';
import { stripePluginHealth } from '../src/health.js';
test('single authorization, account scoped, existing grant store', () => {
  assert.equal(STRIPE_PLUGIN_MANIFEST.oauth.single_authorization, true);
  assert.equal(STRIPE_PLUGIN_MANIFEST.oauth.scope, 'account');
  assert.equal(STRIPE_PLUGIN_MANIFEST.oauth.grant_store, 'agentsam_plugin_oauth_grants');
});
test('health unknown without grant/probe, connected only with both', () => {
  assert.equal(stripePluginHealth({}).status, 'unknown');
  assert.equal(stripePluginHealth({ grant: { scopes: [] } }).status, 'unknown');
  assert.equal(stripePluginHealth({ grant: { scopes: [] }, probe: { ok: true, checked_at: '2026-12-29T00:00:00Z' } }).status, 'connected');
});
