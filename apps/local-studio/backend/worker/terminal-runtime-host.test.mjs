import assert from 'node:assert/strict';
import test from 'node:test';
import { discoverLiveContainerOperations, discoverLiveFilesystemOperations, classifyRuntimeFailure, classifyRuntimeProbeFailure, createTerminalRuntimeHandlers, invokeRuntimeOperation, listRuntimeConnections, resolveRuntimeAdapterForConnection, runtimeErrorEnvelope, runtimeToolsFromPluginMappings } from './terminal-runtime-host.js';
import { mintVaultMasterKeyV1 } from '@inneranimalmedia/agentsam-vault';

const ACCOUNT = 'acct_owner';

test('runtime adapter identity is preserved and legacy inference is explicit', () => {
  assert.equal(resolveRuntimeAdapterForConnection({ runtime_adapter: 'docker_engine' }, 'install_docker'), 'docker_engine');
  assert.equal(resolveRuntimeAdapterForConnection({ runtime_adapter: 'cloudflare_sandbox' }, 'install_cf'), 'cloudflare_sandbox');
  assert.equal(resolveRuntimeAdapterForConnection({ runtime_adapter: 'fly_machine_runtime' }, 'install_fly'), 'fly_machine_runtime');
  assert.equal(resolveRuntimeAdapterForConnection({ runtime_adapter: 'agentsamd' }, 'install_cloud_host'), 'agentsamd');
  assert.equal(resolveRuntimeAdapterForConnection({ transport: 'container' }, ''), 'provider_native');
  assert.equal(resolveRuntimeAdapterForConnection({ provider: 'agentsam' }, ''), 'agentsamd');
  assert.equal(resolveRuntimeAdapterForConnection({}, 'legacy_plugin_install'), 'provider_native');
});

test('provider runtime mappings expose registered operations, including provider compatibility operations', () => {
  const available = new Set(['provider.run', 'provider.create', 'provider.terminal', 'provider.files', 'provider.unavailable']);
  const pluginRuntime = { resolveTool: (toolKey) => available.has(toolKey) ? { tool_key: toolKey } : null };
  const tools = runtimeToolsFromPluginMappings([
    { tool_key: 'provider.run', capability_key: 'container.execute', operations_json: '["runtime.exec","container.exec","not-an-operation"]' },
    { tool_key: 'provider.create', capability_key: 'container.create', operations_json: '["container.create"]' },
    { tool_key: 'provider.terminal', capability_key: 'terminal.manage', operations_json: '["terminal.sessions.create","terminal.sessions.close"]' },
    { tool_key: 'provider.files', capability_key: 'filesystem.read', operations_json: '["filesystem.read","not-an-operation"]' },
    { tool_key: 'provider.unavailable', capability_key: 'terminal.execute', operations_json: null },
  ], pluginRuntime);
  assert.deepEqual(tools, {
    'runtime.exec': 'provider.run',
    'container.exec': 'provider.run',
    'container.create': 'provider.create',
    'terminal.sessions.create': 'provider.terminal',
    'terminal.sessions.close': 'provider.terminal',
    'filesystem.read': 'provider.files',
  });
});
const connection = {
  id: 'conn_local', account_id: ACCOUNT, name: 'Selected Mac', runtime_adapter: 'agentsamd',
  transport: 'direct_https', auth_mode: 'none', endpoint_url: 'https://machine.example',
  credential_ref: null, access_credential_ref: null, is_active: 1, is_default: 1,
  priority: 10, health_status: 'healthy', provider_metadata_json: '{"execution_lane":"local"}',
  instance_id: 'instance_local', provider: 'local', substrate: 'host',
  provider_product: 'agentsamd', lifecycle: 'persistent', status: 'ready',
  hostname: 'machine', platform: 'darwin', arch: 'arm64', capabilities_json: '{"exec":true,"pty.sessions":true,"pty.io":true}', last_seen_at: 1,
};

