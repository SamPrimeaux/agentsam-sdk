import { authenticateMachine } from './machine-pairing.js';

const HTTP_TIMEOUT_MS = 11 * 60 * 1000;
const MAX_RELAY_BODY_BYTES = 8 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function json(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'cache-control': 'no-store', ...headers } });
}

function bytesToBase64(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes || 0);
  let binary = '';
  const chunkSize = 0x8000;
  for (let offset = 0; offset < input.length; offset += chunkSize) {
    binary += String.fromCharCode(...input.subarray(offset, Math.min(offset + chunkSize, input.length)));
  }
  return btoa(binary);
}

function base64ToBytes(value) {
  if (!value) return new Uint8Array();
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function cleanRelayPath(value) {
  let parsed;
  try { parsed = new URL(String(value || ''), 'https://agentsamd.local'); }
  catch { return null; }
  if (parsed.origin !== 'https://agentsamd.local' || !parsed.pathname.startsWith('/v1/')) return null;
  const segments = parsed.pathname.split('/');
  if (segments.some((segment) => segment === '.' || segment === '..')) return null;
  if (parsed.pathname === '/v1/pair' || parsed.pathname.startsWith('/v1/pair/')) return null;
  return `${parsed.pathname}${parsed.search}`;
}

function attachmentOf(socket) {
  try { return socket?.deserializeAttachment?.() || {}; } catch { return {}; }
}

function socketOpen(socket) {
  return socket && (socket.readyState === undefined || socket.readyState === 1);
}

/**
 * Durable, per-connection relay. The daemon owns the outbound WebSocket and
 * reconnects it with exponential backoff; Local Studio only routes authorized
 * HTTP/PTY traffic over the currently authenticated session.
 */
export class AgentSamMachineRelay {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.pending = new Map();
  }

  daemonSockets() {
    try { return (this.state.getWebSockets('daemon') || []).filter(socketOpen); }
    catch { return []; }
  }

  daemonSocket(accountId = '', connectionId = '') {
    return this.daemonSockets().find((socket) => {
      const attachment = attachmentOf(socket);
      return (!accountId || attachment.accountId === accountId)
        && (!connectionId || attachment.connectionId === connectionId);
    }) || null;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/connect') return this.connect(request);
    if (url.pathname === '/request' && request.method === 'POST') return this.request(request);
    if (url.pathname === '/stream' && request.method === 'GET') return this.openStream(request);
    if (url.pathname === '/disconnect' && request.method === 'POST') return this.disconnect(request);
    if (url.pathname === '/status') {
      const socket = this.daemonSocket();
      const attachment = socket ? attachmentOf(socket) : null;
      return json({ connected: Boolean(socket), connection_id: attachment?.connectionId || null });
    }
    return json({ ok: false, error: 'not_found' }, 404);
  }

  async connect(request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return json({ ok: false, error: 'websocket_upgrade_required' }, 426, { upgrade: 'websocket' });
    }
    const accountId = String(request.headers.get('x-agentsam-account-id') || '').trim();
    const connectionId = String(request.headers.get('x-agentsam-connection-id') || '').trim();
    if (!accountId || !connectionId) return json({ ok: false, error: 'relay_identity_required' }, 400);
    const connection = await this.env.DB.prepare(`SELECT id FROM terminal_connections
      WHERE account_id=? AND id=? AND runtime_adapter='agentsamd' AND is_active=1 LIMIT 1`)
      .bind(accountId, connectionId).first();
    if (!connection) return json({ ok: false, error: 'machine_connection_not_found' }, 404);
    if (typeof WebSocketPair !== 'function') return json({ ok: false, error: 'websocket_unavailable' }, 503);

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    for (const previous of this.daemonSockets()) {
      try { previous.close(1012, 'replaced by authenticated reconnect'); } catch { /* stale socket */ }
    }
    this.state.acceptWebSocket(server, ['daemon']);
    server.serializeAttachment({
      role: 'daemon', accountId, connectionId, sessionId: crypto.randomUUID(),
    });
    const now = Math.floor(Date.now() / 1000);
    await this.env.DB.batch([
      this.env.DB.prepare(`UPDATE terminal_connections SET transport='cloudflare_relay',is_active=1,
        health_status='healthy',health_checked_at=?,health_error=NULL,updated_at=?
        WHERE account_id=? AND id=? AND runtime_adapter='agentsamd'`).bind(now, now, accountId, connectionId),
      this.env.DB.prepare(`UPDATE terminal_instances SET status='ready',last_seen_at=?,updated_at=?
        WHERE account_id=? AND id=(SELECT instance_id FROM terminal_connections WHERE account_id=? AND id=?)`)
        .bind(now, now, accountId, accountId, connectionId),
    ]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async disconnect(request) {
    const accountId = String(request.headers.get('x-agentsam-account-id') || '').trim();
    const connectionId = String(request.headers.get('x-agentsam-connection-id') || '').trim();
    if (!accountId || !connectionId) return json({ ok: false, error: 'relay_identity_required' }, 400);
    for (const socket of this.state.getWebSockets('daemon') || []) {
      const attachment = attachmentOf(socket);
      if (attachment.accountId === accountId && attachment.connectionId === connectionId) {
        try { socket.close(1008, 'machine credentials revoked'); } catch { /* already closed */ }
      }
    }
    return json({ ok: true, disconnected: true });
  }

  async request(request) {
    const accountId = String(request.headers.get('x-agentsam-account-id') || '').trim();
    const connectionId = String(request.headers.get('x-agentsam-connection-id') || '').trim();
    if (!accountId || !connectionId) return json({ ok: false, error: 'relay_identity_required' }, 400);
    const socket = this.daemonSocket(accountId, connectionId);
    if (!socket) return json({ ok: false, error: 'machine_relay_disconnected' }, 503, { 'retry-after': '3' });
    const frame = await request.json().catch(() => null);
    if (!frame || frame.type !== 'http' || !frame.id || !frame.method) {
      return json({ ok: false, error: 'relay_frame_invalid' }, 400);
    }
    const safePath = cleanRelayPath(frame.path);
    if (!safePath) return json({ ok: false, error: 'relay_path_forbidden' }, 403);
    const body = base64ToBytes(frame.body);
    if (body.byteLength > MAX_RELAY_BODY_BYTES) return json({ ok: false, error: 'relay_request_too_large' }, 413);

    let responseFrame;
    try {
      responseFrame = await this.sendAndWait(socket, { ...frame, path: safePath, body: bytesToBase64(body) });
    } catch (error) {
      return json({ ok: false, error: String(error?.message || 'machine_relay_disconnected') }, 503, { 'retry-after': '3' });
    }
    if (responseFrame.type === 'error') {
      return json({ ok: false, error: responseFrame.error || 'machine_relay_error' }, 502);
    }
    const headers = new Headers();
    const contentType = responseFrame.header?.['content-type'] || responseFrame.header?.['Content-Type'];
    if (contentType) headers.set('content-type', contentType);
    headers.set('cache-control', 'no-store');
    const status = Number.isInteger(responseFrame.status) && responseFrame.status >= 200 && responseFrame.status <= 599
      ? responseFrame.status : 502;
    const responseBody = base64ToBytes(responseFrame.body);
    return new Response(responseBody.byteLength ? responseBody : null, { status, headers });
  }

  sendAndWait(socket, frame) {
    return new Promise((resolve, reject) => {
      const id = String(frame.id);
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('machine_relay_timeout'));
      }, HTTP_TIMEOUT_MS);
      this.pending.set(id, {
        accountId: attachmentOf(socket).accountId,
        connectionId: attachmentOf(socket).connectionId,
        resolve: (value) => { clearTimeout(timeout); resolve(value); },
        reject: (error) => { clearTimeout(timeout); reject(error); },
      });
      try { socket.send(JSON.stringify(frame)); }
      catch (error) {
        this.pending.delete(id);
        clearTimeout(timeout);
        reject(error);
      }
    });
  }

  async openStream(request) {
    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return json({ ok: false, error: 'websocket_upgrade_required' }, 426, { upgrade: 'websocket' });
    }
    const accountId = String(request.headers.get('x-agentsam-account-id') || '').trim();
    const connectionId = String(request.headers.get('x-agentsam-connection-id') || '').trim();
    const path = cleanRelayPath(new URL(request.url).searchParams.get('path'));
    const daemon = this.daemonSocket(accountId, connectionId);
    if (!daemon) return json({ ok: false, error: 'machine_relay_disconnected' }, 503, { 'retry-after': '3' });
    if (!path) return json({ ok: false, error: 'relay_path_forbidden' }, 403);
    if (typeof WebSocketPair !== 'function') return json({ ok: false, error: 'websocket_unavailable' }, 503);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const streamId = crypto.randomUUID();
    this.state.acceptWebSocket(server, ['client']);
    server.serializeAttachment({ role: 'client', accountId, connectionId, streamId });
    try { daemon.send(JSON.stringify({ id: streamId, type: 'stream.open', path })); }
    catch { try { server.close(1011, 'relay send failed'); } catch { /* closed */ } return json({ ok: false, error: 'machine_relay_disconnected' }, 503); }
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    const attachment = attachmentOf(socket);
    if (attachment.role === 'client') {
      const daemon = this.daemonSocket(attachment.accountId, attachment.connectionId);
      if (!daemon) { try { socket.close(1011, 'machine relay disconnected'); } catch { /* closed */ } return; }
      const bytes = typeof message === 'string' ? encoder.encode(message) : new Uint8Array(message);
      daemon.send(JSON.stringify({
        id: attachment.streamId, type: 'stream.data', body: bytesToBase64(bytes), binary: typeof message !== 'string',
      }));
      return;
    }
    if (attachment.role !== 'daemon') return;
    let frame;
    try { frame = JSON.parse(typeof message === 'string' ? message : decoder.decode(message)); }
    catch { return; }
    if (frame.type === 'http.response' || frame.type === 'error') {
      const pending = this.pending.get(String(frame.id));
      if (pending && pending.accountId === attachment.accountId && pending.connectionId === attachment.connectionId) {
        this.pending.delete(String(frame.id));
        pending.resolve(frame);
      }
      return;
    }
    if (frame.type === 'stream.data' || frame.type === 'stream.close') {
      const target = (this.state.getWebSockets('client') || []).find((candidate) => {
        const meta = attachmentOf(candidate);
        return meta.streamId === frame.id && meta.accountId === attachment.accountId && meta.connectionId === attachment.connectionId;
      });
      if (!target) return;
      if (frame.type === 'stream.close') {
        try { target.close(frame.error ? 1011 : 1000, String(frame.error || 'stream closed').slice(0, 120)); } catch { /* closed */ }
      } else {
        const bytes = base64ToBytes(frame.body);
        try { target.send(frame.binary ? bytes : decoder.decode(bytes)); } catch { /* closed */ }
      }
    }
  }

  async webSocketClose(socket, code, reason) {
    await this.closeSocket(socket, code, reason);
  }

  async webSocketError(socket, error) {
    await this.closeSocket(socket, 1011, String(error?.message || 'websocket_error'));
  }

  async closeSocket(socket, code, reason) {
    const attachment = attachmentOf(socket);
    if (attachment.role === 'client') {
      const daemon = this.daemonSocket(attachment.accountId, attachment.connectionId);
      if (daemon) {
        try { daemon.send(JSON.stringify({ id: attachment.streamId, type: 'stream.close' })); } catch { /* disconnected */ }
      }
      return;
    }
    if (attachment.role !== 'daemon') return;
    for (const [id, pending] of this.pending) {
      if (pending.accountId === attachment.accountId && pending.connectionId === attachment.connectionId) {
        this.pending.delete(id);
        pending.reject(new Error('machine_relay_disconnected'));
      }
    }
    for (const client of this.state.getWebSockets('client') || []) {
      const meta = attachmentOf(client);
      if (meta.accountId === attachment.accountId && meta.connectionId === attachment.connectionId) {
        try { client.close(1011, 'machine relay disconnected'); } catch { /* closed */ }
      }
    }
    if (this.daemonSocket(attachment.accountId, attachment.connectionId)) return;
    const now = Math.floor(Date.now() / 1000);
    await this.env.DB.prepare(`UPDATE terminal_connections SET health_status='unreachable',health_checked_at=?,
      health_error=?,updated_at=? WHERE account_id=? AND id=? AND runtime_adapter='agentsamd'`)
      .bind(now, String(reason || `websocket_closed_${code}`).slice(0, 180), now, attachment.accountId, attachment.connectionId).run();
  }
}

