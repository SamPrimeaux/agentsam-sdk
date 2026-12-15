import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createRuntimeSelector,
  matchRuntimeCandidate,
  normalizeRuntimeRequirements,
  selectRuntimeCandidate,
} from '../../src/acp/runtime-selection.js';
import { createAgentRunJobHandler } from '../../src/acp/agent-executor.js';

const runtimes = [
  {
    id: 'runtime_local',
    schema: 'agentsam.runtime.v1',
    provider: 'local',
    substrate: 'host',
    lifecycle: 'persistent',
    runtime_adapter: 'agentsamd',
    status: 'ready',
    capabilities: { exec: true, filesystem: true, process: true, git: true, pty: true },
    transport: 'local_socket',
  },
  {
    id: 'runtime_gcp',
    schema: 'agentsam.runtime.v1',
    provider: 'google_cloud',
    substrate: 'vm',
    provider_product: 'compute_engine',
    lifecycle: 'persistent',
    runtime_adapter: 'agentsamd',
    status: 'online',
    capabilities: { exec: true, filesystem: true, process: true, git: true, docker: true },
    transport: 'direct_https',
  },
  {
    id: 'runtime_cloudflare',
    schema: 'agentsam.runtime.v1',
    provider: 'cloudflare',
    substrate: 'container',
    provider_product: 'containers',
    lifecycle: 'scale_to_zero',
    runtime_adapter: 'cloudflare_sandbox',
    status: 'sleeping',
    capabilities: { exec: true, filesystem: true, process: true },
    transport: 'service_binding',
  },
  {
    id: 'runtime_docker',
    schema: 'agentsam.runtime.v1',
    provider: 'local',
    substrate: 'container',
    provider_product: 'docker',
    lifecycle: 'job',
    runtime_adapter: 'docker_engine',
    status: 'ready',
    capabilities: { exec: true, filesystem: true, process: true, docker: true },
    transport: 'local_socket',
  },
];

test('runtime requirements accept ergonomic capability arrays but normalize to protocol booleans', () => {
  const req = normalizeRuntimeRequirements({
    capabilities: ['exec', 'filesystem'],
    preferred_providers: ['google_cloud', 'cloudflare', 'local'],
  });
  assert.deepEqual(req.capabilities, { exec: true, filesystem: true });
  assert.deepEqual(req.preferredProviders, ['google_cloud', 'cloudflare', 'local']);
  assert.equal(matchRuntimeCandidate(runtimes[0], req).ok, true);
});

test('ACP runtime selection is provider-neutral and explicit preference chooses among eligible hosts', () => {
  const defaultSelection = selectRuntimeCandidate(runtimes, {
    capabilities: ['exec', 'filesystem'],
  });
  assert.equal(defaultSelection.runtime_id, 'runtime_local');

  const gcpFirst = selectRuntimeCandidate(runtimes, {
    capabilities: ['exec', 'filesystem'],
    preferred_providers: ['google_cloud', 'cloudflare', 'local'],
  });
  assert.equal(gcpFirst.runtime_id, 'runtime_gcp');

  const cloudflareRequired = selectRuntimeCandidate(runtimes, {
    provider: 'cloudflare',
    capabilities: { exec: true, filesystem: true },
  });
  assert.equal(cloudflareRequired.runtime_id, 'runtime_cloudflare');

  const hostPreferred = selectRuntimeCandidate(runtimes, {
    capabilities: ['exec', 'filesystem'],
    preferred_substrates: ['host', 'container'],
  });
  assert.equal(hostPreferred.runtime_id, 'runtime_local');

  const containerPreferred = selectRuntimeCandidate(runtimes, {
    capabilities: ['exec', 'filesystem'],
    preferred_substrates: ['container', 'host'],
  });
  assert.equal(containerPreferred.runtime_id, 'runtime_docker');

  const dockerRequired = selectRuntimeCandidate(runtimes, {
    substrate: 'container',
    provider_product: 'docker',
    capabilities: ['docker'],
  });
  assert.equal(dockerRequired.runtime_id, 'runtime_docker');
});

test('runtime selection fails closed with diagnostics when no runtime satisfies hard constraints', () => {
  assert.throws(
    () => selectRuntimeCandidate(runtimes, { capabilities: ['gpu', 'exec'] }),
    (error) => {
      assert.equal(error.code, 'runtime_unavailable');
      assert.equal(error.diagnostics.length, runtimes.length);
      assert.equal(error.diagnostics.every((row) => row.mismatches.some((m) => m.field === 'capabilities.gpu')), true);
      return true;
    },
  );
});