function makeEnv({ connections = [connection], fetchImpl = null, bridgeKey = null, storagePrefix = 'terminal-outputs/', retentionDays = '3', provider = null,
  accountPolicy = { account_id: ACCOUNT, approval_mode: 'auto', terminal_enabled: 1, network_enabled: 1, mcp_enabled: 1, max_tool_risk: 'high' } } = {}) {
  const jobs = new Map();
  const objects = new Map();
  const calls = [];
  const masterKey = mintVaultMasterKeyV1();
  const storageBucket = {
    async put(key, value) { objects.set(key, new Uint8Array(value)); },
    async get(key) {
      const value = objects.get(key);
      return value == null ? null : { size: value.byteLength, async arrayBuffer() { return value.slice().buffer; } };
    },
  };
  const DB = {
    async batch(statements) { return Promise.all(statements.map((statement) => statement.run())); },
    prepare(sql) {
      return {
        async all() { return { results: [] }; },
        bind(...args) {
          return {
            async all() {
              if (sql.includes('FROM terminal_instances i JOIN terminal_connections c')) {
                // listMachines binds (now, now, accountId): the credential
                // subqueries consume the first two placeholders, the account
                // scope is last. Model the real bind order, not args[0].
                const accountId = args.at(-1);
                calls.push({ kind: 'machine_list', accountId });
                return { results: connections.filter((row) => row.account_id === accountId).map((row) => ({
                  ...row,
                  connection_id: row.id,
                  connection_name: row.name,
                  instance_id: row.instance_id,
                  instance_name: row.instance_name || row.name,
                  metadata_json: row.metadata_json || row.instance_metadata_json || '{}',
                })) };
              }
              if (sql.includes('FROM terminal_connections c')) {
                calls.push({ kind: 'list', accountId: args[0] });
                return { results: connections.filter((row) => row.account_id === args[0]).map((row) => ({
                  ...row,
                  metadata_json: row.metadata_json || row.provider_metadata_json || '{}',
                  instance_metadata_json: row.instance_metadata_json || '{}',
                })) };
              }
              if (provider && sql.includes('SELECT t.tool_key, t.plugin_id')) return { results: [{
                tool_key: provider.tool.tool_key, operations_json: '["runtime.exec"]',
              }] };
              if (provider && sql.includes('SELECT t.*, p.transport')) return { results: [provider.tool] };
              if (provider && sql.includes('FROM agentsam_plugin_installations i JOIN agentsam_plugins p')) {
                return { results: [provider.installation] };
              }
              if (sql.includes('FROM user_secrets')) return { results: [] };
              return { results: [] };
            },
            async first() {
              if (sql.includes('FROM terminal_connections WHERE account_id=? AND id=?')) {
                const row = connections.find((item) => item.account_id === args[0] && item.id === args[1]);
                return row ? { ...row } : null;
              }
              if (sql.includes('WHERE c.account_id = ? AND c.id = ?')) {
                const row = connections.find((item) => item.account_id === args[0] && item.id === args[1]);
                return row ? { ...row } : null;
              }
              if (sql.includes('FROM agentsam_account_policy')) return args[0] === ACCOUNT ? accountPolicy : null;
              if (sql.includes('FROM terminal_jobs') && sql.includes('JOIN terminal_connections')) {
                const row = jobs.get(args[0]);
                const machine = row && connections.find((candidate) => candidate.id === row.connection_id && candidate.account_id === row.account_id);
                return row && row.account_id === args[1] && machine
                  ? { ...machine, connection_id: row.connection_id, metadata_json: machine.provider_metadata_json }
                  : null;
              }
              if (sql.includes('FROM terminal_jobs')) {
                const row = jobs.get(args[0]);
                return row && row.account_id === args[1] ? { ...row } : null;
              }
              if (provider && sql.includes('FROM agentsam_plugin_installations i')
                  && args[0] === provider.installation.installation_id && args[1] === ACCOUNT
                  && args[2] === provider.installation.id) {
                return { id: args[0], plugin_id: args[2], enabled: 1, setup_status: 'connected' };
              }
              if (sql.includes('FROM user_secrets')) return null;
              return null;
            },
            async run() {
              if (sql.includes('UPDATE terminal_connections') && sql.includes('health_status = ?')) {
                const [healthStatus, healthCheckedAt, healthError, updatedAt, accountId, connectionId] = args;
                const row = connections.find((item) => item.account_id === accountId && item.id === connectionId);
                if (row) Object.assign(row, {
                  health_status: healthStatus, health_checked_at: healthCheckedAt,
                  health_error: healthError, updated_at: updatedAt,
                });
                calls.push({ kind: 'probe_failure_update', accountId, connectionId, healthStatus, healthError, changes: row ? 1 : 0 });
                return { success: true, meta: { changes: row ? 1 : 0 } };
              }
              if (sql.includes('UPDATE terminal_connections') && sql.includes('SET health_status')) {
                const [healthCheckedAt, updatedAt, accountId, connectionId] = args;
                const row = connections.find((item) => item.account_id === accountId && item.id === connectionId
                  && Number(item.is_active) === 1);
                if (row) Object.assign(row, {
                  health_status: 'healthy', health_checked_at: healthCheckedAt,
                  health_error: null, updated_at: updatedAt,
                });
                calls.push({ kind: 'health_update', accountId, connectionId, changes: row ? 1 : 0 });
                return { success: true, meta: { changes: row ? 1 : 0 } };
              }
              if (sql.includes('INSERT INTO terminal_jobs')) {
                const [id, account_id, instance_id, connection_id, tool_call_id, cwd, timeout_ms,
                  idempotency_key, created_at, started_at, updated_at] = args;
                jobs.set(id, { id, account_id, instance_id, connection_id, tool_call_id, cwd, timeout_ms,
                  idempotency_key, status: 'running', created_at, started_at, updated_at });
              } else if (sql.includes('UPDATE terminal_jobs') && sql.includes('output_artifact_ref = ?') && sql.includes('runtime_run_id = ?')) {
                const [exit_code, failure_code, output_artifact_ref, runtime_run_id, finished_at, updated_at, id, account_id] = args;
                const row = jobs.get(id);
                if (row && row.account_id === account_id) Object.assign(row, {
                  status: sql.includes("status = 'failed'") ? 'failed' : 'completed', exit_code, failure_code, output_artifact_ref, runtime_run_id, finished_at, updated_at,
                });
              } else if (sql.includes('UPDATE terminal_jobs') && sql.includes("status = 'failed'")) {
                const [failure_code, finished_at, updated_at, id, account_id] = args;
                const row = jobs.get(id);
                if (row && row.account_id === account_id) Object.assign(row, { status: 'failed', failure_code, finished_at, updated_at });
              }
              return { success: true, meta: { changes: 1 } };
            },
          };
        },
      };
    },
  };
  const env = {
    DB,
    VAULT_MASTER_KEY: masterKey,
    TERMINAL_OUTPUT_STORAGE_PREFIX: storagePrefix,
    TERMINAL_OUTPUT_RETENTION_DAYS: retentionDays,
    ...(bridgeKey ? { AGENTSAM_BRIDGE_KEY: bridgeKey } : {}),
    ARTIFACTS: storageBucket,
    RUNTIME_FETCH: fetchImpl || (async (url, init) => {
      calls.push({ kind: 'execute', url, init });
      return new Response(JSON.stringify({ exit_code: 0, stdout: 'machine-output', stderr: '', duration_ms: 12 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }),
  };
  return { env, jobs, objects, calls, storageBucket };
}

test('successful PTY session verification persists health on the selected account-owned AgentSam connection', async () => {
  const machine = { ...connection, health_status: 'unknown', health_checked_at: null };
  const fetchCalls = [];
  const state = makeEnv({
    connections: [machine],
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, init });
      return Response.json({ sessions: [] });
    },
  });
  const result = await invokeRuntimeOperation(state.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'terminal.sessions.list', input: {},
  });
  assert.equal(result.connection_id, machine.id);
  assert.equal(result.runtime_adapter, 'agentsamd');
  assert.equal(fetchCalls.length, 1);
  assert.match(fetchCalls[0].url, /\/v1\/pty\/sessions$/);
  assert.equal(machine.health_status, 'healthy', JSON.stringify({ result, updates: state.calls.filter(call => call.kind === 'health_update') }));
  assert.ok(machine.health_checked_at > 0);
  assert.deepEqual(state.calls.filter(call => call.kind === 'health_update').map(call => ({
    accountId: call.accountId, connectionId: call.connectionId, changes: call.changes,
  })), [{ accountId: ACCOUNT, connectionId: machine.id, changes: 1 }]);
});

test('failed PTY session verification does not mark a machine healthy', async () => {
  const machine = { ...connection, health_status: 'unknown', health_checked_at: null };
  const state = makeEnv({
    connections: [machine],
    fetchImpl: async () => new Response(JSON.stringify({ error: { code: 'machine_unreachable' } }), { status: 503 }),
  });
  await assert.rejects(() => invokeRuntimeOperation(state.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'terminal.sessions.list', input: {},
  }), (error) => {
    assert.equal(error.reason, 'daemon_error');
    assert.equal(error.retryable, true);
    assert.equal(error.upstream_status, 503);
    assert.equal(error.connectionId, machine.id);
    return true;
  });
  // A daemon that answered 503 is degraded evidence, persisted with the check
  // time; it is never marked healthy.
  assert.equal(machine.health_status, 'degraded');
  assert.ok(machine.health_checked_at > 0);
  assert.equal(machine.health_error, 'daemon_error');
  assert.equal(state.calls.some(call => call.kind === 'health_update'), false);
});

