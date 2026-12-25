import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyCloudflareContainerApp,
  discoverCloudflareContainers,
  discoverGoogleCloudVms,
  googleVmStatus,
  handleRuntimeProviderDiscoveryRoute,
  normalizeReportedContainers,
  reportLocalContainers,
  runtimeProviderEvidence,
} from './runtime-provider-discovery.js';
import { connectorScopeGate, scopeSatisfied } from './connector-oauth.js';

/** In-memory D1 stand-in for the exact statements discovery issues. */
function fakeDb() {
  const instances = [];
  const installations = new Map();
  const connections = new Map();
  let seq = 0;
  const db = {
    instances, installations, connections,
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async first() {
          if (sql.includes('FROM terminal_instances') && sql.includes('provider_resource_id = ?') && sql.includes('provider = ?')) {
            const [accountId, provider, resourceId] = params;
            return instances.find((row) => row.account_id === accountId && row.provider === provider
              && row.provider_resource_id === resourceId) || null;
          }
          if (sql.includes('FROM terminal_connections')) {
            const [connectionId, accountId] = params;
            const row = connections.get(connectionId);
            return row && row.account_id === accountId ? { instance_id: row.instance_id } : null;
          }
          if (sql.includes('FROM terminal_instances') && sql.includes('host_instance_id')) {
            const [accountId, resourceId, hostId, product] = params;
            return instances.find((row) => row.account_id === accountId
              && row.provider_resource_id === resourceId
              && JSON.parse(row.metadata_json).host_instance_id === hostId
              && (!product || row.provider_product === product)) || null;
          }
          if (sql.includes('FROM agentsam_plugin_installations')) {
            const [id, accountId] = params;
            const row = installations.get(id);
            return row && row.account_id === accountId ? { config_json: row.config_json } : null;
          }
          return null;
        },
        async all() {
          if (sql.includes('FROM terminal_instances')) {
            const [accountId] = params;
            return {
              results: instances.filter((row) => row.account_id === accountId
                && (['cloudflare', 'google_cloud'].includes(row.provider) || row.substrate === 'container')),
            };
          }
          return { results: [] };
        },
        async run() {
          if (sql.startsWith('INSERT INTO terminal_instances')) {
            const [id, account_id, name, provider, substrate, provider_product, lifecycle,
              provider_resource_id, provider_location, hostname, platform, arch,
              capabilities_json, status, metadata_json, created_at, updated_at, last_seen_at] = params;
            instances.push({
              id, account_id, name, provider, substrate, provider_product, lifecycle,
              provider_resource_id, provider_location, hostname, platform, arch,
              capabilities_json, status, metadata_json, created_at, updated_at, last_seen_at,
            });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith('UPDATE terminal_instances SET name')) {
            const [name, substrate, provider_product, lifecycle, provider_location, hostname,
              capabilities_json, status, metadata_json, last_seen_at, updated_at, id, account_id] = params;
            const row = instances.find((entry) => entry.id === id && entry.account_id === account_id);
            Object.assign(row, {
              name, substrate, provider_product, lifecycle, provider_location, hostname,
              capabilities_json, status, metadata_json, last_seen_at, updated_at,
            });
            return { meta: { changes: 1 } };
          }
          if (sql.startsWith('UPDATE terminal_instances SET metadata_json')) {
            const [metadata_json, updated_at, id, account_id] = params;
            const row = instances.find((entry) => entry.id === id && entry.account_id === account_id);
            if (row) Object.assign(row, { metadata_json, updated_at });
            return { meta: { changes: row ? 1 : 0 } };
          }
          if (sql.startsWith('UPDATE agentsam_plugin_installations')) {
            const [config_json, , id, account_id] = params;
            const row = installations.get(id);
            if (row && row.account_id === account_id) row.config_json = config_json;
            return { meta: { changes: row ? 1 : 0 } };
          }
          throw new Error(`unhandled sql in fake: ${sql.slice(0, 80)}`);
        },
      };
      return statement;
    },
    nextId: () => `row_${++seq}`,
  };
  return db;
}

