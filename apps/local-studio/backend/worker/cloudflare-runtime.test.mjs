import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aggregateDurableObjectMetrics,
  handleCloudflareRuntimeRoute,
  loadCloudflareRuntime,
  loadCloudflareWorkers,
  normalizeWorker,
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

const workerRow = {
  id: 'w1', name: 'hello-world', created_on: '2026-12-01T00:00:00Z',
  updated_on: '2026-12-02T00:00:00Z', deployed_on: '2026-12-02T00:00:00Z',
  logpush: true, observability: { enabled: true, issues: { enabled: false } },
  env: { SECRET: { text: 'must-not-be-exposed' } },
};

test('Workers inventory uses the canonical account OAuth and paginated metadata, never raw bindings', async () => {
  let paths = [];
  let resolved;
  const result = await loadCloudflareWorkers({}, 'au_owner', {
    ...baseOptions, page: 2,
    resolveCredential: async (input) => { resolved = input; return credential; },
    fetchImpl: async (url, init) => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      assert.equal(parsed.searchParams.get('page'), '2');
      assert.equal(parsed.searchParams.get('per_page'), '50');
      assert.equal(init.headers.authorization, 'Bearer ' + credential.bearerToken);
      assert.equal(init.redirect, 'error');
      return jsonResponse({ success: true, result: [workerRow], result_info: { total_count: 150, total_pages: 3 } });
    },
  });
  assert.equal(resolved.ownerId, 'au_owner');
  assert.equal(resolved.authMode, 'oauth');
  assert.equal(resolved.capabilityId, 'cloudflare.workers');
  assert.equal(resolved.explicitAccountId, undefined);
  assert.deepEqual(paths, ['/client/v4/accounts/' + credential.accountId + '/workers/workers']);
  assert.deepEqual(result.inventory.items, [normalizeWorker(workerRow)]);
  assert.equal(result.inventory.has_next, true);
  assert.equal(result.inventory.total, 150);
  assert.equal(result.detail, null);
  assert.ok(!JSON.stringify(result).includes('must-not-be-exposed'));
  assert.ok(!JSON.stringify(result).includes(credential.bearerToken));
});

test('Workers inventory has truthful bounded pagination and invalid upstream data is repairable', async () => {
  const limitReached = await loadCloudflareWorkers({}, 'au_test', {
    ...baseOptions, page: 1000,
    fetchImpl: async () => jsonResponse({ success: true, result: [workerRow], result_info: { total_pages: 1001 } }),
  });
  assert.equal(limitReached.inventory.has_next, false);
  assert.equal(limitReached.inventory.limit_reached, true);
  const malformed = await loadCloudflareWorkers({}, 'au_test', {
    ...baseOptions, fetchImpl: async () => jsonResponse({ success: true, result: null }),
  });
  assert.equal(malformed.inventory.state, 'repair');
  assert.equal(malformed.inventory.repair.kind, 'retry');
});

test('Worker detail confirms selected metadata before scoped deployment and issue requests', async () => {
  const paths = [];
  const result = await loadCloudflareWorkers({}, 'au_test', {
    ...baseOptions, worker: 'w1',
    fetchImpl: async (url) => {
      const parsed = new URL(url);
      paths.push(parsed.pathname);
      if (parsed.pathname.endsWith('/workers/workers/w1')) return jsonResponse({ success: true, result: workerRow });
      if (parsed.pathname.endsWith('/workers/scripts/hello-world/deployments')) {
        assert.equal(parsed.searchParams.get('per_page'), '20');
        return jsonResponse({ success: true, result: { deployments: [{
          id: 'dep1', source: 'wrangler', strategy: 'percentage', author_email: 'private-email@example.test',
          annotations: { 'workers/message': 'private-annotation' },
          created_on: '2026-12-02T00:00:00Z', versions: [{ version_id: 'v1', percentage: 100 }],
        }] } });
      }
      if (parsed.pathname.endsWith('/workers/observability/issues')) {
        assert.equal(parsed.searchParams.get('service'), 'hello-world');
        assert.equal(parsed.searchParams.get('perPage'), '25');
        return jsonResponse({ success: true, result: [
          { id: 'i1', service: 'hello-world', title: 'private-stack-trace', status: 'active', count: 3 },
          { id: 'i2', service: 'different-worker', title: 'other-worker-issue', status: 'active', count: 8 },
        ] });
      }
      throw new Error('Unexpected request: ' + parsed.pathname);
    },
  });
  assert.equal(result.inventory, null);
  assert.equal(result.detail.state, 'ready');
  assert.equal(result.detail.worker.id, 'w1');
  assert.equal(result.detail.deployments.items[0].versions[0].percentage, 100);
  assert.deepEqual(result.detail.observability.items.map((item) => item.id), ['i1']);
  assert.equal(result.detail.observability.truncated, true);
  assert.equal(paths.length, 3);
  const text = JSON.stringify(result);
  for (const privateValue of ['must-not-be-exposed', 'private-email', 'private-annotation', 'private-stack-trace', 'other-worker-issue', credential.bearerToken]) {
    assert.ok(!text.includes(privateValue), privateValue);
  }
});

