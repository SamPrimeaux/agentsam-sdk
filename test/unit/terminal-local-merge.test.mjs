import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeTerminalContexts } from '../../src/lib/terminal-local.js';

const remote = {
  available: true,
  instances: [{
    id: 'tinst_sams_imac', name: 'Sam iMac', provider: 'local', compute_provider: 'local', status: 'ready',
    hostname: 'Sams-iMac', active_connection_count: 1, default_connection_id: 'conn_5ay6xlx9yyvlp3ah', last_seen_at: 1797324853,
  }],
  connections: [],
};
const staleProfile = {
  available: true,
  instances: [{
    id: 'tinst_sams_imac', name: 'tinst_sams_imac', provider: 'execos', compute_provider: 'execos', status: 'paired',
    hostname: null, active_connection_count: 0, default_connection_id: null, last_seen_at: null,
    source: 'execos_profile', profile_path: '/Users/x/.execos/profiles/tinst_sams_imac.env',
  }],
  connections: [],
};

test('server record wins over a stale local ExecOS profile', () => {
  const [row] = mergeTerminalContexts(remote, staleProfile).instances;
  assert.equal(row.provider, 'local');
  assert.equal(row.compute_provider, 'local');
  assert.equal(row.status, 'ready');
  assert.equal(row.name, 'Sam iMac');
  assert.equal(row.active_connection_count, 1);
  assert.equal(row.default_connection_id, 'conn_5ay6xlx9yyvlp3ah');
  assert.equal(row.last_seen_at, 1797324853);
  assert.equal(row.source, 'merged');
});

test('local profile still contributes fields the server did not report', () => {
  const [row] = mergeTerminalContexts({ instances: [{ id: 'tinst_sams_imac', hostname: null }] }, staleProfile).instances;
  assert.equal(row.profile_path, '/Users/x/.execos/profiles/tinst_sams_imac.env');
});

test('local-only devices stay visible when the server knows nothing', () => {
  const merged = mergeTerminalContexts({ instances: [] }, staleProfile);
  assert.equal(merged.instances.length, 1);
  assert.equal(merged.instances[0].provider, 'execos');
});