const cfStore = (grant) => ({
  resolveAccessToken: async () => grant,
  listConnections: async () => (grant ? [{
    cloudflareAccountId: grant.accountId,
    connectionId: grant.accountId,
    accountLabel: grant.accountLabel,
    status: 'connected',
    scopes: grant.grantedScopes,
    preferred: true,
  }] : []),
});

const cfApps = [
  {
    id: 'app_go', name: 'agentsam-go-worker', instances: 1,
    configuration: { image: 'registry.example/agentsam-go-worker:latest', instance_type: 'basic' },
    health: { instances: { active: 1, assigned: 0 } },
  },
  {
    id: 'app_sandbox', name: 'agentsam-sandbox', instances: 0,
    configuration: { image: 'registry.example/sandbox:latest' },
    health: { instances: { active: 0, assigned: 0 } },
  },
  {
    id: 'app_other', name: 'someone-elses-app', instances: 2,
    configuration: { image: 'registry.example/other:latest' },
    health: { instances: { active: 0, assigned: 1 } },
  },
];

function cfFetch(apps = cfApps) {
  return async (url) => {
    const text = String(url);
    if (text.endsWith('/containers/applications?per_page=100')) {
      return Response.json({ success: true, result: apps, result_info: {} });
    }
    if (text.includes('/instances-v2')) {
      return Response.json({
        success: true,
        result: [{ id: 'inst1', status: { state: 'running' }, location: { name: 'iad' } }],
      });
    }
    throw new Error(`unexpected fetch ${text}`);
  };
}

test('cloudflare classifier aligns go-worker and sandbox, registers the rest as discovered', () => {
  assert.equal(classifyCloudflareContainerApp(cfApps[0]).classification, 'agentsam_go_worker');
  assert.equal(classifyCloudflareContainerApp(cfApps[1]).classification, 'agentsam_sandbox');
  assert.equal(classifyCloudflareContainerApp(cfApps[1]).providerProduct, 'cloudflare_sandbox');
  assert.equal(classifyCloudflareContainerApp(cfApps[2]).classification, 'discovered');
});

test('cloudflare discovery registers apps idempotently with exec/pty honestly false', async () => {
  const db = fakeDb();
  const env = { DB: db };
  const options = {
    fetchImpl: cfFetch(),
    cloudflareStore: cfStore({
      bearerToken: 'tok', accountId: 'a'.repeat(32), accountLabel: 'Sam',
      grantedScopes: ['containers.read', 'workers-scripts.read'],
    }),
  };
  const first = await discoverCloudflareContainers(env, 'au_one', options);
  assert.equal(first.applications.length, 3);
  assert.equal(first.grant.containers_scope, true);
  assert.ok(first.applications.every((app) => app.attachable === false && app.exec_available === false && app.pty_available === false));
  assert.equal(db.instances.length, 3);
  const goWorker = db.instances.find((row) => row.name === 'agentsam-go-worker');
  assert.equal(goWorker.provider, 'cloudflare');
  assert.equal(goWorker.substrate, 'container');
  assert.equal(goWorker.provider_product, 'cloudflare_container');
  assert.equal(goWorker.status, 'ready');
  const metadata = JSON.parse(goWorker.metadata_json);
  assert.equal(metadata.classification, 'agentsam_go_worker');
  assert.equal(metadata.health, 'unknown');
  assert.equal(metadata.cloudflare_account_id, 'a'.repeat(32));
  assert.ok(metadata.verified_at);
  assert.deepEqual(JSON.parse(goWorker.capabilities_json), { exec: false, pty: false, container: true, discovered: true });

  const second = await discoverCloudflareContainers(env, 'au_one', options);
  assert.equal(db.instances.length, 3, 're-discovery aligns in place, never duplicates or deletes');
  assert.ok(second.applications.every((app) => app.created === false));
});

