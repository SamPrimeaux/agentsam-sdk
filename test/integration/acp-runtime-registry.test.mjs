import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createTerminalRuntimeRegistry,
  normalizeTerminalRuntime,
  terminalRuntimesFromAuthorityStatus,
} from '../../src/acp/runtime-registry.js';

test('legacy VM substrate does not imply Google Cloud provider', () => {
  const runtime = normalizeTerminalRuntime(
    {
      id: 'inst_local_vm',
      name: 'Local Lima VM',
      kind: 'vm',
      provider: 'local',
      provider_product: 'lima',
      lifecycle: 'persistent',
      status: 'ready',
      platform: 'linux',
      arch: 'aarch64',
      capabilities_json: JSON.stringify({ exec: true, filesystem: true, process: true }),
    },
    {
      id: 'conn_local_vm',
      instance_id: 'inst_local_vm',
      active: true,
      runtime_adapter: 'agentsamd',
      transport: 'direct_https',
      health: 'healthy',
    },
  );

  assert.equal(runtime.provider, 'local');
  assert.equal(runtime.substrate, 'vm');
  assert.equal(runtime.provider_product, 'lima');
  assert.equal(runtime.runtime_adapter, 'agentsamd');
  assert.equal(runtime.status, 'online');
  assert.equal(runtime.selectable, true);

  const legacyGcp = normalizeTerminalRuntime(
    {
      id: 'inst_gcp_alias',
      name: 'GCP VM',
      kind: 'vm',
      provider: 'gcp',
      provider_product: 'compute-engine',
      lifecycle: 'persistent',
      status: 'ready',
      capabilities: { exec: true },
    },
    {
      id: 'conn_gcp_alias',
      instance_id: 'inst_gcp_alias',
      active: true,
      runtime_adapter: 'agentsamd',
      transport: 'direct_https',
      health: 'healthy',
    },
  );
  assert.equal(legacyGcp.provider, 'google_cloud');
  assert.equal(legacyGcp.provider_product, 'compute_engine');
});

test('Cloudflare Sandbox and Docker adapters require explicit provider/product identity', () => {
  const sandbox = normalizeTerminalRuntime(
    {
      id: 'inst_cf_sandbox',
      name: 'CF Sandbox',
      kind: 'sandbox',
      provider: 'cloudflare',
      provider_product: 'sandbox',
      lifecycle: 'ephemeral',
      status: 'sleeping',
      capabilities: { exec: true },
    },
    {
      id: 'conn_cf_sandbox',
      instance_id: 'inst_cf_sandbox',
      active: true,
      transport: 'service_binding',
      health: 'healthy',
    },
  );
  assert.equal(sandbox.runtime_adapter, 'cloudflare_sandbox');
  assert.equal(sandbox.substrate, 'sandbox');

  const docker = normalizeTerminalRuntime(
    {
      id: 'inst_docker',
      name: 'Local Docker',
      kind: 'container',
      provider: 'local',
      provider_product: 'docker',
      lifecycle: 'persistent',
      status: 'ready',
      capabilities: { exec: true, docker: true },
    },
    {
      id: 'conn_docker',
      instance_id: 'inst_docker',
      active: true,
      transport: 'local_socket',
      health: 'healthy',
    },
  );
  assert.equal(docker.runtime_adapter, 'docker_engine');
  assert.equal(docker.provider, 'local');
});

test('unknown provider identity is not guessed from VM or sandbox kind', () => {
  assert.equal(normalizeTerminalRuntime(
    { id: 'inst_unknown', kind: 'vm', lifecycle: 'persistent', status: 'ready' },
    { id: 'conn_unknown', instance_id: 'inst_unknown', active: true, transport: 'direct_https' },
  ), null);
});

