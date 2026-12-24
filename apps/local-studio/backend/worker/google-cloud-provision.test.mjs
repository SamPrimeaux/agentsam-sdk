import test from 'node:test';
import assert from 'node:assert/strict';
import {
  connectGoogleCloudVm,
  createGoogleCloudVm,
  googleStartupScript,
  handleGoogleCloudProvisionRoute,
  pollGoogleCloudOperation,
  validateGoogleCreateInput,
} from './google-cloud-provision.js';
import { enrollmentExpiry } from './machine-pairing.js';

function fakeDb() {
  const instances = [];
  const db = {
    instances,
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async first() {
          if (sql.includes('FROM terminal_instances') && sql.includes('WHERE id = ?')) {
            const [id, accountId] = params;
            return instances.find((row) => row.id === id && row.account_id === accountId) || null;
          }
          if (sql.includes('FROM terminal_instances') && sql.includes('provider = ?')) {
            const [accountId, provider, resourceId] = params;
            return instances.find((row) => row.account_id === accountId && row.provider === provider
              && row.provider_resource_id === resourceId) || null;
          }
          if (sql.includes('FROM terminal_instances')) {
            const [id, accountId] = params;
            return instances.find((row) => row.id === id && row.account_id === accountId) || null;
          }
          return null;
        },
        async run() {
          if (sql.startsWith('INSERT INTO terminal_instances')) {
            const [id, account_id, name, provider, substrate, provider_product, lifecycle,
              provider_resource_id, provider_location, hostname, platform, arch,
              capabilities_json, status, metadata_json] = params;
            instances.push({
              id, account_id, name, provider, substrate, provider_product, lifecycle,
              provider_resource_id, provider_location, hostname, platform, arch,
              capabilities_json, status, metadata_json,
            });
          } else if (sql.startsWith('UPDATE terminal_instances')) {
            const row = instances.find((entry) => entry.id === params.at(-2));
            if (row) { row.status = params[7]; row.metadata_json = params[8]; }
          }
          return { meta: { changes: 1 } };
        },
      };
      return statement;
    },
  };
  return db;
}

const connection = {
  accountIdentifier: 'sam@example.com', accountLabel: 'Sam', status: 'connected',
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
};

const grantOptions = (overrides = {}) => ({
  connectorStatus: async () => [connection],
  resolveConnectorAccess: async (env, accountId, provider, identifier, options) => {
    assert.deepEqual(options.requiredScopes, ['https://www.googleapis.com/auth/cloud-platform']);
    return { ok: true, accessToken: 'gtok', grantedScopes: connection.scopes };
  },
  mintMachineEnrollment: async (env, accountId, input) => {
    assert.equal(input.expiresInSeconds, 7200);
    assert.equal(input.executionLane, 'remote');
    return {
      instanceId: input.instanceId, connectionId: 'conn_gcp', code: 'agsm-AAAA-BBBB-CCCC',
      expiresAt: 1_900_000_000,
    };
  },
  serverOrigin: 'https://studio.example',
  ...overrides,
});

const createBody = {
  project_id: 'proj-one', zone: 'us-central1-a', machine_type: 'e2-medium',
  image: 'debian-12', name: 'agentsam-vm-2', confirm_cost: true,
};

test('create input is allowlisted and cost confirmation is mandatory', () => {
  assert.equal(validateGoogleCreateInput({ ...createBody, confirm_cost: false }).error,
    'google_cost_confirmation_required');
  assert.equal(validateGoogleCreateInput({ ...createBody, zone: 'moon-1-a' }).error,
    'google_zone_not_allowlisted');
  assert.equal(validateGoogleCreateInput({ ...createBody, machine_type: 'n2-standard-64' }).error,
    'google_machine_type_not_allowlisted');
  assert.equal(validateGoogleCreateInput({ ...createBody, image: 'windows-2022' }).error,
    'google_image_not_allowlisted');
  assert.equal(validateGoogleCreateInput({ ...createBody, disk_gb: 500 }).error,
    'google_disk_size_not_allowlisted');
  assert.equal(validateGoogleCreateInput(createBody).name, 'agentsam-vm-2');
});

test('enrollment expiry defaults to 900 seconds and is explicitly boundable', () => {
  assert.equal(enrollmentExpiry({}, 1000), 1900);
  assert.equal(enrollmentExpiry({ expiresInSeconds: 7200 }, 1000), 8200);
  assert.throws(() => enrollmentExpiry({ expiresInSeconds: 60 }, 1000),
    (error) => error.code === 'machine_enrollment_expiry_invalid');
  const script = googleStartupScript({ serverOrigin: 'https://studio.example', code: 'agsm-X' });
  assert.match(script, /runtime connect --server https:\/\/studio\.example --code agsm-X/);
  assert.match(script, /var\/lib\/agentsam\/enrolled/);
});