test('cloudflare discovery without containers scope fails specifically, before any API call', async () => {
  const db = fakeDb();
  await assert.rejects(
    discoverCloudflareContainers({ DB: db }, 'au_one', {
      fetchImpl: async () => { throw new Error('must not call provider'); },
      cloudflareStore: cfStore({
        bearerToken: 'tok', accountId: 'b'.repeat(32), grantedScopes: ['workers-scripts.read'],
      }),
    }),
    (error) => error.code === 'cloudflare_containers_scope_missing'
      && error.grant.containers_scope === false
      && error.missing_scopes.includes('containers.read'),
  );
  assert.equal(db.instances.length, 0);
});

test('cloudflare plan and auth failures map to specific codes', async () => {
  const grant = { bearerToken: 'tok', accountId: 'c'.repeat(32), grantedScopes: ['containers.read'] };
  await assert.rejects(
    discoverCloudflareContainers({ DB: fakeDb() }, 'au_one', {
      cloudflareStore: cfStore(grant),
      fetchImpl: async () => Response.json(
        { success: false, errors: [{ code: 10000, message: 'Containers requires a Workers Paid plan' }] },
        { status: 403 },
      ),
    }),
    (error) => error.code === 'cloudflare_containers_plan_required',
  );
  await assert.rejects(
    discoverCloudflareContainers({ DB: fakeDb() }, 'au_one', {
      cloudflareStore: cfStore(grant),
      fetchImpl: async () => Response.json({ success: false, errors: [{ message: 'bad token' }] }, { status: 401 }),
    }),
    (error) => error.code === 'cloudflare_auth_failed',
  );
  await assert.rejects(
    discoverCloudflareContainers({ DB: fakeDb() }, 'au_one', {
      cloudflareStore: cfStore(null),
      fetchImpl: cfFetch(),
    }),
    (error) => error.code === 'cloudflare_connection_missing',
  );
});

const googleConnection = {
  accountIdentifier: 'sam@example.com',
  accountLabel: 'sam@example.com',
  installation_id: 'inst_gcp',
  connection_id: 'inst_gcp',
  status: 'connected',
  scopes: ['https://www.googleapis.com/auth/cloud-platform.read-only'],
};

function googleFetch({ vmError = null } = {}) {
  return async (url) => {
    const text = String(url);
    if (text.startsWith('https://cloudresourcemanager.googleapis.com/v1/projects')) {
      return Response.json({
        projects: [
          { projectId: 'proj-one', name: 'Project One', projectNumber: '111', lifecycleState: 'ACTIVE' },
          { projectId: 'proj-two', name: 'Project Two', projectNumber: '222', lifecycleState: 'ACTIVE' },
        ],
      });
    }
    if (text.includes('/projects/proj-one/aggregated/instances')) {
      if (vmError) return vmError;
      return Response.json({
        items: {
          'zones/us-central1-a': {
            instances: [{
              name: 'agentsam-vm-1',
              status: 'RUNNING',
              selfLink: 'https://www.googleapis.com/compute/v1/projects/proj-one/zones/us-central1-a/instances/agentsam-vm-1',
              zone: 'https://www.googleapis.com/compute/v1/projects/proj-one/zones/us-central1-a',
              machineType: 'https://www.googleapis.com/compute/v1/projects/proj-one/zones/us-central1-a/machineTypes/e2-medium',
              labels: { agentsam: 'true' },
              networkInterfaces: [{ networkIP: '10.0.0.2', accessConfigs: [{ natIP: '203.0.113.9' }] }],
            }],
          },
          'zones/europe-west1-b': { warning: { code: 'NO_RESULTS_ON_PAGE' } },
        },
      });
    }
    if (text.includes('/projects/proj-two/aggregated/instances')) {
      return Response.json({ items: {} });
    }
    throw new Error(`unexpected fetch ${text}`);
  };
}

