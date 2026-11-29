import test from 'node:test';
import assert from 'node:assert/strict';
import { validatePluginCatalogEndpoint } from './plugin-discovery-policy.js';
import { projectPlatformPluginDefinitions } from './plugin-discovery.js';

const source = 'https://plugins.inneranimalmedia.com/catalog/plugins';

test('accepts the pinned Remote Desktop Commander endpoint and root resource', () => {
  const entry = validatePluginCatalogEndpoint({
    pluginKey: 'agentsam-remote-desktop-commander',
    source,
    endpointUrl: 'https://mcp.desktopcommander.app/mcp',
    oauthResource: 'https://mcp.desktopcommander.app',
    remoteMcp: true,
    identityMode: 'oauth_state_bound',
  });
  assert.equal(entry.endpointUrl, 'https://mcp.desktopcommander.app/mcp');
  assert.equal(entry.oauthResource, 'https://mcp.desktopcommander.app');
  assert.equal(entry.identityMode, 'oauth_state_bound');
});

test('rejects a different external MCP origin', () => {
  assert.throws(() => validatePluginCatalogEndpoint({
    pluginKey: 'agentsam-remote-desktop-commander',
    source,
    endpointUrl: 'https://example.invalid/mcp',
    oauthResource: 'https://example.invalid',
    remoteMcp: true,
    identityMode: 'oauth_state_bound',
  }), /plugin_catalog_external_endpoint_untrusted/);
});

test('rejects state-bound identity mode for an uncurated plugin', () => {
  assert.throws(() => validatePluginCatalogEndpoint({
    pluginKey: 'agentsam-other-plugin',
    source,
    endpointUrl: 'https://mcp.desktopcommander.app/mcp',
    oauthResource: 'https://mcp.desktopcommander.app',
    remoteMcp: true,
    identityMode: 'oauth_state_bound',
  }), /plugin_catalog_external_endpoint_untrusted/);
});

test('keeps first-party plugins on their catalog origin and Studio handoff mode', () => {
  const entry = validatePluginCatalogEndpoint({
    pluginKey: 'agentsam-sales',
    source,
    endpointUrl: 'https://plugins.inneranimalmedia.com/mcp/sales',
    oauthResource: 'https://plugins.inneranimalmedia.com/mcp',
    remoteMcp: false,
    identityMode: 'studio_handoff',
  });
  assert.equal(entry.remoteMcp, false);
  assert.equal(entry.identityMode, 'studio_handoff');
  assert.equal(entry.oauthResource, 'https://plugins.inneranimalmedia.com/mcp');
});


test('platform OAuth definitions expose their registered plugin IDs before account installation', () => {
  const [plugin] = projectPlatformPluginDefinitions([{
    id: 'plg_google_drive',
    plugin_key: 'google-drive',
    display_name: 'Google Drive',
    description: 'Account-owned Drive connection',
    plugin_kind: 'oauth',
    category: 'productivity',
    provider_key: 'google_drive',
    version: '1.0.0',
    capabilities_json: '[]',
    metadata_json: '{}',
    icon_url: 'https://assets.example.test/google-drive.svg',
    icon_dark_url: 'https://assets.example.test/google-drive-dark.svg',
    icon_alt: 'Google Drive icon',
    icon_fit: 'contain',
    installations: 0,
    enabled: 0,
    setup_status: null,
  }]);
  assert.equal(plugin.id, 'plg_google_drive');
  assert.equal(plugin.provider, 'google_drive');
  assert.equal(plugin.installed, false);
  assert.equal(plugin.setupStatus, 'not_installed');
  assert.equal(plugin.iconUrl, 'https://assets.example.test/google-drive.svg');
  assert.equal(plugin.iconDarkUrl, 'https://assets.example.test/google-drive-dark.svg');
  assert.equal(plugin.iconAlt, 'Google Drive icon');
  assert.equal(plugin.iconFit, 'contain');
});