test('scope upgrade answer carries exact requested_scopes for consent', async () => {
  const db = fakeDb();
  await assert.rejects(
    createGoogleCloudVm({ DB: db }, 'au_one', createBody, grantOptions({
      resolveConnectorAccess: async () => ({
        ok: false, code: 'oauth_insufficient_scope',
        grantedScopes: ['https://www.googleapis.com/auth/cloud-platform.read-only'],
      }),
    })),
    (error) => error.code === 'oauth_scope_upgrade_required'
      && error.requested_scopes[0] === 'https://www.googleapis.com/auth/cloud-platform'
      && error.consent.provider === 'google_cloud',
  );
  assert.equal(db.instances.length, 0);
});

test('create registers provisioning row, sends startup enrollment, returns operation', async () => {
  const db = fakeDb();
  let sent;
  const result = await createGoogleCloudVm({ DB: db }, 'au_one', createBody, grantOptions({
    fetchImpl: async (url, init) => {
      sent = { url, body: JSON.parse(init.body) };
      return Response.json({ name: 'operation-123', status: 'PENDING' });
    },
  }));
  assert.equal(result.status, 'provisioning');
  assert.equal(result.operation_id, 'operation-123');
  assert.equal(result.attachable, false);
  assert.equal(db.instances.length, 1);
  assert.equal(db.instances[0].status, 'provisioning');
  assert.match(sent.url, /projects\/proj-one\/zones\/us-central1-a\/instances$/);
  assert.equal(sent.body.machineType, 'zones/us-central1-a/machineTypes/e2-medium');
  const startup = sent.body.metadata.items.find((item) => item.key === 'startup-script').value;
  assert.match(startup, /agsm-AAAA-BBBB-CCCC/);
  assert.equal(sent.body.labels.agentsam, 'true');
});

test('create failures are specific: API disabled, billing, IAM, already exists', async () => {
  const cases = [
    [403, 'Compute Engine API has not been used in project proj-one', 'google_compute_api_disabled'],
    [403, 'Billing account not enabled', 'google_billing_not_enabled'],
    [403, 'Permission denied', 'google_iam_permission_denied'],
    [409, 'The resource already exists', 'google_instance_already_exists'],
  ];
  for (const [status, message, code] of cases) {
    const db = fakeDb();
    await assert.rejects(
      createGoogleCloudVm({ DB: db }, 'au_one', createBody, grantOptions({
        fetchImpl: async () => Response.json({ error: { message } }, { status }),
      })),
      (error) => error.code === code,
    );
    // Registered row remains as failed evidence, never deleted.
    assert.equal(db.instances[0].status, 'failed');
  }
});

test('operation poll updates the registered row when done', async () => {
  const db = fakeDb();
  db.instances.push({
    id: 'tinst_gcp', account_id: 'au_one', name: 'agentsam-vm-2', provider: 'google_cloud',
    provider_resource_id: 'https://www.googleapis.com/compute/v1/projects/proj-one/zones/us-central1-a/instances/agentsam-vm-2',
    status: 'provisioning', metadata_json: '{}',
  });
  const result = await pollGoogleCloudOperation({ DB: db }, 'au_one', {
    project_id: 'proj-one', zone: 'us-central1-a', operation_id: 'operation-123',
    instance_id: 'tinst_gcp',
  }, grantOptions({
    fetchImpl: async (url) => String(url).includes('/operations/')
      ? Response.json({ status: 'DONE' })
      : Response.json({ status: 'RUNNING' }),
  }));
  assert.equal(result.done, true);
  assert.equal(result.instance.provider_state, 'RUNNING');
  assert.equal(db.instances[0].status, 'ready');
  assert.equal(JSON.parse(db.instances[0].metadata_json).attachable, false);
});

test('connect existing VM mints expiring enrollment and returns the command', async () => {
  const db = fakeDb();
  db.instances.push({
    id: 'tinst_gcp', account_id: 'au_one', name: 'agentsam-vm-1', provider: 'google_cloud',
    substrate: 'vm', metadata_json: '{}',
  });
  const result = await connectGoogleCloudVm(
    { DB: db }, 'au_one', { instance_id: 'tinst_gcp' }, grantOptions(),
  );
  assert.match(result.command, /runtime connect --server https:\/\/studio\.example --code agsm-AAAA-BBBB-CCCC/);
  assert.equal(result.enrollment_expires_at, 1_900_000_000);
  await assert.rejects(
    connectGoogleCloudVm({ DB: db }, 'au_two', { instance_id: 'tinst_gcp' }, grantOptions()),
    (error) => error.code === 'google_instance_not_found',
  );
});

test('provision routes require a session', async () => {
  const response = await handleGoogleCloudProvisionRoute(
    new Request('https://studio.example/api/machines/providers/google_cloud/create', { method: 'POST', body: '{}' }),
    { DB: fakeDb() },
    { sessionAccount: async () => null },
  );
  assert.equal(response.status, 401);
});