test('unconfirmed and absent Worker selections never fetch deployments or issues', async () => {
  for (const [payload, expected] of [
    [jsonResponse({ success: true, result: workerRow }), 'repair'],
    [jsonResponse({ success: false, errors: [{ message: 'not found' }] }, 404), 'missing'],
  ]) {
    let reads = 0;
    const result = await loadCloudflareWorkers({}, 'au_test', {
      ...baseOptions, worker: 'unknown', fetchImpl: async () => { reads++; return payload; },
    });
    assert.equal(result.detail.state, expected);
    assert.equal(reads, 1);
  }
});

test('Workers grant and per-section permissions are enforced independently', async () => {
  let calls = 0;
  const noRead = async () => { calls++; throw new Error('Unexpected upstream call'); };
  const missing = await loadCloudflareWorkers({ CLOUDFLARE_API_TOKEN: 'platform-secret' }, 'au_test', {
    ...baseOptions, resolveCredential: async () => ({ status: 'authorization_required' }), fetchImpl: noRead,
  });
  assert.equal(missing.connection.repair.kind, 'connect');
  assert.deepEqual(missing.connection.repair.capabilities, ['cloudflare.workers', 'cloudflare.workers.observability']);
  const denied = await loadCloudflareWorkers({}, 'au_test', {
    ...baseOptions, assessAuthorization: () => ({ status: 'needs_authorization', missing_scopes: ['workers-scripts.read'] }), fetchImpl: noRead,
  });
  assert.equal(denied.connection.repair.kind, 'add_permission');
  assert.equal(calls, 0);
  const partial = await loadCloudflareWorkers({}, 'au_test', {
    ...baseOptions, worker: 'w1',
    assessAuthorization: (capability) => capability === 'cloudflare.workers.observability'
      ? { status: 'needs_authorization', missing_scopes: ['workers-observability.read'] } : authorized(),
    fetchImpl: async (url) => {
      if (url.endsWith('/workers/workers/w1')) return jsonResponse({ success: true, result: workerRow });
      if (url.includes('/deployments?')) return jsonResponse({ success: true, result: { deployments: [] } });
      throw new Error('Forbidden probe: ' + url);
    },
  });
  assert.equal(partial.detail.state, 'ready');
  assert.equal(partial.detail.deployments.state, 'ready');
  assert.equal(partial.detail.observability.state, 'repair');
  assert.deepEqual(partial.detail.observability.repair.capabilities, ['cloudflare.workers.observability']);
});

test('Worker route accepts only authenticated read queries with no client account override', async () => {
  const path = 'https://agentsam.test/api/runtime/cloudflare/workers';
  let reads = 0;
  const context = {
    sessionAccount: async () => 'au_owner',
    loadWorkers: async (_env, owner, query) => { reads++; return { ok: true, owner, query }; },
  };
  const denied = await handleCloudflareRuntimeRoute(new Request(path), {}, { ...context, sessionAccount: async () => null });
  assert.equal(denied.status, 401);
  const write = await handleCloudflareRuntimeRoute(new Request(path, { method: 'POST' }), {}, context);
  assert.equal(write.status, 405);
  for (const query of ['?account_id=other', '?worker=a%2Fb', '?worker=w&worker=z', '?page=0', '?page=1e3', '?page=1001', '?worker=w&page=1']) {
    const invalid = await handleCloudflareRuntimeRoute(new Request(path + query), {}, context);
    assert.equal(invalid.status, 400, query);
  }
  assert.equal(reads, 0);
  const detail = await handleCloudflareRuntimeRoute(new Request(path + '?worker=w1'), {}, context);
  assert.equal(detail.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(await detail.json(), { ok: true, owner: 'au_owner', query: { page: 1, worker: 'w1' } });
  assert.equal(reads, 1);
});