test('terminal runtime registry reads account-scoped instances and connections', async () => {
  const calls = [];
  const listRuntimes = createTerminalRuntimeRegistry({
    env: { AGENTSAM_TEST: 'yes' },
    getJsonImpl: async (path, options) => {
      calls.push({ path, options });
      if (path === '/api/terminal/instances') {
        return {
          instances: [{
            id: 'inst_gcp',
            name: 'Build VM',
            kind: 'vm',
            provider: 'google_cloud',
            provider_product: 'compute_engine',
            lifecycle: 'persistent',
            status: 'online',
            capabilities: { exec: true, filesystem: true },
          }],
        };
      }
      return {
        connections: [
          {
            id: 'conn_gcp',
            instance_id: 'inst_gcp',
            active: true,
            runtime_adapter: 'agentsamd',
            transport: 'cloudflare_tunnel',
            health: 'healthy',
            endpoint_url: 'https://runtime-endpoint.example.invalid',
          },
          {
            id: 'conn_inactive',
            instance_id: 'inst_gcp',
            active: false,
            runtime_adapter: 'agentsamd',
            transport: 'cloudflare_tunnel',
            health: 'healthy',
          },
        ],
      };
    },
  });

  const runtimes = await listRuntimes({ account_id: 'acct_1' });
  assert.deepEqual(calls.map((call) => call.path).sort(), [
    '/api/terminal/connections',
    '/api/terminal/instances',
  ]);
  assert.equal(calls.every((call) => call.options.env.AGENTSAM_TEST === 'yes'), true);
  assert.equal(runtimes.length, 1);
  assert.equal(runtimes[0].id, 'conn_gcp');
  assert.equal(runtimes[0].provider, 'google_cloud');
  assert.equal(runtimes[0].substrate, 'vm');
  assert.equal(runtimes[0].selectable, true);
  assert.equal('endpoint_url' in runtimes[0], false);
});

test('authority projection only emits active connection grants', () => {
  const runtimes = terminalRuntimesFromAuthorityStatus({
    instances: [{
      id: 'inst_1',
      name: 'Native host',
      kind: 'local_device',
      provider: 'local',
      lifecycle: 'persistent',
      status: 'ready',
      capabilities: { exec: true },
    }],
    connections: [
      { id: 'conn_active', instance_id: 'inst_1', active: true, runtime_adapter: 'agentsamd', transport: 'loopback_http' },
      { id: 'conn_inactive', instance_id: 'inst_1', active: false, runtime_adapter: 'agentsamd', transport: 'loopback_http' },
    ],
  });
  assert.deepEqual(runtimes.map((runtime) => runtime.id), ['conn_active']);
});

test('explicit adapter wins and unknown adapter/transport is not replaced by agentsamd', () => {
  const instance = {
    id: 'inst', kind: 'container', provider: 'cloudflare',
    provider_product: 'sandbox', lifecycle: 'ephemeral', status: 'ready',
    capabilities: { exec: true },
  };
  const connection = { id: 'conn', active: true, transport: 'direct_https', health: 'healthy' };
  assert.equal(normalizeTerminalRuntime(instance, { ...connection, runtime_adapter: 'agentsamd' }).runtime_adapter, 'agentsamd');
  assert.equal(normalizeTerminalRuntime({ ...instance, provider_product: 'unknown' }, connection), null);
  assert.equal(normalizeTerminalRuntime(instance, { ...connection, transport: 'pairing' }), null);
  const oldPaired = normalizeTerminalRuntime({
    ...instance, kind: 'local_device', provider: 'agentsam', provider_product: 'agentsamd', lifecycle: 'persistent',
  }, { ...connection, runtime_adapter: 'agentsamd' });
  assert.equal(oldPaired.provider, 'custom');
  assert.equal(oldPaired.runtime_adapter, 'agentsamd');
});

test('machine inventory distinguishes installed commands from adapter capabilities', () => {
  const candidate = normalizeTerminalRuntime({
    id: 'inst_fixture', provider: 'local', substrate: 'host', status: 'ready',
    capabilities: {exec: true, tools: ['git', 'docker', 'bad name'], 'tool.docker': false},
  }, {id: 'conn_fixture', is_active: 1, transport: 'direct_https', runtime_adapter: 'agentsamd'});
  assert.equal(candidate.execution_lane, 'local');
  assert.equal(candidate.capabilities['tool.git'], true);
  assert.equal(candidate.capabilities.git, undefined);
  assert.equal(candidate.capabilities['tool.docker'], false);
  assert.equal(candidate.capabilities['tool.bad name'], undefined);
});
