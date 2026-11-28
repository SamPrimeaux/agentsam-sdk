import test from 'node:test';
import assert from 'node:assert/strict';
import { platformPluginConnectable } from './plugin-discovery.js';
import { CLOUDFLARE_PLUGIN_KEY } from './plugin-registry.js';

const row = (overrides) => ({ plugin_kind: 'oauth', auth_type: 'oauth', ...overrides });

test('connectable is decided server-side, not by a UI provider list', () => {
  assert.equal(platformPluginConnectable(row({ plugin_key: CLOUDFLARE_PLUGIN_KEY, provider_key: 'cloudflare' })), true);
  for (const provider of ['github', 'google_drive', 'google_calendar', 'google_gmail']) {
    assert.equal(platformPluginConnectable(row({ plugin_key: provider, provider_key: provider })), true, provider);
  }
});

test('capability packs, other apps\' clients and non-oauth plugins are not connectable here', () => {
  // Capability packs ride the parent Cloudflare connection.
  assert.equal(platformPluginConnectable(row({ plugin_key: 'cloudflare-zone-management', provider_key: 'cloudflare' })), false);
  // A client owned by another app is not this app's to start.
  assert.equal(platformPluginConnectable(row({ plugin_key: 'inneranimalmedia-cf-oauth', provider_key: 'cloudflare', auth_type: 'oauth_via_iam' })), false);
  assert.equal(platformPluginConnectable({ plugin_kind: 'native', auth_type: 'none', provider_key: 'github' }), false);
  assert.equal(platformPluginConnectable({ plugin_kind: 'mcp', auth_type: 'oauth', provider_key: 'github' }), false);
  assert.equal(platformPluginConnectable(null), false);
});
