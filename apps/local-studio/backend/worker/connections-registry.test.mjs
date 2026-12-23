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

test('GitHub settings expose whitelisted App permissions beside capability lanes, never raw scope', () => {
  const record = safePluginSettingsRecord({
    id: 'pinst_github', plugin_key: 'github', provider_key: 'github',
    plugin_kind: 'oauth', display_name: 'GitHub',
    capabilities: ['github.read', 'github.write'],
    resource_scope: {
      secret_ref: 'must-not-escape',
      github_app_installations: [{
        account_login: 'SamPrimeaux', account_type: 'User',
        repository_selection: 'all', repository_count: 95, status: 'active',
        permissions_status: 'observed', last_synced_at: 123,
        permissions: { contents: 'write', issues: 'write', metadata: 'read', bogus: 'everything' },
        repositories: [{ full_name: 'must-not-escape' }],
      }],
    },
  });
  assert.deepEqual(record.capabilities, ['github.read', 'github.write']);
  assert.deepEqual(record.github_app_installations, [{
    account_login: 'SamPrimeaux', account_type: 'User',
    repository_selection: 'all', repository_count: 95, status: 'active',
    permissions_status: 'observed', last_synced_at: 123,
    permissions: { contents: 'write', issues: 'write', metadata: 'read' },
  }]);
  assert.equal(JSON.stringify(record).includes('must-not-escape'), false);
  const other = safePluginSettingsRecord({ plugin_key: 'x', provider_key: 'other', resource_scope: { github_app_installations: [{}] } });
  assert.equal(other.github_app_installations, null);
});

import { machineRegistryItems } from './connections-registry.js';

test('machine registry rows carry paired-local status, defaults and credential counts', () => {
  const items = machineRegistryItems([{
    instanceId: 'tinst_a', name: 'Sam iMac', provider: 'agentsam', substrate: 'host',
    providerProduct: 'agentsamd', hostname: 'Sams-iMac', platform: 'macos', arch: 'arm64',
    hwModel: 'iMac18,3', identityKey: 'sams-imac|macos|arm64|imac18,3',
    possibleDuplicateInstanceIds: ['tinst_b'], lastSeenAt: 123,
    deviceStatus: { code: 'paired_local_only', label: 'Paired · local only' },
    connections: [{
      connectionId: 'conn_a', name: 'Sam iMac', runtimeName: null, substrate: 'host',
      transport: 'pairing', runtimeAdapter: 'agentsamd', endpointUrl: null, executionLane: 'local',
      isActive: false, isDefault: true, priority: 50, health: 'unreachable', healthCheckedAt: null,
      healthError: 'machine_endpoint_required', activeCredentials: 1, expiredCredentials: 0,
      connectionStatus: { code: 'paired_local_only', label: 'Paired · local only' },
    }],
  }]);
  assert.equal(items.length, 1);
  assert.equal(items[0].is_active, false, 'paired-local rows are included, not filtered to active only');
  assert.equal(items[0].is_default, true);
  assert.equal(items[0].active_credentials, 1);
  assert.equal(items[0].status.code, 'paired_local_only');
  assert.equal(items[0].device_status.code, 'paired_local_only');
  assert.deepEqual(items[0].possible_duplicate_instance_ids, ['tinst_b']);
});
