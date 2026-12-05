import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePluginManifest } from '../../src/plugins/contracts.js';
import { installPlugin } from '../../src/plugins/registry.js';

test('plugin manifest normalizes capability keys and explicit operations', () => {
  const manifest = normalizePluginManifest({
    plugin_key: 'runtime-provider',
    plugin_kind: 'api',
    transport: 'http_rest',
    capabilities: ['runtime.execute', { capability_key: 'runtime.environment.create', domain: 'runtime', description: 'Create runtime environments' }],
    tools: [{
      tool_key: 'runtime-provider.execute',
      handler_key: 'provider.exec',
      capability_keys: ['runtime.execute', 'filesystem.read'],
      operations: ['runtime.exec', 'filesystem.read'],
    }],
  });

  assert.deepEqual(manifest.capabilities.map((item) => item.capability_key), [
    'runtime.execute',
    'runtime.environment.create',
    'filesystem.read',
  ]);
  assert.equal(manifest.capabilities.find((item) => item.capability_key === 'runtime.execute').is_mutating, true);
  assert.equal(manifest.capabilities.find((item) => item.capability_key === 'filesystem.read').is_mutating, false);
  assert.deepEqual(manifest.tools[0].capability_keys, ['runtime.execute', 'filesystem.read']);
  assert.deepEqual(manifest.tools[0].operations, ['runtime.exec', 'filesystem.read']);

  const legacyTool = normalizePluginManifest({
    plugin_key: 'demo',
    tools: [{ tool_key: 'demo.read', handler_key: 'demo.read_handler', capability_key: 'demo.read' }],
  }).tools[0];
  assert.deepEqual(legacyTool.operations, ['demo.read', 'demo.read_handler']);
});

test('plugin installation links each tool to its plugin and persists all capability operations', async () => {
  const mutations = [];
  const db = {
    prepare(sql) {
      const statement = {
        args: [],
        bind(...args) { this.args = args; return this; },
        async first() {
          if (sql.includes('SELECT id FROM agentsam_plugins')) return { id: 'plg_runtime_provider' };
          return null;
        },
        async run() { mutations.push({ sql, args: this.args }); return { success: true }; },
      };
      return statement;
    },
  };

  await installPlugin(db, {
    accountId: 'acct_runtime_test',
    manifest: {
      plugin_key: 'runtime-provider',
      provider_key: 'runtime-provider',
      plugin_kind: 'api',
      category: 'runtime',
      display_name: 'Runtime Provider',
      transport: 'http_rest',
      auth_type: 'none',
      capabilities: ['runtime.execute'],
      tools: [{
        tool_key: 'runtime-provider.execute',
        handler_key: 'provider.exec',
        capability_keys: ['runtime.execute', 'filesystem.read'],
        operations: ['runtime.exec', 'filesystem.read'],
      }],
    },
  });

  const toolInsert = mutations.find((entry) => entry.sql.includes('INSERT INTO agentsam_tools'));
  assert.ok(toolInsert);
  assert.match(toolInsert.sql, /plugin_id/);
  assert.equal(toolInsert.args.at(-1), 'plg_runtime_provider');

  const capabilityWrites = mutations.filter((entry) => entry.sql.includes('INSERT INTO agentsam_tool_capabilities'));
  assert.equal(capabilityWrites.length, 2);
  assert.deepEqual(capabilityWrites.map((entry) => entry.args.slice(1, 2)[0]), ['runtime.execute', 'filesystem.read']);
  for (const entry of capabilityWrites) {
    assert.equal(entry.args[0], toolInsert.args[0]);
    assert.deepEqual(JSON.parse(entry.args[4]), ['runtime.exec', 'filesystem.read']);
    assert.match(entry.sql, /ON CONFLICT\(tool_id, capability_key\) DO UPDATE/);
  }
});
