import assert from 'node:assert/strict';
import test from 'node:test';
import { mergeRegistryPlugins } from '../../src/commands/plugins.js';

test('account registry plugins appear in the CLI list and merge with local manifests by key', () => {
  const local = [{ plugin_key: 'browsermcp', display_name: 'Browser', description: 'local', installed: false, tools: ['a'] }];
  const registry = {
    plugins: [{ plugin_key: 'browsermcp', setup_status: 'ready', enabled: 1 }, { plugin_key: 'cloudflare-account-resources', display_name: 'Cloudflare account', description: 'CF', health_status: 'ok' }],
    composer_plugins: [{ plugin_key: 'cloudflare-account-resources' }, { plugin_key: 'google-gmail' }],
  };
  const merged = mergeRegistryPlugins(local, registry);
  assert.deepEqual(merged.map((r) => r.plugin_key).sort(), ['browsermcp', 'cloudflare-account-resources', 'google-gmail']);
  assert.equal(merged.find((r) => r.plugin_key === 'browsermcp').source, 'local+registry');
  assert.equal(merged.find((r) => r.plugin_key === 'browsermcp').installed, true);
  assert.deepEqual(mergeRegistryPlugins(local, null).map((r) => r.source), ['local']);
});
