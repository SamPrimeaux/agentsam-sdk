import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runRemote, managedTunnelStatePath, stopManagedTunnel } from '../../src/commands/remote.js';

function tempHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-remote-command-'));
}

test('remote start dry-run delegates to the canonical runtime setup planner without changing state', async () => {
  const calls = [];
  const output = [];
  const result = await runRemote(['start', '--dry-run'], {
    home: tempHome(), env: {}, interactive: false, write: (value) => output.push(value),
    runSetupRuntimeImpl: async (args) => { calls.push(args); return 0; },
    runConnectImpl: async () => { throw new Error('must_not_connect_during_dry_run'); },
  });
  assert.equal(result, 0);
  assert.deepEqual(calls, [['--lane', 'local', '--substrate', 'host', '--dry-run']]);
  assert.equal(output.length, 0);
});

test('remote start requires explicit consent and transport in non-interactive shells', async () => {
  const output = [];
  const result = await runRemote(['start'], {
    home: tempHome(), env: {}, interactive: false, write: (value) => output.push(value),
  });
  assert.equal(result, 1);
  assert.match(output.join(''), /requires --yes/);

  const transportResult = await runRemote(['start', '--yes'], {
    home: tempHome(), env: {}, interactive: false, write: (value) => output.push(value),
  });
  assert.equal(transportResult, 1);
  assert.match(output.join(''), /must choose a transport/);
});

test('remote start installs/pairs once and selects explicit local-only mode', async () => {
  const calls = [];
  const home = tempHome();
  const result = await runRemote(['start', '--yes', '--local-only', '--server', 'https://studio.example.test', '--name', 'Build Mac'], {
    home, env: {}, interactive: false, write: () => {},
    authorityLoader: async () => ({ value: 'fixture-account' }),
    runSetupRuntimeImpl: async (args) => { calls.push(['setup', args]); return 0; },
    runConnectImpl: async (args, options) => {
      calls.push(['connect', args, options.managedTunnelStatePath]);
      return 0;
    },
  });
  assert.equal(result, 0);
  assert.deepEqual(calls[0], ['setup', ['--yes', '--host', 'https://studio.example.test', '--name', 'Build Mac', '--lane', 'local', '--substrate', 'host']]);
  assert.deepEqual(calls[1], ['connect', ['--via', 'local', '--yes'], managedTunnelStatePath(home, {})]);
});

test('remote start passes managed tunnel lifecycle state to the selected transport', async () => {
  const calls = [];
  const home = tempHome();
  const result = await runRemote(['start', '--yes', '--via', 'cloudflare'], {
    home, env: {}, interactive: false, write: () => {},
    authorityLoader: async () => ({ value: 'fixture-account' }),
    runSetupRuntimeImpl: async () => 0,
    runConnectImpl: async (args, options) => {
      calls.push({ args, statePath: options.managedTunnelStatePath });
      return 0;
    },
  });
  assert.equal(result, 0);
  assert.deepEqual(calls, [{
    args: ['--via', 'cloudflare', '--yes'],
    statePath: managedTunnelStatePath(home, {}),
  }]);
});

test('interactive remote start previews setup and honors cancellation', async () => {
  const calls = [];
  const result = await runRemote(['start'], {
    home: tempHome(), env: {}, interactive: true, write: () => {},
    runSetupRuntimeImpl: async (args) => { calls.push(args); return 0; },
    confirmFn: async () => false,
    runConnectImpl: async () => { throw new Error('must_not_connect_after_cancel'); },
  });
  assert.equal(result, 0);
  assert.deepEqual(calls, [['--lane', 'local', '--substrate', 'host', '--dry-run']]);
});

test('remote status reports only non-secret local, pairing and server state', async () => {
  const home = tempHome();
  const statePath = managedTunnelStatePath(home, {});
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({
    schema: 'agentsam.remote-tunnel.v1', provider: 'cloudflare', pid: 4321,
    bin: 'cloudflared', args: ['tunnel', '--url', 'http://127.0.0.1:18765'],
    address: 'https://example.trycloudflare.com',
  }));
  const output = [];
  const result = await runRemote(['status', '--json'], {
    home, env: {}, interactive: false, write: (value) => output.push(value),
    readMachineConfigImpl: () => ({
      server: 'https://studio.example.test', connectionId: 'conn_123', instanceId: 'tinst_123',
      credential: 'must_not_appear', endpointUrl: 'http://127.0.0.1:18765',
    }),
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
    processCommandImpl: async () => '/opt/homebrew/bin/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:18765',
    studioRequestImpl: async () => ({
      machines: [{
        connectionId: 'conn_123', instanceId: 'tinst_123', name: 'Build Mac',
        status: 'ready', transport: 'direct_https',
        endpointUrl: 'https://example.trycloudflare.com',
        isActive: true, isDefault: true, lastSeenAt: '2026-12-06T12:00:00Z',
      }],
    }),
  });
  assert.equal(result, 0);
  const status = JSON.parse(output.join(''));
  assert.equal(status.running, true);
  assert.equal(status.pairing.connection_id, 'conn_123');
  assert.equal(status.remote_access.configured, true);
  assert.equal(status.remote_access.endpoint_url, 'https://example.trycloudflare.com');
  assert.equal(status.managed_tunnel.provider, 'cloudflare');
  assert.equal(JSON.stringify(status).includes('must_not_appear'), false);
});

