import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveRcHostAuthority } from './rc-host-authority.js';

const origin = 'https://example.test';
const resource = origin + '/mcp';
const config = {
  oauth_issuer: origin, oauth_resource: resource, protocol: 'streamable-http',
  scope_source: 'agentsam_tool_capabilities', tool_source: 'v_agentsam_tools_runtime',
  default_scope_policy: 'active_non_mutating_capabilities', execution: { requires_install: true },
};
const options = { origin, resource, pluginKey: 'rc' };
const fixture = (row = { id: 'registered', audience: resource, config_json: JSON.stringify(config), metadata_json: '{}' }) => ({
  prepare(sql) {
    assert.match(sql, /r\.is_active = 1/);
    assert.match(sql, /agentsam_plugins/);
    return { bind(...values) {
      assert.deepEqual(values, ['rc', resource]);
      return { first: async () => row };
    } };
  },
});
test('active resource and registered plugin contract must agree', async () => {
  assert.deepEqual(await resolveRcHostAuthority(fixture(), options), { id: 'registered', audience: resource, metadata: {} });
  assert.equal(await resolveRcHostAuthority(fixture(null), options), null);
  for (const patch of [{ oauth_issuer: 'https://other.test' }, { oauth_resource: 'https://other.test/mcp' },
    { scope_source: 'other' }, { tool_source: 'other' }, { execution: { requires_install: false } }]) {
    assert.equal(await resolveRcHostAuthority(fixture({ id: 'registered', audience: resource,
      metadata_json: '{}', config_json: JSON.stringify({ ...config, ...patch }) }), options), null);
  }
  assert.equal(await resolveRcHostAuthority(fixture({ id: 'registered', audience: resource,
    metadata_json: '{bad', config_json: JSON.stringify(config) }), options), null);
});