const googleOptions = (overrides = {}) => ({
  connectorStatus: async () => [googleConnection],
  resolveConnectorAccess: async (env, accountId, provider, identifier, options) => {
    assert.ok(options.anyOfScopes.includes('https://www.googleapis.com/auth/cloud-platform.read-only'));
    return { ok: true, accessToken: 'gtok', grantedScopes: googleConnection.scopes };
  },
  fetchImpl: googleFetch(),
  ...overrides,
});

test('google discovery registers VMs, records project selection, and gates create on scope', async () => {
  const db = fakeDb();
  db.installations.set('inst_gcp', { account_id: 'au_one', config_json: '{"keep":true}' });
  const result = await discoverGoogleCloudVms({ DB: db }, 'au_one', googleOptions());
  assert.equal(result.projects.length, 2);
  assert.equal(result.project_selection_required, true);
  assert.equal(result.virtual_machines.length, 1);
  assert.equal(result.create.available, false);
  assert.equal(result.create.reason, 'oauth_scope_upgrade_required');
  const vm = db.instances[0];
  assert.equal(vm.provider, 'google_cloud');
  assert.equal(vm.substrate, 'vm');
  assert.equal(vm.provider_product, 'compute_engine');
  assert.equal(vm.provider_location, 'us-central1-a');
  assert.equal(vm.status, 'ready');
  assert.match(vm.provider_resource_id, /instances\/agentsam-vm-1$/);
  const metadata = JSON.parse(vm.metadata_json);
  assert.equal(metadata.classification, 'agentsam_vm');
  assert.equal(metadata.project_id, 'proj-one');
  assert.equal(metadata.exec_available, false);
  assert.equal(metadata.health, 'unknown');
  const config = JSON.parse(db.installations.get('inst_gcp').config_json);
  assert.equal(config.keep, true, 'existing installation config survives');
  assert.equal(config.google_cloud.projects.length, 2);
  assert.equal(config.google_cloud.project_selection_required, true);

  const again = await discoverGoogleCloudVms({ DB: db }, 'au_one', googleOptions({ projectId: 'proj-one' }));
  assert.equal(db.instances.length, 1, 'VM re-discovery is idempotent');
  assert.equal(again.project_selection_required, false);
  assert.equal(JSON.parse(db.installations.get('inst_gcp').config_json).google_cloud.selected_project_id, 'proj-one');
});

test('google per-project IAM/API/billing failures are specific and non-fatal', async () => {
  const cases = [
    [403, 'Compute Engine API has not been used in project proj-one before or it is disabled', 'google_compute_api_disabled'],
    [403, 'Billing account for project is not found', 'google_billing_not_enabled'],
    [403, 'Required compute.instances.list permission', 'google_iam_permission_denied'],
  ];
  for (const [status, message, code] of cases) {
    const db = fakeDb();
    const result = await discoverGoogleCloudVms({ DB: db }, 'au_one', googleOptions({
      fetchImpl: googleFetch({
        vmError: Response.json({ error: { message, status: 'PERMISSION_DENIED' } }, { status }),
      }),
    }));
    assert.equal(result.project_errors[0].code, code);
    assert.equal(result.project_errors[0].project_id, 'proj-one');
  }
});

test('google scope and account selection failures are explicit', async () => {
  await assert.rejects(
    discoverGoogleCloudVms({ DB: fakeDb() }, 'au_one', googleOptions({
      resolveConnectorAccess: async () => ({ ok: false, code: 'oauth_insufficient_scope', grantedScopes: ['openid'] }),
    })),
    (error) => error.code === 'google_cloud_scope_missing'
      && error.required_any_of_scopes.length === 3,
  );
  await assert.rejects(
    discoverGoogleCloudVms({ DB: fakeDb() }, 'au_one', googleOptions({
      connectorStatus: async () => [googleConnection, { ...googleConnection, accountIdentifier: 'other@example.com' }],
    })),
    (error) => error.code === 'google_cloud_account_selection_required' && error.accounts.length === 2,
  );
  assert.equal(googleVmStatus('RUNNING'), 'ready');
  assert.equal(googleVmStatus('TERMINATED'), 'stopped');
  assert.equal(googleVmStatus('PROVISIONING'), 'provisioning');
});

