import test from 'node:test';
import assert from 'node:assert/strict';
import { safePluginSettingsRecord, isComposerPluginVisible } from './connections-registry.js';

test('Cloudflare settings expose the account permission pack without exposing OAuth credentials', () => {
  const record = safePluginSettingsRecord({
    id: 'plg_cloudflare',
    plugin_key: 'cloudflare-developer-platform',
    provider_key: 'cloudflare',
    plugin_kind: 'oauth',
    display_name: 'Cloudflare Developer Platform',
    config: { oauth_permissions: { packs: [{
      id: 'cloudflare-developer-platform',
      label: 'Cloudflare Developer Platform',
      description: 'Workers, Pages, D1, R2 and developer tooling',
      capabilities: ['cloudflare.workers.read', 'cloudflare.d1.write'],
    }] } },
    install_config: {
      required_scopes: ['workers.read', 'd1.write'],
      granted_scope_count: 69,
      missing_scopes: ['d1.write'],
      refresh_token_available: true,
      access_token: 'must-not-escape',
      refresh_token: 'must-not-escape',
    },
  });
  assert.deepEqual(record.permission_pack, {
    id: 'cloudflare-developer-platform',
    label: 'Cloudflare Developer Platform',
    description: 'Workers, Pages, D1, R2 and developer tooling',
    granted_scopes: [],
    granted_scope_count: 69,
    required_scope_count: 2,
    missing_scopes: ['d1.write'],
    refresh_token_available: true,
    capabilities: ['cloudflare.workers.read', 'cloudflare.d1.write'],
  });
  assert.deepEqual(record.capabilities, ['cloudflare.workers.read', 'cloudflare.d1.write'],
    'empty plugin capabilities fall back to the owning permission pack');
  assert.equal(JSON.stringify(record).includes('must-not-escape'), false);
});

test('non-Cloudflare plugin settings do not expose a Cloudflare permission pack', () => {
  const record = safePluginSettingsRecord({
    id: 'plg_google', plugin_key: 'google-drive', provider_key: 'google_drive',
    plugin_kind: 'oauth', display_name: 'Google Drive',
    config: { oauth_permissions: { packs: [{ id: 'google-drive' }] } },
    install_config: { required_scopes: ['drive.readonly'] },
  });
  assert.equal(record.permission_pack, null);
});

test('plugin destinations use trusted UI types and ignore unrecognized targets', () => {
  for (const [destination,expected] of [['runtime','runtime'],['brand','brand'],['campaign','campaign'],
    [undefined,'details'],['https://invalid.example','details'],['unknown','details']]) {
    const record = safePluginSettingsRecord({ plugin_key: 'example', config: { ui: { destination } } });
    assert.equal(record.ui_destination,expected);
  }
});

test('connected installs are offered in composer even when composer_visible is off', () => {
  assert.equal(isComposerPluginVisible({installation_key:'a',composer_visible:0,is_enabled:0,setup_status:'connected'}), true);
  assert.equal(isComposerPluginVisible({installation_key:'b',composer_visible:0,is_enabled:1,setup_status:'unconfigured'}), true);
  assert.equal(isComposerPluginVisible({installation_key:'c',composer_visible:0,is_enabled:0,setup_status:'unconfigured'}), false);
  assert.equal(isComposerPluginVisible({installation_key:'side-stage-v1',composer_visible:1,is_enabled:1,setup_status:'connected'}), false);
});
