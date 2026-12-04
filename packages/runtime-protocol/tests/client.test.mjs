import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntimeClient, runtimeLane, selectRuntimeConnection } from '../src/client.js';

const accountId = 'acct_alpha';
const local = {
  id: 'conn_local', account_id: accountId, name: 'Mac', execution_lane: 'local',
  runtime_adapter: 'test_adapter', transport: 'direct_https', auth_mode: 'connection_token',
  credential_ref: 'vault_ref_local', endpoint_url: 'https://machine.example', is_active: 1,
  is_default: 1, status: 'ready', health_status: 'healthy',
};
const remote = {
  id: 'conn_remote', account_id: accountId, name: 'VM', substrate: 'vm', provider: 'google_cloud',
  runtime_adapter: 'test_adapter', transport: 'direct_https', auth_mode: 'none',
  endpoint_url: 'https://vm.example', is_active: 1, is_default: 1, status: 'ready', health_status: 'healthy',
};

const adapter = {
  ADAPTER_ID: 'test_adapter',
  async execute({ connection, job }) {
    return { ok: true, exit_code: 0, stdout: `${connection.id}:${job.command}`, stderr: '', attempts: [] };
  },
};

test('runtime lanes use explicit registration or substrate, never provider identity', () => {
  assert.equal(runtimeLane(local), 'local');
  assert.equal(runtimeLane(remote), 'remote');
  assert.equal(runtimeLane({ provider: 'cloudflare', substrate: 'container' }), null);
  assert.equal(runtimeLane({ provider: 'anything', substrate: 'sandbox' }), 'sandbox');
});

test('runtime selection uses an account-owned lane default and rejects ambiguous defaults', () => {
  assert.equal(selectRuntimeConnection([local, remote], { accountId, lane: 'local' }).id, 'conn_local');
  assert.equal(selectRuntimeConnection([local, remote], { accountId, lane: 'remote' }).id, 'conn_remote');
  assert.throws(() => selectRuntimeConnection([
    local, { ...local, id: 'conn_local_2', is_default: 1 },
  ], { accountId, lane: 'local' }), { code: 'runtime_default_ambiguous' });
  assert.throws(() => selectRuntimeConnection([
    { ...local, is_default: 0 }, { ...local, id: 'conn_local_2', is_default: 0 },
  ], { accountId, lane: 'local' }), { code: 'runtime_connection_selection_required' });
});

test('runtime selection never substitutes a different connection when the requested id is invalid', () => {
  assert.throws(() => selectRuntimeConnection([local], {
    accountId, lane: 'remote', connectionId: 'conn_local',
  }), { code: 'runtime_connection_not_selectable' });
  assert.throws(() => selectRuntimeConnection([local], {
    accountId: 'acct_bravo', lane: 'local', connectionId: 'conn_local',
  }), { code: 'runtime_connection_account_mismatch' });
});

test('portable runtime client resolves an opaque Vault reference and executes only the selected connection', async () => {
  const calls = [];
  const client = createRuntimeClient({
    connectionStore: async ({ accountId: requestedAccount }) => {
      assert.equal(requestedAccount, accountId);
      return [local, remote];
    },
    credentialResolver: {
      async resolveById(query) {
        calls.push(query);
        assert.equal(query.accountId, accountId);
        assert.equal(query.credentialId, 'vault_ref_local');
        return { value: 'secret-token', source: 'vault' };
      },
    },
    adapters: { test_adapter: adapter },
  });
  const result = await client.execute({ accountId, lane: 'local', job: { command: 'pwd' } });
  assert.equal(result.connection_id, 'conn_local');
  assert.equal(result.stdout, 'conn_local:pwd');
  assert.equal(result.runtime_adapter, 'test_adapter');
  assert.equal(calls.length, 1);
});

test('portable runtime client requires an account Vault credential for credential-backed connections', async () => {
  const client = createRuntimeClient({
    connectionStore: async () => [local],
    credentialResolver: { async resolveById() { return null; }, async resolve() { return null; } },
    adapters: { test_adapter: adapter },
  });
  await assert.rejects(() => client.execute({ accountId, lane: 'local', job: { command: 'pwd' } }), {
    code: 'runtime_credential_missing',
  });
});

test('portable runtime client can run a provider-neutral connection without a Vault token', async () => {
  const client = createRuntimeClient({
    connectionStore: async () => [remote],
    adapters: { test_adapter: adapter },
  });
  const result = await client.execute({ accountId, lane: 'remote', job: { command: 'hostname' } });
  assert.equal(result.connection_id, 'conn_remote');
});

test('runtime client refuses foreign rows from a mis-scoped store', async () => {
  const client = createRuntimeClient({
    connectionStore: async () => [{ ...local, account_id: 'acct_bravo' }],
    adapters: { test_adapter: adapter },
  });
  await assert.rejects(() => client.execute({ accountId, lane: 'local', job: { command: 'pwd' } }), {
    code: 'runtime_connection_account_mismatch',
  });
});

test('OAuth-backed runtime connections resolve the exact provider account and required scope through Vault', async () => {
  const oauthConnection = {
    ...remote,
    id: 'conn_gcp_vm',
    auth_mode: 'oauth2',
    provider_connection_id: 'google_cloud:cloud-admin@example.test',
    oauth_scope: 'https://www.googleapis.com/auth/cloud-platform.read-only',
  };
  let oauthQuery;
  const client = createRuntimeClient({
    connectionStore: async () => [oauthConnection],
    credentialResolver: {
      async resolveOAuth(query) {
        oauthQuery = query;
        return { source: 'oauth', value: 'user-owned-google-access-token' };
      },
    },
    adapters: {
      test_adapter: {
        async execute({ connection, job }) {
          return { ok: true, exit_code: 0, stdout: connection.token + ':' + job.command, stderr: '', attempts: [] };
        },
      },
    },
  });
  const result = await client.execute({ accountId, lane: 'remote', job: { command: 'hostname' } });
  assert.equal(oauthQuery.accountId, accountId);
  assert.equal(oauthQuery.provider, 'google_cloud');
  assert.equal(oauthQuery.connectionId, 'google_cloud:cloud-admin@example.test');
  assert.equal(oauthQuery.scope, 'https://www.googleapis.com/auth/cloud-platform.read-only');
  assert.equal(result.stdout, 'user-owned-google-access-token:hostname');
});

test('OAuth-backed runtime connections fail closed without a selected account provider connection', async () => {
  const oauthConnection = { ...remote, auth_mode: 'oauth2', provider_connection_id: null };
  const client = createRuntimeClient({
    connectionStore: async () => [oauthConnection],
    credentialResolver: { async resolveOAuth() { throw new Error('must not be called'); } },
    adapters: { test_adapter: adapter },
  });
  await assert.rejects(() => client.execute({ accountId, lane: 'remote', job: { command: 'hostname' } }), {
    code: 'runtime_oauth_connection_required',
  });
});