/** Authenticated daemon upgrade route; the machine credential is never passed to the DO. */
export async function handleMachineRelayUpgrade(request, env) {
  const url = new URL(request.url);
  const match = url.pathname.match(/^\/api\/machines\/relay\/(conn_[a-z0-9]+)$/i);
  if (!match) return null;
  if (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
    return json({ ok: false, error: 'websocket_upgrade_required' }, 426, { upgrade: 'websocket' });
  }
  const authorization = request.headers.get('authorization') || '';
  const credential = /^Bearer\s+(\S+)$/i.exec(authorization)?.[1] || '';
  if (!credential) return json({ ok: false, error: 'machine_credential_invalid' }, 401);
  const connectionId = match[1];
  const identity = await authenticateMachine(env, credential);
  if (!identity || identity.connectionId !== connectionId) return json({ ok: false, error: 'machine_credential_invalid' }, 401);
  const connection = await env.DB.prepare(`SELECT id FROM terminal_connections
    WHERE account_id=? AND id=? AND runtime_adapter='agentsamd' AND is_active=1 LIMIT 1`)
    .bind(identity.accountId, connectionId).first();
  if (!connection) return json({ ok: false, error: 'machine_connection_not_found' }, 404);
  if (!env.AGENTSAM_MACHINE_RELAY) return json({ ok: false, error: 'machine_relay_unavailable' }, 503);
  const stub = env.AGENTSAM_MACHINE_RELAY.get(env.AGENTSAM_MACHINE_RELAY.idFromName(connectionId));
  const headers = new Headers({
    upgrade: 'websocket',
    'x-agentsam-account-id': identity.accountId,
    'x-agentsam-connection-id': connectionId,
  });
  return stub.fetch(new Request('https://machine-relay.internal/connect', { method: 'GET', headers }));
}