const entry = (tool, args = {}, accountId = ACCOUNT) => ({
  tool: { handler_config: { execution_lane: 'local' } },
  args,
  context: { accountId },
  ...tool,
});

test('terminal output writes through the existing ARTIFACTS binding without a bucket-registry lookup', async () => {
  const state = makeEnv();
  const handlers = createTerminalRuntimeHandlers(state.env);
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  const key = `terminal-outputs/v1/${ACCOUNT}/${result.job_id}/output.bin.enc`;
  assert.equal(state.objects.has(key), true);
  assert.equal(typeof state.env.ARTIFACTS.put, 'function');
  assert.equal(state.calls.some((call) => call.kind === 'storage_resource'), false);
});

test('terminal execution runs without the ARTIFACTS binding and reports persistence separately', async () => {
  const state = makeEnv();
  delete state.env.ARTIFACTS;
  const handlers = createTerminalRuntimeHandlers(state.env);
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(result.exit_code, 0);
  assert.equal(result.stdout, 'machine-output');
  assert.equal(result.output_available, false);
  assert.equal(result.output_warning, 'terminal_artifact_storage_unavailable');
  assert.equal(state.calls.filter((call) => call.kind === 'execute').length, 1);
  const job = state.jobs.get(result.job_id);
  assert.equal(job.status, 'completed');
  assert.equal(job.output_artifact_ref, null);
  assert.equal(state.objects.size, 0);
  // Nothing was persisted, so there is nothing durable to read; the job says so truthfully.
  const output = await handlers['terminal.output.get']({ args: { job_id: result.job_id }, context: { accountId: ACCOUNT } });
  assert.equal(output.output_available, false);
});

test('terminal execution needs no output-storage configuration at all: no bucket, no prefix, no retention setting', async () => {
  const state = makeEnv();
  delete state.env.ARTIFACTS;
  delete state.env.TERMINAL_OUTPUT_STORAGE_PREFIX;
  delete state.env.TERMINAL_OUTPUT_RETENTION_DAYS;
  const handlers = createTerminalRuntimeHandlers(state.env);
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(result.exit_code, 0);
  assert.equal(result.stdout, 'machine-output');
  assert.equal(result.output_available, false);
  assert.equal(result.output_warning, 'terminal_artifact_storage_unavailable');
  assert.equal(state.calls.filter((call) => call.kind === 'execute').length, 1);
});

test('a bucket with invalid output-storage configuration still refuses rather than writing to an unvalidated key', async () => {
  const state = makeEnv();
  state.env.TERMINAL_OUTPUT_STORAGE_PREFIX = '../escape/';
  const handlers = createTerminalRuntimeHandlers(state.env);
  await assert.rejects(() => handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' },
    context: { accountId: ACCOUNT },
  }), { code: 'terminal_output_storage_config_invalid' });
  assert.equal(state.calls.some((call) => call.kind === 'execute'), false);
});

test('terminal execution authorization still fails closed without the ARTIFACTS binding', async () => {
  const state = makeEnv();
  delete state.env.ARTIFACTS;
  const handlers = createTerminalRuntimeHandlers(state.env);
  await assert.rejects(() => handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' },
    context: {},
  }));
  assert.equal(state.calls.some((call) => call.kind === 'execute'), false);
});

test('terminal execution uses the account-selected connection and persists a scoped output artifact', async () => {
  const state = makeEnv();
  const handlers = createTerminalRuntimeHandlers(state.env);
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(result.connection_id, 'conn_local');
  assert.equal(result.exit_code, 0);
  assert.equal(result.stdout, 'machine-output');
  assert.equal(result.stdout_truncated, false);
  assert.equal(result.output_available, true);
  assert.equal('output_ref' in result, false);
  assert.match(result.job_id, /^tjob_/);
  const expectedRef = `terminal-outputs/v1/${ACCOUNT}/${result.job_id}/output.bin.enc`;
  const job = state.jobs.get(result.job_id);
  assert.equal(job.status, 'completed');
  assert.equal(job.connection_id, 'conn_local');
  assert.equal(job.instance_id, 'instance_local');
  assert.equal(job.output_artifact_ref, expectedRef);
  const objectKey = `terminal-outputs/v1/${ACCOUNT}/${result.job_id}/output.bin.enc`;
  assert.equal(state.objects.has(objectKey), true);
  assert.equal(Buffer.from(state.objects.get(objectKey)).includes(Buffer.from('machine-output')), false);
  const request = state.calls.find((call) => call.kind === 'execute');
  assert.equal(request.url, 'https://machine.example/v1/exec');
  assert.deepEqual(JSON.parse(request.init.body).args, ['-c', 'pwd']);
});

test('platform bridge connections resolve only the registered Worker bridge secret', async () => {
  const remote = {
    ...connection,
    id: 'conn_remote',
    name: 'IAM Tunnel',
    runtime_adapter: 'execos_legacy',
    auth_mode: 'platform_bridge',
    credential_ref: 'AGENTSAM_BRIDGE_KEY',
    endpoint_url: 'https://terminal.example',
    provider: 'google_cloud',
    substrate: 'vm',
    provider_metadata_json: '{}',
  };
  const state = makeEnv({ connections: [remote], bridgeKey: 'bridge-test-secret' });
  const handlers = createTerminalRuntimeHandlers(state.env);
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'remote' } },
    args: { command: 'hostname' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(result.connection_id, 'conn_remote');
  const request = state.calls.find((call) => call.kind === 'execute');
  assert.equal(request.url, 'https://terminal.example/run');
  assert.equal(request.init.headers['X-ExecOS-Key'], 'bridge-test-secret');
});

test('platform bridge connections fail closed when the registered Worker secret is unavailable or mismatched', async () => {
  const remote = {
    ...connection, id: 'conn_remote', runtime_adapter: 'execos_legacy', provider_metadata_json: '{"execution_lane":"remote"}',
    auth_mode: 'platform_bridge', credential_ref: 'AGENTSAM_BRIDGE_KEY', substrate: 'vm',
  };
  const missing = makeEnv({ connections: [remote] });
  const missingHandlers = createTerminalRuntimeHandlers(missing.env);
  await assert.rejects(() => missingHandlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'remote' } },
    args: { command: 'hostname' }, context: { accountId: ACCOUNT },
  }), { code: 'runtime_platform_bridge_credential_missing' });

  const mismatched = makeEnv({ connections: [{ ...remote, credential_ref: 'UNTRUSTED_ENV_NAME' }], bridgeKey: 'bridge-test-secret' });
  const mismatchedHandlers = createTerminalRuntimeHandlers(mismatched.env);
  await assert.rejects(() => mismatchedHandlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'remote' } },
    args: { command: 'hostname' }, context: { accountId: ACCOUNT },
  }), { code: 'runtime_platform_bridge_credential_invalid' });
});