test('remote stop safely stops only the recorded tunnel, clears endpoint and stops agentsamd', async () => {
  const home = tempHome();
  const statePath = managedTunnelStatePath(home, {});
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({
    schema: 'agentsam.remote-tunnel.v1', provider: 'cloudflare', pid: 4321,
    bin: 'cloudflared', args: ['tunnel', '--url', 'http://127.0.0.1:18765'],
  }));
  const calls = [];
  const result = await runRemote(['stop'], {
    home, env: {}, interactive: false, write: () => {},
    processCommandImpl: async () => '/opt/homebrew/bin/cloudflared tunnel --no-autoupdate --url http://127.0.0.1:18765',
    killProcess: (pid, signal) => calls.push(['kill', pid, signal]),
    readMachineConfigImpl: () => ({ server: 'https://studio.example.test', credential: 'secret' }),
    reportMachineImpl: async (_config, options) => calls.push(['report', options.tunnel]),
    runRuntimeImpl: async (args) => { calls.push(['runtime', args]); return 0; },
  });
  assert.equal(result, 0);
  assert.deepEqual(calls, [
    ['kill', 4321, 'SIGTERM'],
    ['report', null],
    ['runtime', ['stop']],
  ]);
  assert.equal(fs.existsSync(statePath), false);
});

test('managed tunnel stop rejects stale PID reuse instead of killing an unrelated process', async () => {
  const home = tempHome();
  const statePath = managedTunnelStatePath(home, {});
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, JSON.stringify({
    schema: 'agentsam.remote-tunnel.v1', provider: 'cloudflare', pid: 4321,
    bin: 'cloudflared', args: ['tunnel', '--url', 'http://127.0.0.1:18765'],
  }));
  let killed = false;
  const result = await stopManagedTunnel(statePath, {
    platform: 'darwin',
    processCommandImpl: async () => '/usr/bin/node unrelated-worker.js',
    kill: () => { killed = true; },
  });
  assert.equal(result.stale, true);
  assert.equal(killed, false);
  assert.equal(fs.existsSync(statePath), false);
});

test('remote --help and remote start --help show the lifecycle rather than starting anything', async () => {
  for (const args of [['--help'], ['start', '--help']]) {
    const output = [];
    const result = await runRemote(args, {
      home: tempHome(), env: {}, interactive: false, write: (value) => output.push(value),
      runSetupRuntimeImpl: async () => { throw new Error('help_must_not_start_runtime'); },
    });
    assert.equal(result, 0);
    assert.match(output.join(''), /agentsam remote start/);
    assert.match(output.join(''), /agentsam remote stop/);
  }
});

test('first-time setup can attach a named runtime to an existing iMac', async () => {
  const calls = [];
  const result = await runRemote([
    'start', '--server', 'https://studio.example.test', '--yes', '--local-only', '--instance-id', 'tinst_sams_imac',
    '--runtime-name', 'docker-build', '--substrate', 'container',
  ], {
    home: tempHome(), env: {}, interactive: false, write: () => {},
    authorityLoader: async () => ({ value: 'test-account-session' }),
    runSetupRuntimeImpl: async (args) => { calls.push(args); return 0; },
    runConnectImpl: async () => 0,
  });
  assert.equal(result, 0);
  assert.deepEqual(calls[0], [
    '--yes', '--host', 'https://studio.example.test', '--instance-id', 'tinst_sams_imac', '--runtime-name', 'docker-build',
    '--lane', 'local', '--substrate', 'container',
  ]);
});

test('status resolves a secondary runtime on the same machine', async () => {
  const output = [];
  await runRemote(['status', '--json'], {
    home: tempHome(), env: {}, interactive: false, write: (value) => output.push(value),
    readMachineConfigImpl: () => ({
      server: 'https://studio.example.test', connectionId: 'conn_docker', instanceId: 'tinst_sams_imac',
    }),
    probeAgentsamdImpl: async () => ({ ok: true }),
    studioRequestImpl: async () => ({ machines: [{
      instanceId: 'tinst_sams_imac', connectionId: 'conn_host',
      connections: [{ connectionId: 'conn_host' }, {
        connectionId: 'conn_docker', endpointUrl: 'https://runtime.example.test',
        isActive: true, transport: 'direct_https',
      }],
    }] }),
  });
  const result = JSON.parse(output.join(''));
  assert.equal(result.machine.connection_id, 'conn_docker');
  assert.equal(result.remote_access.configured, true);
});
