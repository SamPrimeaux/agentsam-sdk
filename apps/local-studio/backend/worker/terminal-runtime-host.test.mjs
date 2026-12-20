import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyRuntimeFailure, createTerminalRuntimeHandlers, invokeRuntimeOperation, listRuntimeConnections, resolveRuntimeAdapterForConnection, runtimeToolsFromPluginMappings } from './terminal-runtime-host.js';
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
    prepare(sql) {
      return {
        async all() { return { results: [] }; },
        bind(...args) {
          return {
            async all() {
              if (sql.includes('FROM terminal_instances i JOIN terminal_connections c')) {
                calls.push({ kind: 'machine_list', accountId: args[0] });
                return { results: connections.filter((row) => row.account_id === args[0]).map((row) => ({
                  ...row,
                  connection_id: row.id,
                  instance_id: row.instance_id,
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
              if (sql.includes('UPDATE terminal_connections') && sql.includes('SET health_status')) {
                const [healthCheckedAt, updatedAt, accountId, connectionId] = args;
                const row = connections.find((item) => item.account_id === accountId && item.id === connectionId
                  && Number(item.is_active) === 1 && item.runtime_adapter === 'agentsamd');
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
              } else if (sql.includes('UPDATE terminal_jobs') && sql.includes("status = 'completed'")) {
                const [exit_code, failure_code, output_artifact_ref, runtime_run_id, finished_at, updated_at, id, account_id] = args;
                const row = jobs.get(id);
                if (row && row.account_id === account_id) Object.assign(row, {
                  status: 'completed', exit_code, failure_code, output_artifact_ref, runtime_run_id, finished_at, updated_at,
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
  }));
  assert.equal(machine.health_status, 'unknown');
  assert.equal(machine.health_checked_at, null);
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


test('AgentSam RC lists all account-owned runtime adapters while keeping adapter-specific lifecycle actions scoped', async () => {
  const legacy = { ...connection, id: 'conn_legacy', name: 'Legacy ExecOS', runtime_adapter: 'execos_legacy' };
  const state = makeEnv({ connections: [connection, legacy] });
  const handlers = createTerminalRuntimeHandlers(state.env, { accountId: ACCOUNT, sourceClient: 'agentsam-rc', remoteControl: true });
  const machines = await handlers['terminal.machine.list']({ context: { accountId: ACCOUNT } });
  assert.deepEqual(new Set(machines.map((machine) => machine.connectionId)), new Set(['conn_local', 'conn_legacy']));
  await assert.rejects(
    handlers['terminal.machine.update']({ args: { connection_id: 'conn_legacy', name: 'Nope' }, context: { accountId: ACCOUNT } }),
    { code: 'agentsamd_machine_not_found' },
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
    ...connection, id: 'conn_development_vm', substrate: 'vm', endpoint_url: 'https://vm.example',
    provider_metadata_json: '{"execution_lane":"remote"}',
  };
  const sandbox = {
    ...connection, id: 'conn_experiment', substrate: 'container', provider: 'fixture',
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
