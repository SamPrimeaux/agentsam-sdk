import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsConnectionsPanel, connectedDeviceName, normalizeConnectionCode, reachableConnection, groupSettingsMachines } from '../dist/frontend/index.js';

const connection = { connectionId: 'conn_a', name: 'Mac', runtimeAdapter: 'agentsamd', transport: 'https', endpointUrl: 'https://mac.example', executionLane: 'local', isDefault: true, isActive: true, priority: 10, health: 'healthy', healthCheckedAt: null, activeCredentials: 1, credentialLastUsed: null, tunnel: null };
const machine = { ...connection, instanceId: 'tinst_a', status: 'ready', hostname: null, platform: 'darwin', arch: 'arm64', substrate: 'host', lastSeenAt: null, connections: [connection] };

test('typed, grouped and pasted codes all become the same eight digits', () => {
  assert.equal(normalizeConnectionCode('0012-3456'), '00123456');
  assert.equal(normalizeConnectionCode(' 0012 3456 99'), '00123456');
  assert.equal(normalizeConnectionCode('abc'), '');
});

test('only a paired, enabled, reachable computer can be offered to another device', () => {
  assert.equal(reachableConnection(machine)?.connectionId, 'conn_a');
  for (const patch of [{ isActive: false }, { endpointUrl: null }, { activeCredentials: 0 }, { runtimeAdapter: 'execos_legacy' }]) {
    assert.equal(reachableConnection({ ...machine, connections: [{ ...connection, ...patch }] }), null);
  }
  assert.equal(reachableConnection({ ...machine, substrate: 'container' }), null);
});

test('repeated instance rows preserve all distinct routes and never merge different instances', () => {
  const inactive = { ...connection, connectionId: 'conn_old', isActive: false, endpointUrl: null, health: 'unreachable' };
  const records = groupSettingsMachines([{ ...machine, ...inactive, connections: [inactive] }, machine, { ...machine, instanceId: 'tinst_b' }]);
  assert.equal(records.length, 2);
  assert.equal(records[0].connections.length, 2);
  assert.equal(reachableConnection(records[0]).connectionId, 'conn_a');
  assert.equal(records[0].bestConnectionId, 'conn_a');
  assert.equal(records[0].connections.find(c => c.connectionId === 'conn_old').isActive, false);
});

test('grouping compatibility rows preserves the authoritative server device rollup', () => {
  const paired = { ...connection, isActive: false, endpointUrl: null, health: 'unreachable', connectionStatus: { code: 'paired_local_only', label: 'Paired · local only' } };
  const failed = { ...connection, connectionId: 'conn_remote', runtimeAdapter: 'execos_legacy', isDefault: false, health: 'degraded', connectionStatus: { code: 'probe_failed', label: 'Connection check failed' } };
  const rollup = { bestConnectionId: failed.connectionId, deviceStatus: failed.connectionStatus };
  const records = groupSettingsMachines([
    { ...machine, ...paired, ...rollup, connections: [paired] },
    { ...machine, ...failed, ...rollup, connections: [failed] },
  ]);
  assert.equal(records.length, 1);
  assert.equal(records[0].connections.length, 2);
  assert.equal(records[0].bestConnectionId, failed.connectionId);
  assert.equal(records[0].deviceStatus.code, 'probe_failed');
});

test('signed-in devices are named by what they are', () => {
  const session = { id: 's', type: 'browser', provider: 'google', createdAt: null, lastActiveAt: null, expiresAt: null, current: false };
  assert.equal(connectedDeviceName({ ...session, device: 'iPhone', browser: 'Safari' }), 'Safari on iPhone');
  assert.equal(connectedDeviceName({ ...session, type: 'desktop' }), 'AgentSam app');
  assert.equal(connectedDeviceName(session), 'Web browser');
});

test('the page renders both views without a computer or a session', () => {
  const pending = () => new Promise(() => {});
  const host = { listComputers: pending, listDevices: pending };
  assert.match(renderToStaticMarkup(React.createElement(SettingsConnectionsPanel, { host, view: 'devices' })), /Devices that can use your computers/);
  assert.match(renderToStaticMarkup(React.createElement(SettingsConnectionsPanel, { host, view: 'computers' })), /Enter code/);
  const markup = renderToStaticMarkup(React.createElement(SettingsConnectionsPanel, { host }));
  assert.match(markup, /Setup guide/);
  assert.match(markup, /Pair a device/);
  assert.match(markup, /session is not proof of a remote connection/i);
});