test('terminal output retrieval is account-scoped and reads only the job-specific artifact key', async () => {
  const state = makeEnv();
  const handlers = createTerminalRuntimeHandlers(state.env);
  const executed = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'whoami' },
    context: { accountId: ACCOUNT },
  });
  const output = await handlers['terminal.output.get']({
    args: { job_id: executed.job_id }, context: { accountId: ACCOUNT },
  });
  assert.equal(output.output_available, true);
  assert.equal(output.stream, 'stdout');
  assert.equal(output.text, 'machine-output');
  assert.equal(output.has_more, false);
  await assert.rejects(() => handlers['terminal.output.get']({
    args: { job_id: executed.job_id }, context: { accountId: 'acct_other' },
  }), { code: 'terminal_job_not_found' });
});

test('terminal output is encrypted in the existing ARTIFACTS bucket and can be retrieved in bounded pages', async () => {
  const longOutput = 'x'.repeat(22000);
  const state = makeEnv({ fetchImpl: async () => new Response(JSON.stringify({
    exit_code: 0, stdout: longOutput, stderr: 'warning-output', duration_ms: 12,
  }), { status: 200, headers: { 'content-type': 'application/json' } }) });
  const handlers = createTerminalRuntimeHandlers(state.env);
  const executed = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'generate-test-output' }, context: { accountId: ACCOUNT },
  });
  assert.equal(executed.stdout.length, 4000);
  assert.equal(executed.stdout_truncated, true);
  assert.equal(executed.output_available, true);

  const first = await handlers['terminal.output.get']({
    args: { job_id: executed.job_id, stream: 'stdout', offset: 0, limit: 8000 },
    context: { accountId: ACCOUNT },
  });
  assert.equal(first.text.length, 8000);
  assert.equal(first.next_offset, 8000);
  assert.equal(first.has_more, true);

  const second = await handlers['terminal.output.get']({
    args: { job_id: executed.job_id, stream: 'stdout', offset: first.next_offset, limit: 8000 },
    context: { accountId: ACCOUNT },
  });
  assert.equal(second.text.length, 8000);
  assert.equal(second.next_offset, 16000);
  assert.equal(second.has_more, true);

  const final = await handlers['terminal.output.get']({
    args: { job_id: executed.job_id, stream: 'stdout', offset: second.next_offset, limit: 16000 },
    context: { accountId: ACCOUNT },
  });
  assert.equal(final.text.length, 6000);
  assert.equal(final.has_more, false);
});

test('legacy terminal output references remain unavailable without the removed bucket binding', async () => {
  const state = makeEnv();
  const handlers = createTerminalRuntimeHandlers(state.env);
  const executed = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'pwd' }, context: { accountId: ACCOUNT },
  });
  state.jobs.get(executed.job_id).output_artifact_ref =
    'r2://legacy-bucket/terminal-jobs/v1/' + ACCOUNT + '/' + executed.job_id + '/output.json';
  const result = await handlers['terminal.output.get']({
    args: { job_id: executed.job_id }, context: { accountId: ACCOUNT },
  });
  assert.equal(result.output_available, false);
  assert.equal(result.output_legacy, true);
  assert.equal('account_id' in result, false);
});

test('terminal execution requires a real selected connection and never silently substitutes a machine', async () => {
  const noRemote = makeEnv();
  const handlers = createTerminalRuntimeHandlers(noRemote.env);
  await assert.rejects(() => handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'remote' } },
    args: { command: 'hostname' }, context: { accountId: ACCOUNT },
  }), { code: 'runtime_connection_missing' });
  assert.equal(noRemote.jobs.size, 0);

  const ambiguous = makeEnv({ connections: [connection, { ...connection, id: 'conn_local_2', is_default: 1 }] });
  const ambiguousHandlers = createTerminalRuntimeHandlers(ambiguous.env);
  await assert.rejects(() => ambiguousHandlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'hostname' }, context: { accountId: ACCOUNT },
  }), { code: 'runtime_connection_ambiguous' });
  assert.equal(ambiguous.jobs.size, 0);
});

test('credential-backed terminal connections fail closed when their account Vault reference is missing', async () => {
  const state = makeEnv({ connections: [{ ...connection, auth_mode: 'connection_token', credential_ref: 'vault_missing' }] });
  const handlers = createTerminalRuntimeHandlers(state.env);
  await assert.rejects(() => handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { command: 'hostname' }, context: { accountId: ACCOUNT },
  }), { code: 'runtime_credential_missing' });
  assert.equal(state.jobs.size, 1);
  const job = [...state.jobs.values()][0];
  assert.equal(job.status, 'failed');
  assert.equal(job.failure_code, 'runtime_credential_missing');
});


test('AgentSam RC lists all account-owned runtime adapters; management is behavior-gated, not name-gated', async () => {
  const legacy = { ...connection, id: 'conn_legacy', name: 'Legacy ExecOS', runtime_adapter: 'execos_legacy' };
  const state = makeEnv({ connections: [connection, legacy] });
  const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  const machines = await handlers['terminal.machine.list']({ context: { accountId: ACCOUNT } });
  assert.equal(machines.length, 1);
  assert.equal(machines[0].instanceId, connection.instance_id);
  assert.equal(machines[0].connectionId, connection.id);
  assert.deepEqual(new Set(machines[0].connections.map((route) => route.connectionId)), new Set(['conn_local', 'conn_legacy']));
  assert.equal(machines[0].connectionStatus, machines[0].connections.find((route) => route.connectionId === connection.id).connectionStatus);
  // Rename is an account-record operation: an ExecOS connection is a real
  // daemon connection and is manageable like any other owned connection.
  const updated = await handlers['terminal.machine.update']({
    args: { connection_id: 'conn_legacy', name: 'Legacy ExecOS renamed' }, context: { accountId: ACCOUNT },
  });
  assert.equal(updated.connectionId, 'conn_legacy');
  // Credential rotation stays scoped to credential-bearing daemon
  // connections; ExecOS holds no pairing credential to rotate.
  await assert.rejects(
    handlers['terminal.machine.rotate']({ args: { connection_id: 'conn_legacy' }, context: { accountId: ACCOUNT } }),
    { code: 'machine_capability_unavailable' },
  );
});

