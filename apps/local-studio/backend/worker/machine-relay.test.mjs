import assert from 'node:assert/strict';
import test from 'node:test';
import { AgentSamMachineRelay, proxyAgentSamRelayRequest } from './machine-relay.js';

function encode(value) {
  return btoa(String.fromCharCode(...new TextEncoder().encode(value)));
}

class FakeSocket {
  readyState = 1;
  sent = [];
  tags = [];
  attachment = null;
  onSend = null;
  serializeAttachment(value) { this.attachment = value; }
  deserializeAttachment() { return this.attachment; }
  send(value) {
    const frame = JSON.parse(value);
    this.sent.push(frame);
    this.onSend?.(frame);
  }
  close(code = 1000, reason = '') {
    this.readyState = 3;
    this.closeCode = code;
    this.closeReason = reason;
  }
}

function relayFixture({ connected = true } = {}) {
  const sockets = [];
  const updates = [];
  const batches = [];
  const state = {
    acceptWebSocket(socket, tags = []) { socket.tags = tags; sockets.push(socket); },
    getWebSockets(tag) { return sockets.filter((socket) => socket.readyState === 1 && (!tag || socket.tags.includes(tag))); },
  };
  const env = {
    DB: {
      prepare(sql) {
        return {
          bind(...values) {
            return {
              async first() { return { id: values[1] || values[0] }; },
              async run() { updates.push({ sql, values }); return { success: true }; },
              sql, values,
            };
          },
        };
      },
      async batch(statements) { batches.push(statements); return [{ success: true }, { success: true }]; },
    },
  };
  const relay = new AgentSamMachineRelay(state, env);
  if (connected) {
    const daemon = new FakeSocket();
    daemon.serializeAttachment({ role: 'daemon', accountId: 'acct-a', connectionId: 'conn_agent' });
    state.acceptWebSocket(daemon, ['daemon']);
    daemon.onSend = (frame) => {
      queueMicrotask(() => relay.webSocketMessage(daemon, JSON.stringify({
        id: frame.id,
        type: 'http.response',
        status: 200,
        header: { 'content-type': 'application/json' },
        body: encode(JSON.stringify({ ok: true, path: frame.path, method: frame.method })),
      })));
    };
  }
  return { relay, state, env, sockets, updates, batches };
}

test('relay forwards authenticated HTTP frames to the paired daemon and returns its response', async () => {
  const { relay, sockets } = relayFixture();
  const response = await relay.fetch(new Request('https://relay.internal/request', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-agentsam-account-id': 'acct-a', 'x-agentsam-connection-id': 'conn_agent' },
    body: JSON.stringify({ id: 'req-1', type: 'http', method: 'POST', path: '/v1/exec', header: { 'content-type': 'application/json' }, body: encode('{}') }),
  }));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, path: '/v1/exec', method: 'POST' });
  assert.equal(sockets[0].sent.length, 1);
});

test('relay refuses requests for another account and never relays local pairing endpoints', async () => {
  const { relay, sockets } = relayFixture();
  const foreign = await relay.fetch(new Request('https://relay.internal/request', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-agentsam-account-id': 'acct-b', 'x-agentsam-connection-id': 'conn_agent' },
    body: JSON.stringify({ id: 'req-2', type: 'http', method: 'GET', path: '/v1/fs/list' }),
  }));
  assert.equal(foreign.status, 503);
  const pairing = await relay.fetch(new Request('https://relay.internal/request', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-agentsam-account-id': 'acct-a', 'x-agentsam-connection-id': 'conn_agent' },
    body: JSON.stringify({ id: 'req-3', type: 'http', method: 'POST', path: '/v1/pair/redeem' }),
  }));
  assert.equal(pairing.status, 403);
  assert.equal(sockets[0].sent.length, 0);
});

test('daemon websocket reconnect restores healthy state after a heartbeat disconnect', async () => {
  const { relay, state, sockets, updates, batches } = relayFixture({ connected: false });
  const OriginalResponse = globalThis.Response;
  const OriginalWebSocketPair = globalThis.WebSocketPair;
  class UpgradeResponse {
    constructor(body, init = {}) { this.body = body; this.status = init.status; this.webSocket = init.webSocket; }
  }
  class PairSocket extends FakeSocket {}
  globalThis.Response = UpgradeResponse;
  globalThis.WebSocketPair = class {
    constructor() { return [new PairSocket(), new PairSocket()]; }
  };
  try {
    const connectRequest = () => new Request('https://relay.internal/connect', {
      headers: { upgrade: 'websocket', 'x-agentsam-account-id': 'acct-a', 'x-agentsam-connection-id': 'conn_agent' },
    });
    const first = await relay.fetch(connectRequest());
    assert.equal(first.status, 101);
    assert.equal(state.getWebSockets('daemon').length, 1);
    const firstSocket = sockets[0];
    firstSocket.close(1006, 'heartbeat timeout');
    await relay.webSocketClose(firstSocket, 1006, 'heartbeat timeout');
    assert.ok(updates.some((update) => update.sql.includes("health_status='unreachable'")));

    const second = await relay.fetch(connectRequest());
    assert.equal(second.status, 101);
    assert.equal(state.getWebSockets('daemon').length, 1);
    assert.equal(batches.length, 2);
    assert.ok(batches[1][0].sql.includes("health_status='healthy'"));
  } finally {
    globalThis.Response = OriginalResponse;
    if (OriginalWebSocketPair === undefined) delete globalThis.WebSocketPair;
    else globalThis.WebSocketPair = OriginalWebSocketPair;
  }
});

test('relay reports a disconnected daemon as retryable instead of pretending the machine is available', async () => {
  const { relay } = relayFixture({ connected: false });
  const response = await relay.fetch(new Request('https://relay.internal/request', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-agentsam-account-id': 'acct-a', 'x-agentsam-connection-id': 'conn_agent' },
    body: JSON.stringify({ id: 'req-4', type: 'http', method: 'GET', path: '/v1/fs/list' }),
  }));
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'machine_relay_disconnected');
  assert.equal(response.headers.get('retry-after'), '3');
});

test('runtime relay adapter validates the account-owned connection and sends only allowed request headers', async () => {
  const { relay, state } = relayFixture();
  const env = {
    DB: {
      prepare() { return { bind() { return { async first() { return { id: 'conn_agent' }; } }; } }; },
    },
    AGENTSAM_MACHINE_RELAY: {
      idFromName(name) { return name; },
      get(name) { assert.equal(name, 'conn_agent'); return { fetch: (request) => relay.fetch(request) }; },
    },
  };
  const response = await proxyAgentSamRelayRequest(env, 'acct-a', 'conn_agent', new Request('https://agentsamd.local/v1/fs/list?path=.', {
    method: 'GET', headers: { accept: 'application/json', authorization: 'Bearer must-not-be-forwarded' },
  }));
  assert.equal(response.status, 200);
  const sent = state.getWebSockets('daemon')[0].sent[0];
  assert.deepEqual(sent.header, { accept: 'application/json' });
  assert.equal(sent.path, '/v1/fs/list?path=.');
  assert.equal('authorization' in sent.header, false);
});
