import assert from 'node:assert/strict';
import test from 'node:test';
import { createRuntimeClient, runtimeLane, selectRuntimeConnection } from '../src/client.js';

const accountId = 'acct_alpha';
const local = {
  id: 'conn_local', account_id: accountId, name: 'Mac', execution_lane: 'local', substrate: 'host',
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
  ], { accountId, lane: 'local' }), { code: 'runtime_connection_ambiguous' });
  assert.throws(() => selectRuntimeConnection([
    { ...local, is_default: 0 }, { ...local, id: 'conn_local_2', is_default: 0 },
  ], { accountId, lane: 'local' }), { code: 'runtime_connection_ambiguous' });
});

test('a sandbox label cannot admit an unisolated host or fall back to its filesystem', async () => {
  const masqueradingHost = { ...local, execution_lane: 'sandbox', substrate: 'host' };
  const sandbox = { ...remote, execution_lane: 'sandbox', substrate: 'container' };
  assert.equal(runtimeLane(masqueradingHost), null);
  assert.throws(() => selectRuntimeConnection([masqueradingHost, sandbox], {
    accountId, lane: 'sandbox', connectionId: masqueradingHost.id,
  }), { code: 'runtime_connection_not_selectable' });
  const client = createRuntimeClient({ connectionStore: async () => [masqueradingHost, sandbox] });
  assert.deepEqual((await client.list({ accountId, lane: 'sandbox' })).map(row => row.id), [sandbox.id]);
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

test('agentsamd adapter sends the Vault-resolved machine token only to the selected runtime endpoint', async () => {
  const { ADAPTERS } = await import('../src/dispatch.js');
  const calls = [];
  const machine = {
    ...local,
    runtime_adapter: 'agentsamd',
    credential_ref: 'usec_machine_runtime',
    auth_mode: 'connection_token',
    endpoint_url: 'https://machine.example',
  };
  const client = createRuntimeClient({
    connectionStore: async () => [machine],
    credentialResolver: {
      async resolveById(query) {
        assert.equal(query.accountId, accountId);
        assert.equal(query.credentialId, 'usec_machine_runtime');
        assert.equal(query.purpose, 'terminal.runtime');
        return { value: 'machine-runtime-secret', source: 'vault' };
      },
    },
    adapters: ADAPTERS,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ exit_code: 0, stdout: 'remote-ok', stderr: '', duration_ms: 1 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
  const result = await client.execute({ accountId, lane: 'local', job: { command: 'pwd' } });
  assert.equal(result.stdout, 'remote-ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://machine.example/v1/exec');
  assert.equal(calls[0].init.headers['X-Agentsamd-Token'], 'machine-runtime-secret');
  assert.equal(calls[0].init.headers.authorization, undefined);
});

test('provider-native container runtimes delegate execution to the selected installed plugin tool', async () => {
  const calls = [];
  const container = {
    id: 'conn_fly_container', account_id: accountId, name: 'Fly app container',
    execution_lane: 'sandbox', substrate: 'container', lifecycle: 'ephemeral', provider: 'fly',
    runtime_adapter: 'provider_native', transport: 'provider_api', auth_mode: 'none',
    plugin_id: 'plg_fly', plugin_installation_id: 'pinst_fly',
    runtime_tools: { 'runtime.exec': 'fly-container.exec', 'filesystem.read': 'fly-container.files.read' },
    is_active: 1, status: 'ready', health_status: 'healthy',
  };
  const client = createRuntimeClient({
    connectionStore: async () => [container],
    pluginToolExecutor: async input => {
      calls.push(input);
      return { ok: true, result: { exit_code: 0, stdout: 'container-runtime-ok', stderr: '' } };
    },
  });
  const result = await client.execute({ accountId, lane: 'sandbox', job: { command: 'pwd', cwd: '/workspace' } });
  assert.equal(result.stdout, 'container-runtime-ok');
  assert.equal(calls[0].accountId, accountId);
  assert.equal(calls[0].pluginId, 'plg_fly');
  assert.equal(calls[0].installationId, 'pinst_fly');
  assert.equal(calls[0].toolKey, 'fly-container.exec');
  assert.equal(calls[0].args.cwd, '/workspace');
});

test('provider-native filesystem operations use the same plugin installation and tool registry', async () => {
  const calls = [];
  const container = {
    id: 'conn_custom_container', account_id: accountId, execution_lane: 'remote', substrate: 'container', lifecycle: 'ephemeral',
    provider: 'custom', runtime_adapter: 'provider_native', transport: 'provider_api', auth_mode: 'none',
    plugin_id: 'plg_custom', plugin_installation_id: 'pinst_custom',
    runtime_tools: { 'filesystem.read': 'custom-container.files.read' },
    is_active: 1, status: 'ready', health_status: 'healthy',
  };
  const client = createRuntimeClient({
    connectionStore: async () => [container],
    pluginToolExecutor: async input => {
      calls.push(input);
      return { ok: true, result: { path: '/app/readme.md', content: 'from plugin filesystem' } };
    },
  });
  const result = await client.invoke({ accountId, lane: 'remote', operation: 'filesystem.read', input: { path: '/app/readme.md' } });
  assert.equal(result.content, 'from plugin filesystem');
  assert.equal(calls[0].toolKey, 'custom-container.files.read');
  assert.equal(calls[0].operation, 'filesystem.read');
});

test('agentsamd adapter exposes authenticated filesystem operations over its existing runtime endpoint', async () => {
  const { ADAPTERS } = await import('../src/dispatch.js');
  const calls = [];
  const machine = {
    ...local,
    runtime_adapter: 'agentsamd',
    credential_ref: 'usec_machine_runtime',
    auth_mode: 'connection_token',
    endpoint_url: 'https://machine.example',
    filesystem_capabilities: { schema: 'agentsam.machine-fs.v1', operations: ['read'] },
  };
  const client = createRuntimeClient({
    connectionStore: async () => [machine],
    credentialResolver: {
      async resolveById() { return { value: 'machine-runtime-secret', source: 'vault' }; },
    },
    adapters: ADAPTERS,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ ok: true, path: '/tmp/project/readme.md', content: 'native fs', sha256: 'abc', bytes: 9 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    },
  });
  const result = await client.invoke({ accountId, lane: 'local', operation: 'filesystem.read', input: { path: 'readme.md', base: '/tmp/project' } });
  assert.equal(result.content, 'native fs');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://machine.example/v1/fs/read?path=readme.md&base=%2Ftmp%2Fproject');
  assert.equal(calls[0].init.headers['X-Agentsamd-Token'], 'machine-runtime-secret');
});

test('runtime adapter overrides extend rather than replace the canonical registry', () => {
  const client = createRuntimeClient({
    connectionStore: async () => [],
    adapters: { test_adapter: adapter },
  });
  assert.deepEqual(new Set(client.listAdapters()), new Set(['agentsamd', 'execos_legacy', 'test_adapter']));
});

test('runtime selection chooses adapters by the requested operation, not product allowlists', async () => {
  const native = {
    ...local,
    runtime_adapter: 'agentsamd',
    filesystem_capabilities: { schema: 'agentsam.machine-fs.v1', operations: ['read'] },
  };
  const execosRemote = { ...remote, runtime_adapter: 'execos_legacy' };
  const client = createRuntimeClient({ connectionStore: async () => [native, execosRemote] });

  const terminalTarget = await client.select({ accountId, lane: 'remote', operation: 'terminal.execute' });
  assert.equal(terminalTarget.id, 'conn_remote');
  assert.equal(terminalTarget.runtime_adapter, 'execos_legacy');

  const filesystemTarget = await client.select({ accountId, lane: 'local', operation: 'filesystem.read' });
  assert.equal(filesystemTarget.id, 'conn_local');

  await assert.rejects(
    client.select({ accountId, connectionId: 'conn_remote', operation: 'filesystem.read' }),
    (error) => error.code === 'runtime_operation_unsupported',
  );
});

test('explicit runtime connection selection can derive its lane without selecting a different connection', async () => {
  const nativeLocal = { ...local, runtime_adapter: 'agentsamd' };
  const client = createRuntimeClient({ connectionStore: async () => [nativeLocal, remote] });
  const selected = await client.select({ accountId, connectionId: 'conn_local', operation: 'terminal.execute' });
  assert.equal(selected.id, 'conn_local');
});

test('explicit probe bypasses stored unreachable health; execution selection stays strict', async () => {
  const down = { ...remote, id: 'conn_down', execution_lane: 'local', substrate: 'host', health_status: 'unreachable', status: 'ready' };
  assert.throws(() => selectRuntimeConnection([down], {
    accountId, lane: 'local', connectionId: 'conn_down',
  }), { code: 'runtime_connection_not_selectable' });
  assert.equal(selectRuntimeConnection([down], {
    accountId, lane: 'local', connectionId: 'conn_down', probe: true,
  }).id, 'conn_down');
  // Probe without an explicit connection never bypasses.
  assert.throws(() => selectRuntimeConnection([down], {
    accountId, lane: 'local', probe: true,
  }), { code: 'runtime_connection_missing' });
  // Disabled stays disabled even for a probe.
  assert.throws(() => selectRuntimeConnection([{ ...down, is_active: 0 }], {
    accountId, lane: 'local', connectionId: 'conn_down', probe: true,
  }), (error) => error.code === 'runtime_connection_not_selectable' && error.reason === 'connection_disabled');

  const probeAdapter = {
    ADAPTER_ID: 'test_adapter',
    supportsOperation: (operation) => operation === 'runtime.verify',
    async invoke() { return { ok: true, result: { execution: { ok: true } } }; },
    async execute() { return { ok: true, exit_code: 0, stdout: '', stderr: '' }; },
  };
  const client = createRuntimeClient({
    connectionStore: async () => [down],
    adapters: { test_adapter: probeAdapter },
  });
  const verified = await client.invoke({
    accountId, lane: 'local', connectionId: 'conn_down', operation: 'runtime.verify', probe: true,
  });
  assert.equal(verified.connection_id, 'conn_down');
  assert.equal(verified.execution.ok, true);
  await assert.rejects(() => client.execute({
    accountId, lane: 'local', connectionId: 'conn_down', job: { command: 'true' },
  }), { code: 'runtime_connection_not_selectable' });
});

test('runtime client preserves retryable, reason and upstream status from dispatch failures', async () => {
  const failing = {
    ADAPTER_ID: 'test_adapter',
    supportsOperation: () => true,
    async invoke() {
      return { ok: false, retryable: true, status: 503, error: { code: 'http_503', message: 'down', reason: 'daemon_error' } };
    },
  };
  const client = createRuntimeClient({
    connectionStore: async () => [{ ...remote, execution_lane: 'local', substrate: 'host' }],
    adapters: { test_adapter: failing },
  });
  await assert.rejects(() => client.invoke({
    accountId, lane: 'local', connectionId: 'conn_remote', operation: 'runtime.verify', probe: true,
  }), (error) => error.code === 'http_503' && error.retryable === true
    && error.reason === 'daemon_error' && error.status === 503 && error.connectionId === 'conn_remote');
});

test('runtime store receives only explicit operation and connection discovery hints', async () => {
  const queries = [];
  const client = createRuntimeClient({ connectionStore: async (query) => { queries.push(query); return [local]; } });
  await client.list({ accountId, lane: 'local', discoverCapabilities: true });
  await client.select({ accountId, lane: 'local', connectionId: local.id });
  await assert.rejects(client.invoke({ accountId, lane: 'local', connectionId: local.id, operation: 'container.list' }), { code: 'runtime_operation_unsupported' });
  assert.deepEqual(queries, [
    { accountId, lane: 'local', discoverCapabilities: true },
    { accountId, lane: 'local', connectionId: local.id, operation: null },
    { accountId, lane: 'local', connectionId: local.id, operation: 'container.list' },
  ]);
});

// Enrollment may only have recorded exec; the authenticated daemon contract
// must be consulted before refusing an otherwise valid exact PTY target.
test('PTY selection and invocation discover the live declaration on the exact enrolled machine', async () => {
  const machine = { ...local, runtime_adapter: 'agentsamd', capabilities_json: '{"exec":true}' };
  const sibling = { ...machine, id: 'conn_sibling', endpoint_url: 'https://sibling.example' };
  const requests = [];
  const client = createRuntimeClient({
    connectionStore: async () => [machine, sibling],
    credentialResolver: { async resolveById(query) {
      assert.equal(query.accountId, accountId);
      assert.equal(query.credentialId, machine.credential_ref);
      return { value: 'test-token' };
    } },
    fetch: async (url, init) => {
      assert.match(String(url), /^https:\/\/machine\.example\//);
      assert.equal(new Headers(init.headers).get('X-Agentsamd-Token'), 'test-token');
      requests.push([init.method, new URL(url).pathname]);
      if (String(url).endsWith('/v1/capabilities')) {
        assert.equal(init.redirect, 'error');
        return Response.json({ schema: 'agentsam.runtime.v1', capabilities: { exec: true, 'pty.sessions': true, 'pty.io': true } });
      }
      return Response.json({ ok: true, session: { id: 'pty_test', state: 'active' } }, { status: 201 });
    },
  });
  const target = { accountId, connectionId: machine.id };
  const selected = await client.select({ ...target, operation: 'terminal.sessions.input' });
  assert.equal(selected.id, machine.id);
  const result = await client.invoke({ ...target, operation: 'terminal.sessions.create', input: { cwd: '/tmp' } });
  assert.equal(result.session.id, 'pty_test');
  assert.deepEqual(requests, [['GET', '/v1/capabilities'], ['GET', '/v1/capabilities'], ['POST', '/v1/pty/sessions']]);
  assert.equal(machine.capabilities_json, '{"exec":true}');
});

test('PTY discovery cannot admit foreign, disabled, wrong-lane or explicitly unsupported machines', async () => {
  const machine = { ...local, runtime_adapter: 'agentsamd', capabilities_json: '{"exec":true}' };
  for (const [row, lane, report, expected, probes] of [
    [{ ...machine, account_id: 'acct_other' }, 'local', null, 'runtime_connection_account_mismatch', 0],
    [{ ...machine, is_active: 0 }, 'local', null, 'runtime_connection_not_selectable', 0],
    [machine, 'remote', null, 'runtime_connection_not_selectable', 0],
    [machine, 'local', { schema: 'agentsam.runtime.v1', capabilities: { 'pty.sessions': false } }, 'runtime_operation_unsupported', 1],
    [machine, 'local', { schema: 'unrecognized', capabilities: { 'pty.sessions': true } }, 'runtime_operation_unsupported', 1],
  ]) {
    let calls = 0;
    const client = createRuntimeClient({
      connectionStore: async () => [row],
      credentialResolver: async () => ({ value: 'test-token' }),
      fetch: async (url, init) => {
        calls++;
        assert.equal(init.method, 'GET');
        assert.match(String(url), /\/v1\/capabilities$/);
        return Response.json(report);
      },
    });
    await assert.rejects(() => client.invoke({ accountId, lane, connectionId: machine.id, operation: 'terminal.sessions.create' }), { code: expected });
    assert.equal(calls, probes);
  }
});