test('AgentSam RC reuses canonical terminal.execute across adapters that implement the operation', async () => {
  const state = makeEnv();
  const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  assert.equal(handlers['terminal.machine.execute'], undefined);
  assert.equal(handlers['terminal.machine.operation'], undefined);
  assert.equal(handlers['terminal.machine.output.get'], undefined);
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { connection_id: 'conn_local', command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(result.connection_id, 'conn_local');
  assert.equal(result.exit_code, 0);
  assert.equal(state.jobs.get(result.job_id).connection_id, 'conn_local');

  const legacy = { ...connection, id: 'conn_legacy', runtime_adapter: 'execos_legacy' };
  const legacyState = makeEnv({ connections: [legacy] });
  const legacyHandlers = createTerminalRuntimeHandlers(legacyState.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  const legacyResult = await legacyHandlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { connection_id: 'conn_legacy', command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(legacyResult.connection_id, 'conn_legacy');
  assert.equal(legacyResult.runtime_adapter, 'execos_legacy');
  assert.equal(legacyResult.exit_code, 0);
  assert.equal(legacyState.jobs.get(legacyResult.job_id).connection_id, 'conn_legacy');
});

test('retired relay connections cannot execute or substitute a different machine', async () => {
  const relayConnection = {
    ...connection,
    transport: 'cloudflare_relay',
    endpoint_url: null,
    credential_ref: 'user_secret_local_runtime_token',
    health_status: 'healthy',
  };
  const state = makeEnv({ connections: [relayConnection] });
  const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  await assert.rejects(handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { connection_id: 'conn_local', command: 'pwd' },
    context: { accountId: ACCOUNT },
  }), { code: 'runtime_connection_not_selectable' });
  assert.equal(state.jobs.size, 0);
  assert.equal(state.calls.filter(call => call.kind === 'execute').length, 0);
});

test('AgentSam RC reuses terminal.output.get and excludes legacy jobs', async () => {
  const state = makeEnv();
  const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  const executed = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { connection_id: 'conn_local', command: 'pwd' },
    context: { accountId: ACCOUNT },
  });
  const output = await handlers['terminal.output.get']({
    args: { job_id: executed.job_id, stream: 'stdout' },
    context: { accountId: ACCOUNT },
  });
  assert.equal(output.id, executed.job_id);
  assert.equal(output.output_available, true);

  const legacy = { ...connection, runtime_adapter: 'execos_legacy' };
  const legacyState = makeEnv({ connections: [legacy] });
  legacyState.jobs.set('tjob_legacy_0001', {
    id: 'tjob_legacy_0001', account_id: ACCOUNT, connection_id: 'conn_local', output_artifact_ref: null,
  });
  const legacyHandlers = createTerminalRuntimeHandlers(legacyState.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  await assert.rejects(
    legacyHandlers['terminal.output.get']({ args: { job_id: 'tjob_legacy_0001' }, context: { accountId: ACCOUNT } }),
    { code: 'terminal_job_not_found' },
  );
});

test('RC terminal execution reuses the pre-authorized terminal_jobs row', async () => {
  const state = makeEnv();
  const jobId = 'tjob_preapproved';
  state.jobs.set(jobId, {
    id: jobId, account_id: ACCOUNT, instance_id: connection.instance_id,
    connection_id: connection.id, tool_call_id: 'atcl_preapproved', status: 'running',
    cwd: '/tmp/agentsam-sdk', timeout_ms: 20000, idempotency_key: 'atcl_preapproved',
  });
  const handlers = createTerminalRuntimeHandlers(state.env, {
    accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true,
  });
  const result = await handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { connection_id: connection.id, command: 'pwd', cwd: '/tmp/agentsam-sdk' },
    context: { accountId: ACCOUNT, toolCallId: 'atcl_preapproved', terminalJobId: jobId },
  });
  assert.equal(result.job_id, jobId);
  assert.equal(state.jobs.size, 1, 'the approved job is reused rather than inserting a second row');
  assert.equal(state.jobs.get(jobId).status, 'completed');
  assert.equal(state.calls.filter((call) => call.kind === 'execute').length, 1);
});

test('RC terminal execution rejects a pre-authorized job bound to another connection', async () => {
  const other = { ...connection, id: 'conn_other', instance_id: 'instance_other' };
  const state = makeEnv({ connections: [connection, other] });
  const jobId = 'tjob_wrong_connection';
  state.jobs.set(jobId, {
    id: jobId, account_id: ACCOUNT, instance_id: other.instance_id,
    connection_id: other.id, tool_call_id: 'atcl_preapproved', status: 'running',
  });
  const handlers = createTerminalRuntimeHandlers(state.env, {
    accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true,
  });
  await assert.rejects(() => handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: 'local' } },
    args: { connection_id: connection.id, command: 'pwd' },
    context: { accountId: ACCOUNT, toolCallId: 'atcl_preapproved', terminalJobId: jobId },
  }), { code: 'terminal_job_not_claimed' });
  assert.equal(state.calls.filter((call) => call.kind === 'execute').length, 0);
});

test('RC routes each lane to its account-owned target and binds the sandbox resource', async () => {
  const vm = {
    ...connection, id: 'conn_development_vm', instance_id: 'instance_vm', substrate: 'vm', endpoint_url: 'https://vm.example',
    provider_metadata_json: '{"execution_lane":"remote"}',
  };
  const sandbox = {
    ...connection, id: 'conn_experiment', instance_id: 'instance_sandbox', substrate: 'container', provider: 'fixture',
    provider_resource_id: 'sandbox-example', runtime_adapter: 'provider_native', transport: 'provider_api',
    endpoint_url: null,
    provider_metadata_json: '{"execution_lane":"sandbox","plugin_id":"plg_fixture","plugin_installation_id":"pinst_fixture"}',
  };
  const provider = {
    installation: {
      id: 'plg_fixture', plugin_key: 'fixture', installation_id: 'pinst_fixture',
      installation_key: 'default', account_id: ACCOUNT, setup_status: 'connected', is_enabled: 1,
    },
    tool: {
      tool_key: 'fixture.sandbox.exec', plugin_key: 'fixture', plugin_id: 'plg_fixture',
      handler_type: 'mcp', plugin_transport: 'remote_jsonrpc', handler_key: 'exec', is_active: 1,
      risk_level: 'high', connector_access_class: 'write',
      input_schema: '{"type":"object","properties":{"sandbox_id":{"type":"string"},"command":{"type":"string"},"cwd":{"type":"string"},"timeout_ms":{"type":"number"},"env":{"type":"object"}}}',
      handler_config: '{"server_url":"https://sandbox-provider.example/mcp"}',
    },
  };
  const calls = [];
  const state = makeEnv({
    connections: [connection, vm, sandbox], provider,
    fetchImpl: async (url, init) => {
      calls.push({ url, body: JSON.parse(init.body) });
      if (url === 'https://sandbox-provider.example/mcp') {
        return Response.json({ result: { structuredContent: { exit_code: 0, stdout: 'sandbox stdout' } } });
      }
      return Response.json({ exit_code: 0, stdout: 'daemon stdout' });
    },
  });
  const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  const run = (lane, id) => handlers['terminal.execute']({
    tool: { handler_config: { execution_lane: lane } },
    args: { connection_id: id, command: 'pwd', sandbox_id: 'ignored-caller-supplied-id' },
    context: { accountId: ACCOUNT },
  });
  const listed = await handlers['terminal.machine.list']({ context: { accountId: ACCOUNT } });
  assert.deepEqual(new Set(listed.map((item) => item.connectionId)), new Set([connection.id, vm.id, sandbox.id]));
  assert.equal((await run('local', connection.id)).connection_id, connection.id);
  assert.equal((await run('remote', vm.id)).connection_id, vm.id);
  const result = await run('sandbox', sandbox.id);
  assert.equal(result.connection_id, sandbox.id);
  assert.equal(result.stdout, 'sandbox stdout');
  assert.deepEqual(calls.map((call) => call.url), [
    'https://machine.example/v1/exec', 'https://vm.example/v1/exec', 'https://sandbox-provider.example/mcp',
  ]);
  assert.equal(calls.at(-1).body.params.arguments.sandbox_id, 'sandbox-example');
  const output = await handlers['terminal.output.get']({ args: { job_id: result.job_id }, context: { accountId: ACCOUNT } });
  assert.match(JSON.stringify(output), /sandbox stdout/);
  await assert.rejects(run('sandbox', connection.id), { code: 'runtime_connection_not_selectable' });
  assert.equal(calls.length, 3);
});

