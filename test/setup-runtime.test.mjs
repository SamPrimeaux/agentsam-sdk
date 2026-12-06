import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import test from 'node:test';
import {
  planRuntimeSetup,
  RUNTIME_PROFILES,
  RUNTIME_PROFILE_ALIASES,
} from '../src/lib/setup/runtime.js';
import { runSetupRuntime } from '../src/commands/setup.js';

function facts(overrides = {}) {
  return {
    host: { hostname: 'target-host', platform: 'darwin', arch: 'arm64', label: 'macOS' },
    tools: { go: true, git: true, docker: false, gcloud: false, wrangler: false },
    agentsamd: { installed: false, binary: null },
    available_capabilities: { exec: true, pty: true, filesystem: true, process: true, git: true },
    ...overrides,
  };
}

function planStub() {
  return {
    schema: 'agentsam.runtime-setup.v1',
    protocol: 'agentsam.runtime.v1',
    facts: facts(),
    candidates: [],
    recommended: {
      profile: RUNTIME_PROFILES[0],
      eligible: true,
      target: { provider: 'agentsam', substrate: 'host', execution_lane: 'local', runtime_adapter: 'agentsamd', transport: 'loopback_http' },
      goap: { action_ids: ['create_instance_record', 'create_connection_record', 'configure_transport', 'enroll_runtime', 'ensure_agentsamd_binary', 'install_runtime_service', 'health_probe'] },
    },
  };
}

function machineRow(overrides = {}) {
  return {
    instanceId: 'tinst_test',
    connectionId: 'conn_test',
    name: 'Target Host',
    status: 'ready',
    executionLane: 'local',
    substrate: 'host',
    runtimeAdapter: 'agentsamd',
    transport: 'pairing',
    isActive: false,
    isDefault: true,
    endpointUrl: null,
    lastSeenAt: 1_800_000_000,
    ...overrides,
  };
}

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-runtime-setup-'));
}

test('runtime setup exposes one portable native-host profile and keeps old local labels as aliases', async () => {
  assert.equal(RUNTIME_PROFILES.length, 1);
  assert.equal(RUNTIME_PROFILES[0].id, 'native_host');
  assert.equal(RUNTIME_PROFILE_ALIASES.my_computer, 'native_host');
  assert.equal(RUNTIME_PROFILE_ALIASES.cloud_computer, undefined);
  assert.equal(RUNTIME_PROFILE_ALIASES.isolated_local, undefined);
  assert.match(RUNTIME_PROFILES[0].description, /workstation, server, VM, or already-provisioned container/);
});

test('runtime setup GOAP plan includes real account registration, pairing, service installation and health actions', async () => {
  const result = await planRuntimeSetup({ facts: facts(), profileId: 'my_computer', executionLane: 'remote', substrate: 'container' });
  assert.equal(result.recommended.profile.id, 'native_host');
  assert.equal(result.recommended.target.execution_lane, 'remote');
  assert.equal(result.recommended.target.substrate, 'container');
  assert.deepEqual(result.recommended.goap.action_ids, [
    'create_instance_record',
    'create_connection_record',
    'configure_transport',
    'enroll_runtime',
    'ensure_agentsamd_binary',
    'install_runtime_service',
    'health_probe',
  ]);
  assert.ok(!result.recommended.goap.action_ids.includes('ensure_docker'));
  assert.ok(!result.recommended.goap.action_ids.includes('install_launch_agent'));
});

test('setup runtime creates account records, pairs the machine, installs/reuses agentsamd and records actual execution', async () => {
  const home = tempHome();
  const calls = [];
  const receipt = {};
  let probeCount = 0;
  let configCount = 0;
  const row = machineRow({ executionLane: 'remote', substrate: 'vm' });
  const result = await runSetupRuntime([
    '--profile', 'native_host', '--yes', '--name', 'Target Host', '--lane', 'remote', '--substrate', 'vm', '--host', 'https://studio.example.test',
  ], {
    home,
    env: {},
    write: () => {},
    planRuntimeSetupImpl: async () => planStub(),
    writeRuntimePlanReceiptImpl: () => '/tmp/runtime-plan.json',
    writeRuntimeInstallReceiptImpl: (value) => { Object.assign(receipt, value); return '/tmp/runtime-install.json'; },
    readMachineConfigImpl: async () => (++configCount === 1 ? null : ({ server: 'https://studio.example.test', connectionId: 'conn_test', instanceId: 'tinst_test' })),
    probeAgentsamdImpl: async () => (++probeCount === 1 ? { ok: false, error: 'not_running' } : { ok: true, url: 'http://127.0.0.1:18765/health' }),
    pairThisMachineImpl: async (args) => { calls.push({ type: 'pair', args }); return { ok: true }; },
    studioRequestImpl: async (pathname, options) => {
      calls.push({ type: 'request', pathname, options });
      if (pathname === '/api/machines' && options.method === 'POST') {
        return { ok: true, instanceId: 'tinst_test', connectionId: 'conn_test', code: 'agsm-once' };
      }
      if (pathname === '/api/machines' && options.method === 'GET') return { ok: true, machines: [row] };
      throw new Error(`unexpected route ${options.method} ${pathname}`);
    },
    runRuntimeImpl: async (args) => { calls.push({ type: 'runtime', args }); return 0; },
  });

  assert.equal(result, 0);
  assert.ok(calls.some((call) => call.type === 'request' && call.pathname === '/api/machines' && call.options.method === 'POST'));
  assert.ok(calls.some((call) => call.type === 'pair' && call.args.code === 'agsm-once'));
  assert.ok(calls.some((call) => call.type === 'runtime' && call.args[0] === 'install'));
  assert.equal(receipt.goap_execution.status, 'completed');
  assert.deepEqual(receipt.goap_execution.pending_action_ids, []);
  assert.equal(receipt.machine.connectionId, 'conn_test');
  assert.equal(receipt.machine.substrate, 'vm');
  assert.equal(receipt.remote_access.status, 'paired_only');
  assert.equal(receipt.goap_execution.steps.find((step) => step.action_id === 'create_instance_record').status, 'created');
  assert.equal(receipt.goap_execution.steps.find((step) => step.action_id === 'health_probe').status, 'completed');
});

