import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DAEMON_IMPLEMENTATIONS, normalizeDaemonImplementation, connectionDaemon,
  isProtocolDaemon, daemonQualification,
} from '../src/daemon.js';

test('registry honors every real daemon type without fake parity', () => {
  const byId = Object.fromEntries(DAEMON_IMPLEMENTATIONS.map((d) => [d.id, d]));
  assert.equal(byId['agentsamd-go'].dispatchable, true);
  assert.equal(byId['agentsamd-go'].language, 'go');
  // Rust daemon serves listener/auth/exec/process/PTY; dispatchable with
  // partial maturity, capabilities limited to routes that exist.
  assert.equal(byId['agentsam-machine-rust'].dispatchable, true);
  assert.equal(byId['agentsam-machine-rust'].maturity, 'partial');
  assert.deepEqual(
    [...byId['agentsam-machine-rust'].capabilities],
    ['exec', 'process', 'pty', 'pty.sessions', 'pty.io', 'filesystem', 'git', 'container', 'imessage'],
  );
  assert.equal(byId['execos'].kind, 'platform_service');
  assert.equal(byId['agentsam-mcp-python'].language, 'python');
  assert.equal(byId['agentsam-mcp-node'].language, 'javascript');
  assert.equal(byId['docker-engine'].kind, 'container_engine');
  assert.equal(byId['apple-container'].kind, 'container_engine');
});

test('implementation is normalized from health self-description, not name alone', () => {
  assert.equal(normalizeDaemonImplementation({ implementation: 'agentsamd', language: 'go' }).id, 'agentsamd-go');
  assert.equal(normalizeDaemonImplementation({ implementation: 'agentsamd', language: 'rust' }).id, 'agentsam-machine-rust');
  assert.equal(normalizeDaemonImplementation({ implementation: 'agentsamd', language: 'python' }).id, 'agentsamd-python');
  const custom = normalizeDaemonImplementation({ implementation: 'my-daemon', language: 'python' });
  assert.equal(custom.id, 'my-daemon');
  assert.equal(custom.dispatchable, false);
  assert.deepEqual([...custom.capabilities], []);
});

test('protocol qualification follows behavior, not the Go binary', () => {
  // Any implementation speaking agentsam.runtime.v1 through the agentsamd
  // adapter qualifies as a protocol daemon.
  assert.equal(isProtocolDaemon({ runtime_adapter: 'agentsamd' }), true);
  assert.equal(isProtocolDaemon({
    runtime_adapter: 'custom_daemon',
    metadata: { daemon: { implementation: 'agentsamd', language: 'rust' } },
  }), true);
  assert.equal(isProtocolDaemon({ runtime_adapter: 'execos_legacy' }), false);
});

test('management gates are behavior-based', () => {
  // Rename/remove: any account-owned connection, ExecOS included.
  const execos = daemonQualification({ connectionId: 'conn_x', runtimeAdapter: 'execos_legacy' });
  assert.equal(execos.manageable, true);
  assert.equal(execos.daemon.id, 'execos');
  assert.equal(execos.ptySessions, true);
  // Credential rotation needs a credential-bearing daemon connection.
  assert.equal(execos.credentialBearing, false);
  const paired = daemonQualification({
    connectionId: 'conn_y', runtimeAdapter: 'agentsamd', authMode: 'connection_token',
    capabilities: { 'pty.sessions': true },
  });
  assert.equal(paired.credentialBearing, true);
  assert.equal(paired.ptySessions, true);
  // Rust daemon's PTY sessions are proven built, so the gate opens.
  const rust = daemonQualification({
    connectionId: 'conn_z', runtimeAdapter: 'agentsamd',
    metadata: { daemon: { daemon_implementation: 'agentsam-machine-rust' } },
  });
  assert.equal(rust.daemon.id, 'agentsam-machine-rust');
  assert.equal(rust.ptySessions, true);
});

test('connectionDaemon derives from adapter when no metadata declares it', () => {
  assert.equal(connectionDaemon({ runtime_adapter: 'cloudflare_sandbox' }).id, 'agentsam-sandbox-worker');
  assert.equal(connectionDaemon({ runtime_adapter: 'docker_engine' }).id, 'docker-engine');
  assert.equal(connectionDaemon({}), null);
});