test('sandbox Files discovery probes its selected daemon and leaves an exec-only adapter unlisted', async () => {
  const daemon = {
    ...connection, id: 'conn_daemon_sandbox', substrate: 'sandbox',
    provider_metadata_json: '{"execution_lane":"sandbox","capabilities":{"exec":true}}',
  };
  const legacy = { ...daemon, id: 'conn_legacy_sandbox', runtime_adapter: 'execos_legacy' };
  const wrongOwner = { ...daemon, id: 'conn_foreign', account_id: 'other_account' };
  const bareHost = { ...daemon, id: 'conn_bare_host', substrate: 'host' };
  const calls = [];
  const { env } = makeEnv({
    connections: [daemon, legacy, wrongOwner, bareHost],
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.redirect, 'error');
      return Response.json({
        schema: 'agentsam.machine-fs.v1',
        operations: ['list', 'read', 'write', 'unexpected', 'terminal.exec'],
      });
    },
  });
  const rows = await listRuntimeConnections(env, ACCOUNT, 'sandbox');
  assert.deepEqual(calls, ['https://machine.example/v1/fs/capabilities']);
  assert.deepEqual(rows.find(row => row.id === daemon.id).operations, [
    'filesystem.list', 'filesystem.read', 'filesystem.write', 'filesystem.preview',
  ]);
  assert.deepEqual(rows.find(row => row.id === legacy.id).operations, []);
  assert.equal(rows.some(row => row.id === wrongOwner.id || row.id === bareHost.id), false);
});

test('a daemon 401 on a connection_token machine is persisted as degraded credential drift with the exact re-pair command', async () => {
  const writes = [];
  const env = { DB: { prepare(sql) { return { bind(...args) { return { async run() { writes.push({ sql, args }); return { meta: { changes: 1 } }; } }; } }; } } };
  const machine = { id: 'conn_drift', runtime_adapter: 'agentsamd', auth_mode: 'connection_token' };
  const original = Object.assign(new Error('unauthorized'), { code: 'UNAUTHENTICATED', status: 401 });
  const classified = await classifyRuntimeFailure(env, ACCOUNT, machine, original);
  assert.equal(classified.code, 'UNAUTHENTICATED');
  assert.equal(classified.reason, 'device_credential_invalid');
  assert.equal(classified.remediation, 'reenroll_device');
  assert.match(classified.message, /agentsam rc machines rotate --connection conn_drift/);
  assert.equal(classified.cause, original);
  assert.equal(writes.length, 1);
  assert.match(writes[0].sql, /health_status = 'degraded'/);
  assert.match(writes[0].sql, /health_error = 'runtime_token_rejected'/);
  assert.deepEqual([writes[0].args[2], writes[0].args[3]], [ACCOUNT, 'conn_drift']);
});

test('only token-authenticated agentsamd machines are classified as credential drift', async () => {
  const writes = [];
  const env = { DB: { prepare() { return { bind() { return { async run() { writes.push(1); return {}; } }; } }; } } };
  const unauthorized = Object.assign(new Error('x'), { code: 'UNAUTHENTICATED', status: 401 });
  for (const machine of [
    { id: 'conn_bridge', runtime_adapter: 'agentsamd', auth_mode: 'platform_bridge' },
    { id: 'conn_exec', runtime_adapter: 'execos_legacy', auth_mode: 'connection_token' },
  ]) assert.equal(await classifyRuntimeFailure(env, ACCOUNT, machine, unauthorized), unauthorized);
  const timeout = Object.assign(new Error('timeout'), { code: 'http_504', status: 504 });
  const machine = { id: 'conn_drift', runtime_adapter: 'agentsamd', auth_mode: 'connection_token' };
  assert.equal(await classifyRuntimeFailure(env, ACCOUNT, machine, timeout), timeout);
  assert.equal(writes.length, 0);
});

test('probe failure taxonomy classifies every reason with truthful status and health evidence', () => {
  const machine = { id: 'conn_x', runtime_adapter: 'agentsamd', auth_mode: 'connection_token' };
  const cases = [
    [{ code: 'authenticated_account_required' }, 'session_expired', 401, 'sign_in', 'unknown', false],
    [{ code: 'runtime_connection_not_found' }, 'connection_not_found', 404, 'refresh_devices', 'unknown', false],
    [{ code: 'runtime_connection_disabled', reason: 'connection_disabled' }, 'connection_disabled', 409, 'enable_connection', 'unknown', false],
    [{ code: 'runtime_connection_not_selectable' }, 'connection_not_selectable', 409, 'setup_device', 'unknown', false],
    [{ code: 'runtime_credential_missing' }, 'credential_missing', 409, 'reenroll_device', 'unknown', false],
    [{ code: 'UNAUTHENTICATED', status: 401 }, 'device_credential_invalid', 409, 'reenroll_device', 'degraded', false],
    [{ code: 'transport_error', retryable: true }, 'endpoint_unreachable', 502, 'check_device_online', 'unreachable', true],
    [{ code: 'runtime_timeout', retryable: true }, 'daemon_timeout', 504, 'retry', 'unreachable', true],
    [{ code: 'http_503', status: 503 }, 'daemon_error', 502, 'retry', 'degraded', true],
    [{ code: 'http_404', status: 404 }, 'daemon_not_found', 502, 'update_device', 'degraded', false],
    [{ code: 'something_new' }, 'unknown', 502, 'retry', 'unknown', false],
  ];
  for (const [input, reason, status, remediation, health, retryable] of cases) {
    const classified = classifyRuntimeProbeFailure(Object.assign(new Error(input.code), input), machine);
    assert.deepEqual(
      [classified.reason, classified.status, classified.remediation, classified.health_status, classified.retryable],
      [reason, status, remediation, health, retryable], input.code);
  }
  const envelope = runtimeErrorEnvelope(Object.assign(new Error('secret https://internal.example'), {
    code: 'not a code!!', status: 503,
  }), { connectionId: 'conn_x' });
  assert.equal(envelope.status, 502);
  assert.equal(envelope.body.ok, false);
  assert.equal(envelope.body.error.code, 'runtime_operation_failed');
  assert.equal(envelope.body.error.connection_id, 'conn_x');
  assert.equal(envelope.body.error.upstream_status, 503);
  assert.ok(envelope.body.error.checked_at > 0);
  assert.doesNotMatch(JSON.stringify(envelope.body), /internal\.example/);
});