test('scope gate requires every required scope; any-of is alternatives; broader implies narrower', () => {
  const readOnly = ['https://www.googleapis.com/auth/cloud-platform.read-only', 'openid'];
  assert.equal(connectorScopeGate(readOnly, {
    requiredScopes: ['openid', 'https://www.googleapis.com/auth/cloud-platform.read-only'],
  }).ok, true);
  const partial = connectorScopeGate(['openid'], {
    requiredScopes: ['openid', 'https://www.googleapis.com/auth/cloud-platform.read-only'],
  });
  assert.equal(partial.ok, false, 'one of several required scopes no longer passes');
  assert.deepEqual(partial.missingScopes, ['https://www.googleapis.com/auth/cloud-platform.read-only']);
  assert.equal(connectorScopeGate(readOnly, {
    anyOfScopes: ['https://www.googleapis.com/auth/compute.readonly', 'https://www.googleapis.com/auth/cloud-platform.read-only'],
  }).ok, true);
  assert.equal(scopeSatisfied(
    ['https://www.googleapis.com/auth/cloud-platform'],
    'https://www.googleapis.com/auth/cloud-platform.read-only',
  ), true);
  assert.equal(scopeSatisfied(readOnly, 'https://www.googleapis.com/auth/cloud-platform'), false);
});

test('local container report registers through reconcile with browser provenance, no PTY claim', async () => {
  const db = fakeDb();
  db.connections.set('conn_host', { account_id: 'au_one', instance_id: 'tinst_host' });
  const calls = [];
  const result = await reportLocalContainers({ DB: db }, 'au_one', {
    provider: 'docker',
    connection_id: 'conn_host',
    context: 'default',
    engine_verified: true,
    containers: [{ ID: 'abc123', Names: 'web', Image: 'nginx', State: 'running' }],
  }, {
    reconcileContainerInstances: async (env, input) => {
      calls.push(input);
      // Simulate the real reconcile insert.
      db.instances.push({
        id: 'tinst_container', account_id: 'au_one', name: 'abc123', provider: 'local',
        substrate: 'container', provider_product: 'docker', provider_resource_id: 'abc123',
        provider_location: null, status: 'ready', last_seen_at: 1,
        metadata_json: JSON.stringify({ host_instance_id: 'tinst_host' }),
      });
    },
  });
  assert.equal(calls[0].operation, 'container.list');
  assert.equal(calls[0].evidenceOnly, true);
  assert.equal(calls[0].result.providers.docker.ready, true);
  assert.equal(result.registered, 1);
  assert.equal(result.pty_available, false);
  const metadata = JSON.parse(db.instances[0].metadata_json);
  assert.equal(metadata.source, 'browser_bridge_report');
  assert.equal(metadata.ownership, 'localized');
  assert.ok(metadata.verified_at);
  assert.deepEqual(normalizeReportedContainers([{ ID: 'x', State: 'exited' }], 'apple_container')[0].provider, 'apple_container');
  await assert.rejects(
    reportLocalContainers({ DB: db }, 'au_two', {
      provider: 'docker', connection_id: 'conn_host', containers: [],
    }, { reconcileContainerInstances: async () => {} }),
    (error) => error.code === 'local_container_connection_not_found',
  );
});

