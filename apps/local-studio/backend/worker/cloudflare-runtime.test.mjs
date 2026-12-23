import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateDurableObjectMetrics,
  handleCloudflareRuntimeRoute,
  loadCloudflareRuntime,
  normalizeContainerApplication,
} from './cloudflare-runtime.js';

const credential = {
  status: 'ready',
  accountId: 'a'.repeat(32),
  accountLabel: 'Sam Cloudflare',
  bearerToken: 'oauth-token-never-to-client',
  grantedScopes: ['containers.read', 'workers-scripts.read', 'account-analytics.read', 'workers-observability.read'],
};
const authorized = () => ({ status: 'authorized', missing_scopes: [] });
const baseOptions = {
  resolveCredential: async () => credential,
  loadPermissionCatalog: async () => null,
  assessAuthorization: authorized,
  now: Date.parse('2026-12-22T21:30:00Z'),
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function mockFetch(overrides = {}) {
  return async (url, init = {}) => {
    const path = new URL(url).pathname;
    for (const [needle, handler] of Object.entries(overrides)) {
      if (path.includes(needle)) return handler(url, init);
    }
    if (path.endsWith('/graphql')) {
      return jsonResponse({
        data: { viewer: { accounts: [{
          invocations: [
            { dimensions: { namespaceId: 'ns1', scriptName: 'agentsam-go-worker', name: 'runtime:git:abc', type: 'http', status: 'success' },
              sum: { requests: 59, errors: 0, wallTime: 333_000_000, responseBodySize: 1375 } },
            { dimensions: { namespaceId: 'ns1', scriptName: 'agentsam-go-worker', name: 'runtime:git:abc', type: 'alarm', status: 'success' },
              sum: { requests: 42, errors: 0, wallTime: 4_700_000_000, responseBodySize: 0 } },
            { dimensions: { namespaceId: 'ns1', scriptName: 'agentsam-go-worker', name: 'runtime:git:abc', type: 'alarm', status: 'clientDisconnected' },
              sum: { requests: 6, errors: 6, wallTime: 1_700_000, responseBodySize: 0 } },
          ],
          periodic: [
            { dimensions: { namespaceId: 'ns1', name: 'runtime:git:abc' },
              sum: { duration: 543.2, activeTime: 4_650_000_000, cpuTime: 157_000, rowsRead: 93, rowsWritten: 26, storageDeletes: 0, subrequests: 0, exceededCpuErrors: 0, exceededMemoryErrors: 0, fatalInternalErrors: 0 },
              max: { memoryUsageBytes: 1_581_056, activeWebsocketConnections: 0 },
              quantiles: { memoryUsageBytesP50: 1_572_864, memoryUsageBytesP95: 1_581_056 } },
          ],
          storage: [{ dimensions: { namespaceIds: ['ns1'] }, max: { storedBytes: 65_536 } }],
        }] } },
        errors: null,
      });
    }
    if (path.endsWith('/containers/applications')) {
      return jsonResponse({ success: true, result: [{
        id: 'app1', name: 'agentsam-go-worker-agentsamgoruntime', version: 3,
        max_instances: 20, instances: 3, durable_object_namespace_id: 'ns1',
        configuration: { image: 'registry.example/go@sha256:abc', vcpu: 0.25, memory: '1GiB', disk: { size: '4GB' } },
        observability: { logs: { enabled: true } },
        created_at: '2026-09-25T00:00:00Z', updated_at: '2026-12-22T00:00:00Z',
      }] });
    }
    if (path.includes('/instances-v2')) {
      return jsonResponse({ success: true, result: [{
        id: 'inst1', name: 'runtime:git:abc',
        status: { state: 'running', updated_at: '2026-12-22T21:00:00Z' },
        location: { name: 'iad' }, configuration: { vcpu: 0.25, memory: '1GiB' },
      }] });
    }
    if (path.endsWith('/containers/usage')) {
      return jsonResponse({ success: true, result: {
        usage: { vcpus: 0.25, memory_mib: 1024, disk_mb: 4000, instances: 1 },
        maximum: { vcpus: 15000, memory_mib: 62914560, disk_mb: 300000000 },
        utilization: { vcpus: 0, memory_mib: 0, disk_mb: 0 },
      } });
    }
    if (path.endsWith('/workers/durable_objects/namespaces')) {
      return jsonResponse({ success: true, result: [{
        id: 'ns1', name: 'agentsam-go-worker_AgentSamGoRuntime',
        class: 'AgentSamGoRuntime', script: 'agentsam-go-worker', use_sqlite: true,
      }] });
    }
    if (path.includes('/objects')) {
      return jsonResponse({ success: true, result: [{ id: 'obj1', hasStoredData: true }] });
    }
    if (path.includes('/deployments')) {
      return jsonResponse({ success: true, result: { deployments: [{
        id: 'dep1', source: 'wrangler', strategy: 'percentage',
        author_email: 'info@inneranimals.com',
        annotations: { 'workers/message': 'Automatic deployment on upload.', 'workers/triggered_by': 'upload' },
        versions: [{ version_id: 'ver1', percentage: 100 }],
        created_on: '2026-12-22T21:16:07Z',
      }] } });
    }
    if (path.endsWith('/workers/observability/issues')) {
      return jsonResponse({ success: true, result: [] });
    }
    throw new Error(`unexpected URL ${path}`);
  };
}

test('metrics aggregation matches the dashboard breakdown', () => {
  const result = aggregateDurableObjectMetrics(
    [
      { dimensions: { namespaceId: 'ns1', scriptName: 'w', name: 'runtime:git:abc', type: 'http', status: 'success' }, sum: { requests: 59, errors: 0, wallTime: 10, responseBodySize: 5 } },
      { dimensions: { namespaceId: 'ns1', scriptName: 'w', name: 'runtime:git:abc', type: 'alarm', status: 'clientDisconnected' }, sum: { requests: 6, errors: 6, wallTime: 3, responseBodySize: 0 } },
    ],
    [{ dimensions: { namespaceId: 'ns1' }, sum: { duration: 543, rowsRead: 93, rowsWritten: 26, storageDeletes: 0 }, quantiles: {}, max: {} }],
    [{ dimensions: { namespaceIds: ['ns1', 'ns2'] }, max: { storedBytes: 999 } }],
  );
  const [ns] = result.namespaces;
  assert.equal(ns.requests, 65);
  assert.equal(ns.errors, 6);
  assert.equal(ns.by_type.http, 59);
  assert.equal(ns.by_status.clientDisconnected, 6);
  assert.equal(ns.storage_operations, 119);
  assert.equal(ns.billable_duration_gb_s, 543);
  assert.equal(ns.instances[0].name, 'runtime:git:abc');
  assert.equal(ns.stored_bytes, null, 'shared storage rows are never attributed to one namespace');
  assert.equal(result.totals.requests, 65);
});

test('container application normalization keeps mode, size, and logs state', () => {
  const app = normalizeContainerApplication({
    id: 'a1', name: 'agentsamremix-sandbox',
    configuration: { image: 'docker.io/cloudflare/sandbox:0.12.9', vcpu: 0.0625, memory_mib: 256, observability: { logs: { enabled: true } } },
  });
  assert.equal(app.sandbox, true);
  assert.equal(app.memory, '256 MiB');
  assert.equal(app.logs_enabled, true);
});

test('full inventory loads every section through the OAuth grant', async () => {
  const result = await loadCloudflareRuntime({}, 'au_test', { ...baseOptions, fetchImpl: mockFetch() });
  assert.equal(result.connection.state, 'connected');
  assert.equal(result.account.label, 'Sam Cloudflare');
  for (const section of Object.values(result.sections)) assert.equal(section.state, 'ready');
  assert.equal(result.sections.containers.applications[0].instances[0].state, 'running');
  assert.equal(result.sections.metrics.totals.requests, 107);
  assert.equal(result.sections.metrics.totals.errors, 6);
  assert.equal(result.sections.metrics.namespaces[0].by_type.alarm, 48);
  assert.equal(result.sections.durable_objects.namespaces[0].objects[0].has_stored_data, true);
  assert.equal(result.sections.deployments.scripts[0].script, 'agentsam-go-worker');
  assert.equal(result.sections.deployments.scripts[0].deployments[0].versions[0].percentage, 100);
  assert.equal(result.sections.observability.issues.length, 0);
  assert.equal(result.sections.usage.usage.instances, 1);
  assert.ok(!JSON.stringify(result).includes('oauth-token-never-to-client'));
});

test('missing grant becomes a connect action on every section, never unavailable', async () => {
  const result = await loadCloudflareRuntime({}, 'au_test', {
    ...baseOptions,
    resolveCredential: async () => ({ status: 'authorization_required', bearerToken: null, accountId: null }),
    fetchImpl: async () => { throw new Error('must not call Cloudflare without a grant'); },
  });
  assert.equal(result.connection.state, 'repair');
  assert.equal(result.connection.repair.kind, 'connect');
  assert.ok(result.connection.repair.capabilities.includes('cloudflare.containers'));
  assert.ok(result.connection.repair.capabilities.includes('cloudflare.analytics'));
  for (const section of Object.values(result.sections)) {
    assert.equal(section.state, 'repair');
    assert.equal(section.repair.kind, 'connect');
    assert.ok(section.repair.action_label.length > 0);
  }
  assert.ok(!JSON.stringify(result).toLowerCase().includes('unavailable'));
});

test('account selection becomes a choose-account action with the real choices', async () => {
  const result = await loadCloudflareRuntime({}, 'au_test', {
    ...baseOptions,
    resolveCredential: async () => ({
      status: 'configuration_required',
      accounts: [
        { accountIdentifier: 'b'.repeat(32), accountLabel: 'Account B' },
        { accountIdentifier: 'c'.repeat(32), accountLabel: 'Account C' },
      ],
    }),
  });
  assert.equal(result.connection.repair.kind, 'choose_account');
  assert.deepEqual(result.connection.repair.accounts.map((row) => row.label), ['Account B', 'Account C']);
});

test('a missing analytics permission repairs only metrics; inventory stays usable', async () => {
  const result = await loadCloudflareRuntime({}, 'au_test', {
    ...baseOptions,
    fetchImpl: mockFetch(),
    assessAuthorization: (capability) => capability === 'cloudflare.analytics'
      ? { status: 'needs_authorization', missing_scopes: ['account-analytics.read'] }
      : authorized(),
  });
  assert.equal(result.sections.metrics.state, 'repair');
  assert.equal(result.sections.metrics.repair.kind, 'add_permission');
  assert.deepEqual(result.sections.metrics.repair.capabilities, ['cloudflare.analytics']);
  assert.equal(result.sections.containers.state, 'ready');
  assert.equal(result.sections.durable_objects.state, 'ready');
});

test('a 403 from Cloudflare becomes an add-permission action for that section', async () => {
  const result = await loadCloudflareRuntime({}, 'au_test', {
    ...baseOptions,
    fetchImpl: mockFetch({
      '/workers/observability/issues': () => jsonResponse(
        { success: false, errors: [{ code: 10000, message: 'Authentication error' }] }, 403,
      ),
    }),
  });
  assert.equal(result.sections.observability.state, 'repair');
  assert.equal(result.sections.observability.repair.kind, 'add_permission');
  assert.deepEqual(result.sections.observability.repair.capabilities, ['cloudflare.workers.observability']);
  assert.equal(result.sections.metrics.state, 'ready');
});

test('a transient Cloudflare failure becomes a retry action, not a dead end', async () => {
  const result = await loadCloudflareRuntime({}, 'au_test', {
    ...baseOptions,
    fetchImpl: mockFetch({
      '/containers/usage': () => jsonResponse({ success: false, errors: [{ message: 'boom' }] }, 500),
    }),
  });
  assert.equal(result.sections.usage.state, 'repair');
  assert.equal(result.sections.usage.repair.kind, 'retry');
  assert.equal(result.sections.usage.repair.action_label, 'Try again');
});

test('route requires a session and ignores other paths', async () => {
  const request = new Request('https://agentsam.test/api/runtime/cloudflare?range=7d');
  const denied = await handleCloudflareRuntimeRoute(request, {}, { sessionAccount: async () => null });
  assert.equal(denied.status, 401);
  const other = await handleCloudflareRuntimeRoute(
    new Request('https://agentsam.test/api/other'), {}, { sessionAccount: async () => 'au_test' },
  );
  assert.equal(other, null);
});