test('explicit runtime.verify probe recovers a connection stored unreachable and persists healthy', async () => {
  const machine = { ...connection, health_status: 'unreachable', health_checked_at: 1, health_error: 'endpoint_unreachable' };
  const fetchCalls = [];
  const state = makeEnv({
    connections: [machine],
    fetchImpl: async (url, init) => {
      fetchCalls.push({ url, init });
      // Real daemon /v1/runtime/invoke envelope: stages nest under result.
      return Response.json({ ok: true, operation: 'runtime.verify', result: {
        schema: 'agentsam.runtime.v1',
        liveness: { ok: true }, authentication: { ok: true },
        execution: { ok: true }, connectivity: { ok: true, state: 'valid' },
        ready_local: true,
      } });
    },
  });
  const result = await invokeRuntimeOperation(state.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'runtime.verify', input: {},
  });
  assert.equal(result.connection_id, machine.id);
  assert.equal(result.result.execution.ok, true);
  assert.ok(result.checked_at > 0);
  assert.match(fetchCalls[0].url, /\/v1\/runtime\/invoke$/);
  assert.deepEqual(JSON.parse(fetchCalls[0].init.body), { operation: 'runtime.verify', input: {} });
  assert.ok(fetchCalls[0].init.signal instanceof AbortSignal);
  assert.equal(machine.health_status, 'healthy');
  assert.equal(machine.health_error, null);
});

test('probe distinguishes not-found and disabled before dispatch and persists nothing for them', async () => {
  const disabled = { ...connection, id: 'conn_disabled', is_active: 0, health_status: 'unknown' };
  const state = makeEnv({ connections: [disabled], fetchImpl: async () => { throw new Error('must not dispatch'); } });
  await assert.rejects(() => invokeRuntimeOperation(state.env, ACCOUNT, {
    lane: 'local', connection_id: 'conn_missing', operation: 'runtime.verify', input: {},
  }), (error) => error.reason === 'connection_not_found' && error.http_status === 404 && error.retryable === false);
  await assert.rejects(() => invokeRuntimeOperation(state.env, ACCOUNT, {
    lane: 'local', connection_id: disabled.id, operation: 'runtime.verify', input: {},
  }), (error) => error.reason === 'connection_disabled' && error.remediation === 'enable_connection');
  assert.equal(state.calls.some((call) => call.kind === 'probe_failure_update'), false);
});

test('probe transport failure persists unreachable; vault failure leaves health unknown', async () => {
  const machine = { ...connection, health_status: 'healthy', health_checked_at: 1 };
  const down = makeEnv({
    connections: [machine],
    fetchImpl: async () => { throw new TypeError('fetch failed'); },
  });
  await assert.rejects(() => invokeRuntimeOperation(down.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'runtime.verify', input: {},
  }), (error) => error.reason === 'endpoint_unreachable' && error.retryable === true);
  assert.equal(machine.health_status, 'unreachable');
  assert.equal(machine.health_error, 'endpoint_unreachable');
  assert.ok(machine.health_checked_at > 1);

  const vaultMachine = {
    ...connection, id: 'conn_vault', auth_mode: 'connection_token',
    credential_ref: 'cred_missing', health_status: 'healthy', health_checked_at: 1,
  };
  const vault = makeEnv({ connections: [vaultMachine], fetchImpl: async () => { throw new Error('must not dispatch'); } });
  await assert.rejects(() => invokeRuntimeOperation(vault.env, ACCOUNT, {
    lane: 'local', connection_id: vaultMachine.id, operation: 'runtime.verify', input: {},
  }), (error) => error.reason === 'credential_missing' && error.remediation === 'reenroll_device');
  assert.equal(vaultMachine.health_status, 'unknown');
  assert.equal(vaultMachine.health_error, 'credential_missing');
  assert.ok(vaultMachine.health_checked_at > 1);
});

test('runtime.verify execution failure and superseded connectivity are not healthy', async () => {
  const machine = { ...connection, health_status: 'unknown' };
  const execFail = makeEnv({
    connections: [machine],
    fetchImpl: async () => Response.json({
      ok: true, operation: 'runtime.verify', result: { execution: { ok: false, reason: 'exec_failed' }, connectivity: { ok: true, state: 'valid' } },
    }),
  });
  await assert.rejects(() => invokeRuntimeOperation(execFail.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'runtime.verify', input: {},
  }), (error) => error.reason === 'daemon_error' && error.code === 'runtime_verify_execution_failed');
  assert.equal(machine.health_status, 'degraded');

  const superseded = makeEnv({
    connections: [machine],
    fetchImpl: async () => Response.json({
      ok: true, operation: 'runtime.verify', result: { execution: { ok: true }, connectivity: { ok: false, state: 'superseded' } },
    }),
  });
  await assert.rejects(() => invokeRuntimeOperation(superseded.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'runtime.verify', input: {},
  }), (error) => error.reason === 'device_credential_invalid' && error.remediation === 'reenroll_device');
  assert.equal(machine.health_status, 'degraded');
  assert.equal(machine.health_error, 'runtime_token_rejected');
});

test('container create/delete require explicit confirmation before any dispatch', async () => {
  for (const operation of ['container.create', 'container.delete']) {
    await assert.rejects(
      () => invokeRuntimeOperation({}, ACCOUNT, {
        lane: 'local', connection_id: 'conn_any', operation,
        input: { provider: 'docker', image: 'node:22', id: 'abc' },
      }),
      (error) => error.code === 'container_confirmation_required',
    );
  }
});