test('evidence payload keeps grant, discovery, resources and exec as separate axes', async () => {
  const db = fakeDb();
  const env = { DB: db };
  await discoverCloudflareContainers(env, 'au_one', {
    fetchImpl: cfFetch(),
    cloudflareStore: cfStore({
      bearerToken: 'tok', accountId: 'd'.repeat(32), accountLabel: 'Sam',
      grantedScopes: ['containers.read'],
    }),
  });
  const evidence = await runtimeProviderEvidence(env, 'au_one', {
    cloudflareStore: cfStore({
      accountId: 'd'.repeat(32), accountLabel: 'Sam', grantedScopes: ['containers.read'],
    }),
    listPluginOAuthGrants: async () => [{
      grant_kind: 'provider', provider_account_id: 'sam@example.com', installation_id: 'inst_gcp',
      installation_enabled: 1, setup_status: 'connected', health_status: 'unknown',
      scopes_json: JSON.stringify(['https://www.googleapis.com/auth/cloud-platform.read-only']),
      config_json: JSON.stringify({ google_cloud: { projects: [{ project_id: 'proj-one' }], selected_project_id: 'proj-one' } }),
    }],
  });
  const cf = evidence.providers.cloudflare;
  assert.equal(cf.grant.accounts[0].containers_scope, true);
  assert.equal(cf.discovery.state, 'verified');
  assert.ok(cf.discovery.verified_at);
  assert.equal(cf.resources.length, 3);
  const goWorker = cf.resources.find((row) => row.name === 'agentsam-go-worker');
  assert.equal(goWorker.classification, 'agentsam_go_worker');
  assert.equal(goWorker.registered, true);
  assert.match(goWorker.image, /agentsam-go-worker/);
  assert.equal(goWorker.instances.active, 1);
  assert.equal(goWorker.instances.declared, 1);
  assert.equal(goWorker.attachable, false);
  assert.match(goWorker.exec_unavailable_reason, /not account-bound/);
  assert.equal(cf.create.reason, 'sandbox_worker_not_authorized');
  assert.match(cf.create.remediation, /No new sandbox Worker is authorized/);
  assert.match(cf.create.remediation, /existing hosted ExecOS terminal/);
  assert.doesNotMatch(cf.create.remediation, /Sam deploys/);
  assert.equal(cf.capabilities.exec, false);
  assert.equal(cf.capabilities.pty, false);
  const gcp = evidence.providers.google_cloud;
  assert.equal(gcp.grant.connections[0].read_scope, true);
  assert.equal(gcp.grant.connections[0].create_scope, false);
  assert.equal(gcp.create.reason, 'oauth_scope_upgrade_required');
  assert.equal(evidence.providers.local_containers.docker.state, 'not_verified');
  assert.doesNotMatch(JSON.stringify(evidence), /"tok"|gtok/);
});

test('discovery routes require a session and scope work to that account', async () => {
  const db = fakeDb();
  const unauthenticated = await handleRuntimeProviderDiscoveryRoute(
    new Request('https://studio.example/api/machines/providers/evidence'),
    { DB: db },
    { sessionAccount: async () => null },
  );
  assert.equal(unauthenticated.status, 401);
  const response = await handleRuntimeProviderDiscoveryRoute(
    new Request('https://studio.example/api/machines/providers/cloudflare/discover', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://studio.example' },
      body: '{}',
    }),
    { DB: db },
    { sessionAccount: async () => 'au_one' },
    {
      fetchImpl: cfFetch(),
      cloudflareStore: cfStore({
        bearerToken: 'tok', accountId: 'e'.repeat(32), grantedScopes: ['containers.read'],
      }),
    },
  );
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.ok, true);
  assert.equal(payload.applications.length, 3);
  assert.ok(db.instances.every((row) => row.account_id === 'au_one'));
  const notOurs = await handleRuntimeProviderDiscoveryRoute(
    new Request('https://studio.example/api/machines'),
    { DB: db },
    { sessionAccount: async () => 'au_one' },
  );
  assert.equal(notOurs, null);
});

test('oversized local report cannot truncate inventory and mark omitted resources offline', async () => {
  await assert.rejects(
    reportLocalContainers({ DB: fakeDb() }, 'au_one', {
      provider: 'docker', connection_id: 'conn_host', engine_verified: true,
      containers: Array.from({ length: 201 }, (_, i) => ({ id: 'resource-' + i })),
    }, { reconcileContainerInstances: async () => assert.fail('must not reconcile partial inventory') }),
    (error) => error.code === 'local_container_report_invalid',
  );
});
