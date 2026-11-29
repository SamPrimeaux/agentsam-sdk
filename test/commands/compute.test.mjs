import assert from 'node:assert/strict';
import test from 'node:test';
import { collectComputeInventory, runCompute } from '../../src/commands/compute.js';

const localRuntime = {
  id: 'local:sam-imac',
  runtime_id: 'local:sam-imac',
  schema: 'agentsam.runtime.v1',
  provider: 'local',
  substrate: 'host',
  provider_product: 'native_host',
  lifecycle: 'persistent',
  runtime_adapter: 'agentsamd',
  transport: 'loopback_http',
  status: 'online',
  capabilities: { exec: true, filesystem: true, process: true, pty: true },
  selectable: true,
  source: 'local_host',
  name: 'My Computer · sam-imac',
};

const dockerRuntime = {
  id: 'docker:default',
  runtime_id: 'docker:default',
  schema: 'agentsam.runtime.v1',
  provider: 'local',
  substrate: 'container',
  provider_product: 'docker',
  lifecycle: 'persistent',
  runtime_adapter: 'docker_engine',
  transport: 'local_socket',
  status: 'ready',
  capabilities: { exec: true, filesystem: true, process: true, docker: true, pty: true },
  selectable: true,
  source: 'docker_engine',
  name: 'Docker Engine · default',
};

const inventoryOptions = {
  collectLocalRuntime: async () => ({
    runtime: localRuntime,
    facts: {
      host: { hostname: 'sam-imac' },
      agentsamd: { installed: true },
      tools: { docker: { path: '/usr/local/bin/docker' } },
    },
  }),
  collectDockerRuntime: async () => ({
    installed: true,
    connected: true,
    context: 'default',
    runtime: dockerRuntime,
  }),
  collectTerminal: async () => ({
    connected: true,
    instances: [{
      id: 'gcp-instance',
      name: 'GCP Build VM',
      kind: 'vm',
      provider: 'google_cloud',
      provider_product: 'compute_engine',
      lifecycle: 'persistent',
      status: 'online',
      capabilities: { exec: true, filesystem: true, process: true },
    }],
    connections: [{
      id: 'gcp-connection',
      instance_id: 'gcp-instance',
      active: true,
      runtime_adapter: 'agentsamd',
      transport: 'cloudflare_tunnel',
      health: 'healthy',
    }],
  }),
};

async function runJson(argv, options = inventoryOptions) {
  const output = [];
  const code = await runCompute([...argv, '--json'], { ...options, write: (value) => output.push(value) });
  return { code, payload: JSON.parse(output.join('')) };
}

test('compute inventory combines native host, optional Docker and registered provider runtimes', async () => {
  const inventory = await collectComputeInventory(inventoryOptions);
  assert.equal(inventory.items.length, 3);
  assert.equal(inventory.items[0].provider, 'local');
  assert.equal(inventory.items[0].substrate, 'host');
  assert.equal(inventory.items[1].provider_product, 'docker');
  assert.equal(inventory.items[2].provider, 'google_cloud');
  assert.equal(inventory.sources.local_host.selectable, true);
  assert.equal(inventory.sources.docker.connected, true);
});

test('native host does not inherit Docker capability from CLI presence alone', async () => {
  let observedCapabilities;
  const inventory = await collectComputeInventory({
    runRuntimeImpl: async (_argv, options) => {
      options.write(JSON.stringify({
        facts: {
          host: { hostname: 'sam-imac', platform: 'darwin', arch: 'arm64' },
          agentsamd: { installed: true },
          tools: { docker: true },
          available_capabilities: { exec: true, filesystem: true, docker: true },
        },
        probe: { ok: true, body: {} },
      }));
      return 0;
    },
    collectDockerRuntime: async (local) => {
      observedCapabilities = local.runtime.capabilities;
      return { installed: true, connected: false, runtime: null };
    },
    collectTerminal: async () => ({ connected: false, instances: [], connections: [] }),
  });
  assert.equal(observedCapabilities.docker, undefined);
  assert.equal(inventory.items[0].capabilities.docker, undefined);
  assert.equal(inventory.items[0].selectable, true);

  const output = [];
  const code = await runCompute(['select', '--capability', 'docker', '--json'], {
    collectLocalRuntime: async () => ({
      runtime: inventory.items[0],
      facts: { host: { hostname: 'sam-imac' }, agentsamd: { installed: true }, tools: { docker: true } },
    }),
    collectDockerRuntime: async () => ({ installed: true, connected: false, runtime: null }),
    collectTerminal: async () => ({ connected: false, instances: [], connections: [] }),
    write: (value) => output.push(value),
  });
  assert.equal(code, 2);
  assert.equal(JSON.parse(output.join('')).error, 'runtime_unavailable');
});

test('native host remains usable when Docker is absent', async () => {
  const inventory = await collectComputeInventory({
    collectLocalRuntime: async () => ({
      runtime: localRuntime,
      facts: { host: { hostname: 'sam-imac' }, agentsamd: { installed: true }, tools: {} },
    }),
    collectDockerRuntime: async () => ({
      installed: false,
      connected: false,
      runtime: null,
    }),
    collectTerminal: async () => ({ connected: false, instances: [], connections: [] }),
  });
  assert.deepEqual(inventory.items.map((runtime) => runtime.id), ['local:sam-imac']);
  assert.equal(inventory.items[0].selectable, true);
  assert.equal(inventory.sources.docker.installed, false);
});

test('compute list supports provider and substrate filters', async () => {
  const result = await runJson(['list', '--provider', 'local', '--substrate', 'host']);
  assert.equal(result.code, 0);
  assert.deepEqual(result.payload.items.map((runtime) => runtime.id), ['local:sam-imac']);
});

test('default compute selection prefers native host; explicit Docker capability selects Docker', async () => {
  const defaultSelection = await runJson(['select']);
  assert.equal(defaultSelection.code, 0);
  assert.equal(defaultSelection.payload.selection.runtime_id, 'local:sam-imac');

  const dockerSelection = await runJson(['select', '--capability', 'docker']);
  assert.equal(dockerSelection.code, 0);
  assert.equal(dockerSelection.payload.selection.runtime_id, 'docker:default');
});

test('provider-specific requirements select a registered GCP runtime without changing compute semantics', async () => {
  const result = await runJson(['select', '--provider', 'google_cloud']);
  assert.equal(result.code, 0);
  assert.equal(result.payload.selection.runtime.provider, 'google_cloud');
  assert.equal(result.payload.selection.runtime.substrate, 'vm');
});

test('compute inspect returns the selected resource without provider credentials', async () => {
  const result = await runJson(['inspect', 'docker:default']);
  assert.equal(result.code, 0);
  assert.equal(result.payload.runtime.runtime_adapter, 'docker_engine');
  assert.equal(result.payload.runtime.provider, 'local');
});

test('compute providers is a protocol list and does not trigger inventory discovery', async () => {
  const result = await runJson(['providers'], {
    collectInventory: async () => { throw new Error('inventory_should_not_run'); },
  });
  assert.equal(result.code, 0);
  assert.ok(result.payload.providers.includes('local'));
  assert.ok(result.payload.providers.includes('google_cloud'));
  assert.ok(result.payload.providers.includes('cloudflare'));
});