/** Route the canonical agentsamd HTTP adapter through its authenticated relay session. */
export async function proxyAgentSamRelayRequest(env, accountId, connectionId, request) {
  const owner = String(accountId || '').trim();
  const id = String(connectionId || '').trim();
  if (!owner || !id || !env.AGENTSAM_MACHINE_RELAY) return json({ ok: false, error: 'machine_relay_unavailable' }, 503);
  const connection = await env.DB.prepare(`SELECT id FROM terminal_connections
    WHERE account_id=? AND id=? AND runtime_adapter='agentsamd' AND transport='cloudflare_relay' AND is_active=1 LIMIT 1`)
    .bind(owner, id).first();
  if (!connection) return json({ ok: false, error: 'machine_connection_not_found' }, 404);
  const url = new URL(request.url);
  const path = cleanRelayPath(`${url.pathname}${url.search}`);
  if (!path) return json({ ok: false, error: 'relay_path_forbidden' }, 403);
  const method = String(request.method || 'GET').toUpperCase();
  const body = method === 'GET' || method === 'HEAD' ? new Uint8Array() : new Uint8Array(await request.arrayBuffer());
  if (body.byteLength > MAX_RELAY_BODY_BYTES) return json({ ok: false, error: 'relay_request_too_large' }, 413);
  const header = {};
  for (const key of ['content-type', 'accept']) {
    const value = request.headers.get(key);
    if (value) header[key] = value;
  }
  const frame = {
    id: crypto.randomUUID(), type: 'http', method, path, header,
    body: bytesToBase64(body),
  };
  const stub = env.AGENTSAM_MACHINE_RELAY.get(env.AGENTSAM_MACHINE_RELAY.idFromName(id));
  return stub.fetch(new Request('https://machine-relay.internal/request', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-agentsam-account-id': owner,
      'x-agentsam-connection-id': id,
    },
    body: JSON.stringify(frame),
  }));
}