test('container operation discovery uses the exact active account-owned daemon contract', async () => {
  const calls = [];
  const row = { id: 'conn_live', account_id: ACCOUNT, runtime_adapter: 'agentsamd',
    auth_mode: 'connection_token', credential_ref: 'vault_exact', endpoint_url: 'https://machine.example',
    is_active: 1, status: 'ready', health_status: 'healthy',
    capabilities: { exec: true, operations: ['container.delete', 'git.status'] } };
  const updated = await discoverLiveContainerOperations({}, ACCOUNT, row, {
    resolve: async (query) => {
      assert.equal(query.accountId, ACCOUNT);
      assert.equal(query.credentialId, 'vault_exact');
      return { value: 'fixture-token' };
    },
    fetchImpl: async (url, init) => {
      calls.push(url);
      assert.equal(init.headers['X-Agentsamd-Token'], 'fixture-token');
      assert.equal(init.redirect, 'error');
      return Response.json({ schema: 'agentsam.runtime.v1', capabilities: {
        operations: ['container.list', 'container.inspect', 'container.not_real', 'git.diff'],
      } });
    },
  });
  assert.deepEqual(calls, ['https://machine.example/v1/capabilities']);
  assert.deepEqual(updated.capabilities.operations, ['git.status', 'container.list', 'container.inspect']);
});

test('container discovery never contacts cross-account or disabled records and clears stale declarations on failure', async () => {
  const row = { account_id: ACCOUNT, runtime_adapter: 'agentsamd', auth_mode: 'connection_token',
    credential_ref: 'vault_exact', endpoint_url: 'https://machine.example',
    is_active: 1, status: 'ready', capabilities: { operations: ['container.list', 'git.status'] } };
  for (const invalid of [{ ...row, account_id: 'other' }, { ...row, is_active: 0 }, { ...row, health_status: 'unreachable' }]) {
    const result = await discoverLiveContainerOperations({}, ACCOUNT, invalid, {
      resolve: async () => assert.fail('ineligible discovery resolved a credential'),
      fetchImpl: async () => assert.fail('ineligible discovery reached an endpoint'),
    });
    assert.deepEqual(result.capabilities.operations, ['git.status']);
  }
  const result = await discoverLiveContainerOperations({}, ACCOUNT, row, {
    resolve: async () => ({ value: 'fixture-token' }),
    fetchImpl: async () => Response.json({ error: 'not_found' }, { status: 404 }),
  });
  assert.deepEqual(result.capabilities.operations, ['git.status']);
});

test('file operations come from the running daemon, never from enrollment or a stale record', async () => {
  const row = { id: 'conn_fs', account_id: ACCOUNT, runtime_adapter: 'agentsamd', auth_mode: 'connection_token',
    credential_ref: 'vault_exact', endpoint_url: 'https://machine.example', is_active: 1, status: 'ready',
    capabilities: { exec: true }, filesystem_capabilities: { schema: 'agentsam.machine-fs.v1', operations: ['remove'] } };
  const resolve = async () => ({ value: 'fixture-token' });
  const calls = [];
  const live = await discoverLiveFilesystemOperations({}, ACCOUNT, row, { resolve, fetchImpl: async (url) => {
    calls.push(url);
    return Response.json({ schema: 'agentsam.machine-fs.v1', operations: ['list', 'read'] });
  } });
  assert.deepEqual(calls, ['https://machine.example/v1/fs/capabilities']);
  assert.deepEqual(live.filesystem_capabilities.operations, ['list', 'read']);
  const offline = await discoverLiveFilesystemOperations({}, ACCOUNT, row, {
    resolve, fetchImpl: async () => { throw new Error('unreachable'); },
  });
  assert.equal(offline.filesystem_capabilities, undefined);
  const foreign = await discoverLiveFilesystemOperations({}, 'someone_else', row, {
    resolve: async () => assert.fail('resolved another account credential'),
    fetchImpl: async () => assert.fail('reached another account machine'),
  });
  assert.equal(foreign.filesystem_capabilities, undefined);
});

test('Check connection on an ExecOS machine runs a real command and records healthy', async () => {
  const machine = { ...connection, id: 'conn_execos', runtime_adapter: 'execos_legacy', health_status: 'unknown', health_error: 'connection_not_selectable' };
  const state = makeEnv({ connections: [machine] });
  state.env.RUNTIME_FETCH = async (_url, init) => Response.json({
    ok: true, exit_code: 0, stdout: `${JSON.parse(init.body).command.slice(5)}\n`, stderr: '',
  });
  await invokeRuntimeOperation(state.env, ACCOUNT, {
    lane: 'local', connection_id: machine.id, operation: 'runtime.verify', input: {},
  });
  assert.equal(machine.health_status, 'healthy');
  assert.equal(machine.health_error, null);
});

test('registered Superbash requires an explicit connection and retains failed script output without fabricating success', async () => {
  const state = makeEnv({ fetchImpl: async () => Response.json({ ok: false, exit_code: 7, stdout: 'partial', stderr: 'failed', timed_out: false, duration_ms: 12 }) });
  const handlers = createTerminalRuntimeHandlers(state.env);
  const tool = { tool_key: 'agentsam.sam.superbash', handler_config: { script_mode: 'superbash', connection_selection: 'explicit', operation: 'terminal.execute' } };
  const args = { connection_id: connection.id, cwd: '/tmp', script: 'exit 7', timeout_ms: 1000 };
  const run = await handlers['terminal.execute']({ tool, args, context: { accountId: ACCOUNT } });
  assert.equal(run.ok, false);
  assert.equal(run.status, 'failed');
  assert.equal(run.exit_code, 7);
  assert.equal(run.output_available, true);
  assert.equal(run.stdout, 'partial');
  assert.equal(run.stderr, 'failed');
  assert.match(run.script_sha256, /^[a-f0-9]{64}$/);
  assert.equal(state.jobs.get(run.job_id).status, 'failed');
  assert.equal(state.jobs.get(run.job_id).exit_code, 7);
  await assert.rejects(handlers['terminal.execute']({ tool, args: { ...args, connection_id: '' }, context: { accountId: ACCOUNT } }), /machine_connection_id_required/);
  assert.equal(state.jobs.size, 1);
});

test('ordinary terminal process failures and timeouts retain output and record a failed job', async () => {
  for (const [body, status] of [
    [{ ok: false, exit_code: 7, stdout: 'partial', stderr: 'failure' }, 'failed'],
    [{ ok: false, exit_code: null, timed_out: true, stdout: 'partial', stderr: 'timeout' }, 'timed_out'],
  ]) {
    const state = makeEnv({ fetchImpl: async () => Response.json(body) });
    const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
    const result = await handlers['terminal.execute']({
      tool: { handler_config: { execution_lane: 'local' } },
      args: { command: 'test' }, context: { accountId: ACCOUNT },
    });
    assert.equal(result.ok, false);
    assert.equal(result.status, status);
    assert.equal(result.exit_code, body.exit_code);
    assert.equal(result.output_available, true);
    const job = state.jobs.get(result.job_id);
    assert.equal(job.status, 'failed');
    assert.equal(job.failure_code, 'terminal_' + status);
    const output = await handlers['terminal.output.get']({ args: { job_id: result.job_id }, context: { accountId: ACCOUNT } });
    assert.equal(output.text, 'partial');
  }
});