test('runtime selector consumes any registry implementation, not a Cloudflare-specific registry', async () => {
  const selector = createRuntimeSelector({
    listRuntimes: async ({ account_id }) => {
      assert.equal(account_id, 'acct_1');
      return runtimes;
    },
  });
  const selection = await selector(
    { provider: 'google_cloud', capabilities: ['exec'] },
    { account_id: 'acct_1' },
  );
  assert.equal(selection.runtime_id, 'runtime_gcp');
});

test('agent run handler can bind the account terminal registry and enforces exec', async () => {
  let registryCalls = 0;
  const handler = createAgentRunJobHandler({
    runtimeRegistry: async (context) => {
      registryCalls += 1;
      assert.equal(context.account_id, 'acct_1');
      return runtimes;
    },
    execute: async ({ runtimeSelection }) => runtimeSelection,
  });
  const selection = await handler({
    id: 'job_1',
    kind: 'agent.run',
    account_id: 'acct_1',
    payload: { run_id: 'run_1' },
  });
  assert.equal(registryCalls, 1);
  assert.equal(selection.runtime_id, 'runtime_local');
  assert.deepEqual(selection.requirements.capabilities, { exec: true });
});

test('explicit ACP runtime or connection selection cannot substitute another provider or machine', () => {
  const candidates = runtimes.map(runtime => ({
    ...runtime, connection_id: 'conn_' + runtime.id, instance_id: 'inst_' + runtime.id,
  }));
  const selected = selectRuntimeCandidate(candidates, { runtime_id: 'runtime_cloudflare', capabilities: ['exec'] });
  assert.equal(selected.runtime_id, 'runtime_cloudflare');
  assert.equal(selectRuntimeCandidate(candidates, { connectionId: 'conn_runtime_docker' }).runtime_id, 'runtime_docker');
  assert.equal(selectRuntimeCandidate(candidates, { instance_id: 'inst_runtime_gcp' }).runtime_id, 'runtime_gcp');
  assert.throws(() => selectRuntimeCandidate(candidates, { runtime_id: 'missing' }), { code: 'runtime_unavailable' });
  assert.throws(() => selectRuntimeCandidate(candidates, { runtime_id: 'runtime_cloudflare', provider: 'local' }), { code: 'runtime_unavailable' });
  assert.throws(() => selectRuntimeCandidate(candidates.map(r => r.id === 'runtime_cloudflare' ? { ...r, selectable: false } : r),
    { runtime_id: 'runtime_cloudflare' }), { code: 'runtime_unavailable' });
});

test('ACP respects the requested lane across defaults, explicit targets and capability checks', () => {
  const local = { ...runtimes[0], execution_lane: 'local', connection_id: 'conn_local', is_default: true };
  const remote = { ...runtimes[1], execution_lane: 'remote', connection_id: 'conn_remote' };
  for (const key of ['execution_lane', 'executionLane', 'lane']) {
    const request = { [key]: 'remote', capabilities: ['exec', 'git'] };
    assert.equal(selectRuntimeCandidate([local, remote], request).runtime, remote);
    assert.throws(() => selectRuntimeCandidate([local, remote], { ...request, connection_id: 'conn_local' }));
    assert.throws(() => selectRuntimeCandidate([local], request));
  }
  assert.throws(() => selectRuntimeCandidate([local, remote], { lane: 'sandbox' }));
  assert.throws(() => selectRuntimeCandidate([local, remote], { lane: 'local', capabilities: ['docker'] }));
  assert.throws(() => normalizeRuntimeRequirements({ lane: 'local', execution_lane: 'remote' }), { code: 'acp_execution_lane_invalid' });
  assert.throws(() => normalizeRuntimeRequirements({ lane: 'invalid' }), { code: 'acp_execution_lane_invalid' });
});

test('serialized requirements retain the lane and the queue connection pin', () => {
  const runtime = { ...runtimes[0], execution_lane: 'local', connection_id: 'conn_other' };
  const normalized = normalizeRuntimeRequirements({execution_lane: 'local'});
  assert.throws(() => selectRuntimeCandidate([runtime], {...normalized, connection_id: 'conn_approved'}), {code: 'runtime_unavailable'});
  assert.throws(() => selectRuntimeCandidate([runtime], {...normalized, exact: {}, execution_lane: 'sandbox'}), {code: 'runtime_unavailable'});
});
