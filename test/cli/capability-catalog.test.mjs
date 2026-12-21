import test from 'node:test';
import assert from 'node:assert/strict';
import { projectCapabilityCatalog, renderCapabilityCatalog } from '../../src/lib/capability-catalog.js';
const manifest = { capabilities: { stable: { id: 'stable', status: 'stable' }, experimental: { id: 'experimental', status: 'experimental' } } };
test('default lists stable and experimental declarations, credential scopes, hosted definitions and tools', () => {
  const result = projectCapabilityCatalog(manifest, { authenticated: true, account_id: 'acct', tokenPermissions: ['memory.read'], capability_catalog: { state: 'verified', capabilities: [{ capability_key: 'memory.write' }] }, tool_catalog: { state: 'observed', tools: [{ tool_key: 'memory_search', is_active: 1 }, { tool_key: 'old_tool', is_active: 0 }] } });
  const output = renderCapabilityCatalog(result);
  for (const value of ['stable','experimental','memory.read','memory.write','memory_search','old_tool','disabled','do not imply']) assert.ok(output.includes(value));
});
test('unavailable hosted catalog never appears as an authenticated empty inventory', () => {
  const result = projectCapabilityCatalog(manifest, { authenticated: false, tool_catalog: { state: 'observed', tools: [{ tool_key: 'private' }] } });
  const output = renderCapabilityCatalog(result);
  assert.match(output, /Hosted tools · unavailable/);
  assert.doesNotMatch(output, /private/);
});
