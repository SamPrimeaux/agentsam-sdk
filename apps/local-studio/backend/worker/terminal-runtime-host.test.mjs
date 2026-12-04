import assert from 'node:assert/strict';
import test from 'node:test';
import { createTerminalRuntimeHandlers } from './terminal-runtime-host.js';

const ACCOUNT = 'acct_owner';
const connection = {
  id: 'conn_local', account_id: ACCOUNT, name: 'Selected Mac', runtime_adapter: 'agentsamd',
  transport: 'direct_https', auth_mode: 'none', endpoint_url: 'https://machine.example',
  credential_ref: null, access_credential_ref: null, is_active: 1, is_default: 1,
  priority: 10, health_status: 'healthy', provider_metadata_json: '{}',
  instance_id: 'instance_local', provider: 'local', substrate: 'host',
  provider_product: 'agentsamd', lifecycle: 'persistent', status: 'ready',
  hostname: 'machine', platform: 'darwin', arch: 'arm64', capabilities_json: '{"exec":true}', last_seen_at: 1,
};

function makeEnv({ connections = [connection], fetchImpl = null, bridgeKey = null } = {}) {
  const jobs = new Map();
  const objects = new Map();
  const calls = [];
  const DB = {
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (sql.includes('FROM terminal_connections c')) {
                calls.push({ kind: 'list', accountId: args[0] });
                return { results: connections.filter((row) => row.account_id === args[0]) };
              }
              if (sql.includes('FROM user_secrets')) return { results: [] };
              return { results: [] };
            },
            async first() {
              if (sql.includes('FROM terminal_jobs')) {
                const row = jobs.get(args[0]);
                return row && row.account_id === args[1] ? { ...row } : null;
              }
              if (sql.includes('FROM user_secrets')) return null;
              return null;
            },
            async run() {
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
    ...(bridgeKey ? { AGENTSAM_BRIDGE_KEY: bridgeKey } : {}),
    TERMINAL_OUTPUTS_BUCKET: 'iam-platform',
    TERMINAL_OUTPUTS: {
      async put(key, value) { objects.set(key, String(value)); },
      async get(key) {
        const value = objects.get(key);
        return value == null ? null : { size: Buffer.byteLength(value), async text() { return value; } };
      },
    },
    RUNTIME_FETCH: fetchImpl || (async (url, init) => {
      calls.push({ kind: 'execute', url, init });
      return new Response(JSON.stringify({ exit_code: 0, stdout: 'machine-output', stderr: '', duration_ms: 12 }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }),
  };
  return { env, jobs, objects, calls };
}

const entry = (tool, args = {}, accountId = ACCOUNT) => ({
  tool: { handler_config: { execution_lane: 'local' } },
  args,
  context: { accountId },
  ...tool,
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
  assert.match(result.job_id, /^tjob_/);
  assert.equal(result.output_ref, `r2://iam-platform/terminal-jobs/v1/${ACCOUNT}/${result.job_id}/output.json`);
  const job = state.jobs.get(result.job_id);
  assert.equal(job.status, 'completed');
  assert.equal(job.connection_id, 'conn_local');
  assert.equal(job.instance_id, 'instance_local');
  assert.equal(job.output_artifact_ref, result.output_ref);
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
    ...connection, id: 'conn_remote', runtime_adapter: 'execos_legacy',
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
  assert.equal(output.output.stdout, 'machine-output');
  await assert.rejects(() => handlers['terminal.output.get']({
    args: { job_id: executed.job_id }, context: { accountId: 'acct_other' },
  }), { code: 'terminal_job_not_found' });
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
  }), { code: 'runtime_default_ambiguous' });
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
