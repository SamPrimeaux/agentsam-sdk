import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AGENTSAM_MCP_PLUGIN_MANIFEST,
  CLOUDFLARE_API_RUNTIME_PLUGIN_MANIFEST,
  CLOUDFLARE_PLUGIN_MANIFEST,
  INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST,
} from '../../src/plugins/index.js';

test('Cloudflare OAuth installations have distinct client and callback contracts', () => {
  assert.equal(AGENTSAM_MCP_PLUGIN_MANIFEST.plugin_key, 'cloudflare');
  assert.equal(AGENTSAM_MCP_PLUGIN_MANIFEST.auth_type, 'oauth');
  assert.equal(AGENTSAM_MCP_PLUGIN_MANIFEST.oauth_connect_url, '/api/connections/cloudflare/start');
  assert.equal(
    AGENTSAM_MCP_PLUGIN_MANIFEST.config.callback_url,
    'https://agentsam.inneranimalmedia.com/api/connections/cloudflare/callback',
  );
  assert.equal(AGENTSAM_MCP_PLUGIN_MANIFEST.config.token_auth_method, 'none_pkce');

  assert.equal(INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST.plugin_key, 'inneranimalmedia-cf-oauth');
  assert.equal(INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST.auth_type, 'oauth_via_iam');
  assert.equal(
    INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST.oauth_connect_url,
    'https://inneranimalmedia.com/api/oauth/cloudflare/start',
  );
  assert.equal(
    INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST.config.callback_url,
    'https://inneranimalmedia.com/api/oauth/cloudflare/callback',
  );
});

test('cloudflare-api-runtime is the sole docs/search/execute owner; parent is grant authority only', () => {
  assert.deepEqual(CLOUDFLARE_PLUGIN_MANIFEST.tools, []);
  assert.deepEqual(CLOUDFLARE_PLUGIN_MANIFEST.capabilities, []);
  assert.equal(CLOUDFLARE_PLUGIN_MANIFEST.metadata.execution_owner, 'cloudflare-api-runtime');
  assert.equal(CLOUDFLARE_PLUGIN_MANIFEST.metadata.permission_owner, 'cloudflare-domain-plugins');
  assert.deepEqual(
    CLOUDFLARE_API_RUNTIME_PLUGIN_MANIFEST.tools.map((tool) => tool.tool_key),
    ['cloudflare-api-runtime.docs', 'cloudflare-api-runtime.search', 'cloudflare-api-runtime.execute'],
  );
  assert.deepEqual(
    CLOUDFLARE_API_RUNTIME_PLUGIN_MANIFEST.capabilities.map((row) => row.capability_key),
    ['cloudflare.api.docs', 'cloudflare.api.search', 'cloudflare.api.execute'],
  );
  assert.equal(CLOUDFLARE_API_RUNTIME_PLUGIN_MANIFEST.oauth_connect_url, null);
  assert.deepEqual(INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST.tools, []);
  assert.deepEqual(INNERANIMALMEDIA_CLOUDFLARE_OAUTH_PLUGIN_MANIFEST.capabilities, []);
});
