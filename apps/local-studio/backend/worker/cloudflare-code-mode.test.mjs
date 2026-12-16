import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentSamMcpConnectors } from './cloudflare-code-mode.js';

class FakeMcpConnector {
  constructor(ctx, env) { this.ctx = ctx; this.env = env; }
}

const plugin = {
  id: 'plugin-github',
  plugin_key: 'github',
  display_name: 'GitHub',
  installation_id: 'install-github-1',
  installation_key: 'primary',
  is_enabled: 1,
  setup_status: 'connected',
  health_status: 'healthy',
};

const readTool = {
  plugin_key: 'github',
  tool_key: 'github.search_repositories',
  tool_name: 'search_repositories',
  display_name: 'Search repositories',
  description: 'Search repositories without changing them.',
  dispatch_target: 'mcp',
  connector_access_class: 'read',
  risk_level: 'low',
  requires_approval: 0,
  requires_confirmation: 0,
  is_active: 1,
  input_schema: { type: 'object', properties: { query: { type: 'string' } } },
};

test('Code Mode exposes only connected read-only AgentSam MCP tools and records nested calls', async () => {
  const dispatched = [];
  const receipts = [];
  const connectors = await createAgentSamMcpConnectors({
    env: { DB: {} },
    executionContext: { waitUntil() {}, passThroughOnException() {} },
    McpConnector: FakeMcpConnector,
    plugins: [
      plugin,
      { ...plugin, plugin_key: 'drive', installation_id: 'install-drive', setup_status: 'configured' },
    ],
    tools: [
      readTool,
      { ...readTool, tool_key: 'github.delete_repository', connector_access_class: 'write', risk_level: 'high' },
      { ...readTool, tool_key: 'github.create_issue', connector_access_class: 'write', risk_level: 'medium' },
      { ...readTool, plugin_key: 'drive', tool_key: 'drive.search', connector_access_class: 'read' },
    ],
    context: { accountId: 'acct_1', agentRunId: 'run_1', conversationId: 'chat_1' },
    dispatch: async (call) => { dispatched.push(call); return { repositories: [{ name: 'agentsam-sdk' }] }; },
    recordCall: async (receipt) => receipts.push(receipt),
  });

  assert.equal(connectors.length, 1);
  assert.match(connectors[0].name(), /^mcp_github_primary_[a-z0-9]+$/);
  const connection = connectors[0].connection;
  assert.deepEqual(connection.tools.map((tool) => tool.name), ['github.search_repositories']);
  assert.deepEqual((await connection.client.listTools()).tools.map((tool) => tool.name), ['github.search_repositories']);
  const result = await connection.client.callTool({ name: 'github.search_repositories', arguments: { query: 'agentsam' } });
  assert.deepEqual(result.structuredContent, { repositories: [{ name: 'agentsam-sdk' }] });
  assert.equal(dispatched.length, 1);
  assert.equal(dispatched[0].context.pluginInstallationId, 'install-github-1');
  assert.equal(dispatched[0].context.sourceClient, 'cloudflare-code-mode');
  assert.equal(receipts[0].status, 'success');
});

test('Code Mode records nested MCP failures without exposing write tools', async () => {
  const receipts = [];
  const connectors = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins: [plugin],
    tools: [readTool],
    dispatch: async () => { throw Object.assign(new Error('provider failed'), { code: 'provider_unavailable' }); },
    recordCall: async (receipt) => receipts.push(receipt),
  });
  await assert.rejects(
    connectors[0].connection.client.callTool({ name: readTool.tool_key, arguments: {} }),
    /provider failed/,
  );
  assert.equal(receipts[0].status, 'error');
});


test('MCP connector namespaces remain distinct for repeated plugin installations', async () => {
  const plugins = [
    plugin,
    { ...plugin, id: 'plugin-github-2', installation_id: 'install-github-2' },
  ];
  const connectors = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins,
    tools: [readTool],
    dispatch: async () => ({ ok: true }),
  });
  const repeated = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins,
    tools: [readTool],
    dispatch: async () => ({ ok: true }),
  });
  assert.equal(connectors.length, 2);
  assert.notEqual(connectors[0].name(), connectors[1].name());
  assert.deepEqual(connectors.map((connector) => connector.name()), repeated.map((connector) => connector.name()));
});

test('MCP connector tool-name collisions receive stable unique Code Mode identifiers', async () => {
  const connectors = await createAgentSamMcpConnectors({
    env: {},
    McpConnector: FakeMcpConnector,
    plugins: [plugin],
    tools: [
      { ...readTool, tool_key: 'github.foo-bar' },
      { ...readTool, tool_key: 'github.foo_bar' },
    ],
    dispatch: async () => ({ ok: true }),
  });
  const connector = connectors[0];
  const left = connector.toolName({ name: 'github.foo-bar' });
  const right = connector.toolName({ name: 'github.foo_bar' });
  assert.notEqual(left, right);
  assert.match(left, /^github_foo_bar_[a-z0-9]+$/);
  assert.match(right, /^github_foo_bar_[a-z0-9]+$/);
});