test('setup runtime registers an explicitly supplied HTTPS endpoint during enrollment', async () => {
  const home = tempHome();
  let pairArgs;
  const runtimeCalls = [];
  const receipt = {};
  let configCount = 0;
  let healthCount = 0;
  const row = machineRow({ isActive: true, endpointUrl: 'https://machine.example.test', transport: 'direct_https' });
  const result = await runSetupRuntime(['--yes', '--host', 'https://studio.example.test', '--endpoint-url', 'https://machine.example.test'], {
    home,
    env: {},
    write: () => {},
    planRuntimeSetupImpl: async () => planStub(),
    writeRuntimePlanReceiptImpl: () => '/tmp/runtime-plan.json',
    writeRuntimeInstallReceiptImpl: (value) => { Object.assign(receipt, value); return '/tmp/runtime-install.json'; },
    readMachineConfigImpl: async () => (++configCount === 1 ? null : ({ server: 'https://studio.example.test', connectionId: 'conn_test', instanceId: 'tinst_test' })),
    probeAgentsamdImpl: async () => (++healthCount === 2 ? { ok: false, error: 'stopped' } : { ok: true, url: 'http://127.0.0.1:18765/health' }),
    pairThisMachineImpl: async (args) => { pairArgs = args; return { ok: true }; },
    studioRequestImpl: async (pathname, options) => {
      if (pathname === '/api/machines' && options.method === 'POST') return { ok: true, instanceId: 'tinst_test', connectionId: 'conn_test', code: 'agsm-once' };
      if (pathname === '/api/machines' && options.method === 'GET') return { ok: true, machines: [row] };
      throw new Error(`unexpected route ${options.method} ${pathname}`);
    },
    runRuntimeImpl: async (args) => { runtimeCalls.push(args); return 0; },
  });
  assert.equal(result, 0);
  assert.ok(runtimeCalls.some((args) => args[0] === 'install'));
  assert.equal(pairArgs.endpointUrl, 'https://machine.example.test');
  assert.equal(receipt.remote_access.status, 'configured');
});

test('setup runtime reuses an already paired account connection and does not create duplicate records', async () => {
  const home = tempHome();
  const calls = [];
  const receipt = {};
  const row = machineRow({ isActive: true, endpointUrl: 'https://machine.example.test', transport: 'direct_https' });
  const result = await runSetupRuntime(['--yes', '--host', 'https://studio.example.test'], {
    home,
    env: {},
    write: () => {},
    planRuntimeSetupImpl: async () => planStub(),
    writeRuntimePlanReceiptImpl: () => '/tmp/runtime-plan.json',
    writeRuntimeInstallReceiptImpl: (value) => { Object.assign(receipt, value); return '/tmp/runtime-install.json'; },
    readMachineConfigImpl: async () => ({ server: 'https://studio.example.test', connectionId: 'conn_test', instanceId: 'tinst_test' }),
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
    pairThisMachineImpl: async () => { throw new Error('must not pair an existing machine'); },
    studioRequestImpl: async (pathname, options) => {
      calls.push({ pathname, options });
      return { ok: true, machines: [row] };
    },
    runRuntimeImpl: async () => { throw new Error('already-running runtime should be reused'); },
  });
  assert.equal(result, 0);
  assert.equal(calls.filter((call) => call.options.method === 'POST').length, 0);
  assert.equal(receipt.remote_access.status, 'configured');
  assert.equal(receipt.adapter_apply.status, 'reused_running');
});

test('failed pairing produces a partial execution receipt without persisting or printing the one-time code', async () => {
  const home = tempHome();
  const receipt = {};
  const output = [];
  const result = await runSetupRuntime(['--yes', '--host', 'https://studio.example.test'], {
    home,
    env: {},
    write: (value) => output.push(String(value)),
    planRuntimeSetupImpl: async () => planStub(),
    writeRuntimePlanReceiptImpl: () => '/tmp/runtime-plan.json',
    writeRuntimeInstallReceiptImpl: (value) => { Object.assign(receipt, value); return '/tmp/runtime-partial.json'; },
    readMachineConfigImpl: async () => null,
    probeAgentsamdImpl: async () => ({ ok: false, error: 'not_running' }),
    pairThisMachineImpl: async () => { throw new Error('pairing_rejected'); },
    studioRequestImpl: async (pathname, options) => {
      if (pathname === '/api/machines' && options.method === 'POST') return { ok: true, instanceId: 'tinst_test', connectionId: 'conn_test', code: 'agsm-secret-once' };
      throw new Error('unexpected request');
    },
    runRuntimeImpl: async () => 0,
  });
  assert.equal(result, 2);
  assert.equal(receipt.goap_execution.status, 'partial');
  assert.equal(receipt.machine.connectionId, 'conn_test');
  assert.ok(!JSON.stringify(receipt).includes('agsm-secret-once'));
  assert.ok(!output.join('').includes('agsm-secret-once'));
  assert.match(output.join(''), /agentsam rc machines rotate --connection conn_test/);
});
