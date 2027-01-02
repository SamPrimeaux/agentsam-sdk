import assert from 'node:assert/strict';
import test from 'node:test';
import { connectorBindings } from './cloudflare-code-mode.js';

test('connector instances become the { name, binding } pairs the executor accepts', async () => {
  const calls = [];
  const connector = { name: () => 'demo_plugin', executeTool: async (method, args) => (calls.push([method, args]), 'done') };
  const [entry] = connectorBindings([connector], class {});
  assert.equal(entry.name, 'demo_plugin');
  assert.equal(await entry.binding.callTool('echo', { v: 'hi' }), 'done');
  assert.deepEqual(calls, [['echo', { v: 'hi' }]]);
});
