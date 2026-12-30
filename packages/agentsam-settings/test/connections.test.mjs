import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SettingsConnectionsPanel, connectedDeviceName, normalizeConnectionCode, controllerQrUrl, scannedConnectionCode, reachableConnection } from '../dist/frontend/index.js';

const connection = { connectionId: 'conn_a', name: 'Mac', runtimeAdapter: 'agentsamd', transport: 'https', endpointUrl: 'https://mac.example', executionLane: 'local', isDefault: true, isActive: true, priority: 10, health: 'healthy', healthCheckedAt: null, activeCredentials: 1, credentialLastUsed: null, tunnel: null };
const machine = { ...connection, instanceId: 'tinst_a', status: 'ready', hostname: null, platform: 'darwin', arch: 'arm64', substrate: 'host', lastSeenAt: null, connections: [connection] };

test('typed, grouped and pasted codes all become the same eight digits', () => {
  assert.equal(normalizeConnectionCode('0012-3456'), '00123456');
  assert.equal(normalizeConnectionCode(' 0012 3456 99'), '00123456');
  assert.equal(normalizeConnectionCode('abc'), '');
});

test('phone QR links require HTTPS, exact code and the controller redemption route', () => {
  const good = 'https://studio.example/admin/settings/connections?code=00123456';
  assert.equal(controllerQrUrl(good, '00123456'), good);
  for (const bad of [good.replace('https:', 'http:'), good.replace('studio.example', 'localhost'),
    good.replace('00123456', '00123457'), good.replace('/admin/settings/connections', '/login'),
    good + '&next=evil', good + '#extra', 'not a URL']) {
    assert.equal(controllerQrUrl(bad, '00123456'), null);
  }
});

test('only a paired, enabled, reachable computer can be offered to another device', () => {
  assert.equal(reachableConnection(machine)?.connectionId, 'conn_a');
  for (const patch of [{ isActive: false }, { endpointUrl: null }, { activeCredentials: 0 }, { runtimeAdapter: 'execos_legacy' }]) {
    assert.equal(reachableConnection({ ...machine, connections: [{ ...connection, ...patch }] }), null);
  }
  assert.equal(reachableConnection({ ...machine, substrate: 'container' }), null);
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
  assert.match(renderToStaticMarkup(React.createElement(SettingsConnectionsPanel, { host, view: 'devices' })), /Signed-in devices/);
  const page = renderToStaticMarkup(React.createElement(SettingsConnectionsPanel, { host, view: 'computers' }));
  assert.match(page, /Enter pairing code/);
  assert.match(page, /Scan QR code/);
});

test('the camera only extracts an eight-digit controller code from the current origin', () => {
  const origin = 'https://studio.example';
  const qr = origin + '/admin/settings/connections?code=00123456';
  assert.equal(scannedConnectionCode(qr, origin), '00123456');
  for (const invalid of [qr.replace('studio.example', 'other.example'), qr + '&next=other', qr.replace('00123456','123'), qr.replace('/admin/settings/connections','/login'), '00123456']) {
    assert.equal(scannedConnectionCode(invalid, origin), null);
  }
});
