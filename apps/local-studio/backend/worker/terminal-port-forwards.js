/**
 * Account-scoped port-forward records over terminal_port_forwards.
 *
 * A row declares that local_host:local_port on a machine should be reachable
 * under the row's visibility. The serving path (tunnel ingress or relay) is
 * configured by the operator: public_url is accepted only as explicit
 * operator input for share/public visibility and is never fabricated. A
 * localhost forward stays local-only and must not carry a public URL.
 */
import { findOwnedConnection } from './terminal-sessions.js';

const VISIBILITIES = new Set(['localhost', 'account', 'share', 'public']);
const PROTOCOLS = new Set(['http', 'https', 'tcp']);

function clean(value) { return value == null ? '' : String(value).trim(); }
function fail(code) { const error = new Error(code); error.code = code; throw error; }
function nowSeconds(now) { return Math.floor(Number.isFinite(Number(now)) ? Number(now) : Date.now() / 1000); }

function randomId(prefix) {
  const raw = crypto.getRandomValues(new Uint8Array(8));
  return `${prefix}_` + [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function publicUrlOrNull(value) {
  const raw = clean(value);
  if (!raw) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail('forward_public_url_invalid');
  }
  if (url.protocol !== 'https:') fail('forward_public_url_https_required');
  if (url.username || url.password || url.search || url.hash) fail('forward_public_url_invalid');
  const host = url.hostname.toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '::1'
    || host.startsWith('10.') || host.startsWith('192.168.') || host.startsWith('169.254.')
    || /^172\.(1[6-9]|2[0-9]|3[01])\./.test(host)) fail('forward_public_url_not_public');
  return url.origin + url.pathname.replace(/\/+$/, '');
}

async function ownedConnection(env, accountId, connectionId) {
  return findOwnedConnection(env, accountId, connectionId);
}

async function checkedSession(env, accountId, connectionId, sessionId) {
  const id = clean(sessionId);
  if (!id) return null;
  const row = await env.DB.prepare('SELECT id,connection_id,status FROM terminal_sessions WHERE id=? AND account_id=?')
    .bind(id, clean(accountId)).first();
  if (!row) fail('terminal_session_not_found');
  if (row.connection_id !== clean(connectionId)) fail('forward_session_connection_mismatch');
  if (row.status !== 'active' && row.status !== 'idle') fail('terminal_session_closed');
  return row;
}

export async function createPortForward(env, accountId, input = {}, options = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const connection = await ownedConnection(env, owner, input.connection_id || input.connectionId);

  const localHost = clean(input.local_host || input.localHost) || 'localhost';
  const localPort = Number(input.local_port ?? input.localPort);
  if (!Number.isInteger(localPort) || localPort < 1 || localPort > 65535) fail('forward_port_invalid');
  const protocol = clean(input.protocol) || 'http';
  if (!PROTOCOLS.has(protocol.toLowerCase())) fail('forward_protocol_invalid');
  const visibility = clean(input.visibility) || 'account';
  if (!VISIBILITIES.has(visibility)) fail('forward_visibility_invalid');

  const session = await checkedSession(env, owner, connection.connectionId, input.session_id || input.sessionId);

  let publicUrl = null;
  if (visibility === 'public' || visibility === 'share') {
    publicUrl = publicUrlOrNull(input.public_url || input.publicUrl);
    if (!publicUrl) fail('forward_public_url_required');
  } else if (clean(input.public_url || input.publicUrl)) {
    fail('forward_public_url_unexpected');
  }

  const now = nowSeconds(options.now);
  const expiresAt = input.expires_at !== undefined && input.expires_at !== null ? Number(input.expires_at) : null;
  if (expiresAt !== null && (!Number.isFinite(expiresAt) || expiresAt <= now)) fail('forward_expiry_invalid');

  const id = clean(input.id) || randomId('pf');
  if (!/^pf_[A-Za-z0-9_-]{1,64}$/.test(id)) fail('forward_id_invalid');
  const row = {
    id,
    account_id: owner,
    instance_id: connection.instanceId,
    connection_id: connection.connectionId,
    session_id: session ? session.id : null,
    local_host: localHost,
    local_port: localPort,
    protocol: protocol.toLowerCase(),
    visibility,
    public_url: publicUrl,
    status: 'active',
    created_at: now,
    expires_at: expiresAt,
    last_seen_at: now,
  };
  const columns = Object.keys(row);
  try {
    await env.DB.prepare(`INSERT INTO terminal_port_forwards(${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`)
      .bind(...columns.map((key) => row[key])).run();
  } catch (error) {
    if (String(error?.message || '').includes('UNIQUE') || String(error?.message || '').includes('PRIMARY')) fail('forward_id_taken');
    throw error;
  }
  return env.DB.prepare('SELECT * FROM terminal_port_forwards WHERE id=? AND account_id=?').bind(id, owner).first();
}

export async function getPortForward(env, accountId, forwardId) {
  const row = await env.DB.prepare('SELECT * FROM terminal_port_forwards WHERE id=? AND account_id=?')
    .bind(clean(forwardId), clean(accountId)).first();
  if (!row) fail('port_forward_not_found');
  return row;
}

export async function listPortForwards(env, accountId, query = {}) {
  const owner = clean(accountId);
  if (!owner) fail('authenticated_account_required');
  const clauses = ['account_id=?'];
  const binds = [owner];
  if (clean(query.connection_id || query.connectionId)) { clauses.push('connection_id=?'); binds.push(clean(query.connection_id || query.connectionId)); }
  if (clean(query.status)) { clauses.push('status=?'); binds.push(clean(query.status)); }
  const rows = await env.DB.prepare(`SELECT * FROM terminal_port_forwards WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 100`)
    .bind(...binds).all();
  return rows?.results || [];
}

export async function stopPortForward(env, accountId, forwardId, options = {}) {
  const row = await getPortForward(env, accountId, forwardId);
  if (row.status === 'stopped') return { forward: row, stopped: false };
  const now = nowSeconds(options.now);
  await env.DB.prepare('UPDATE terminal_port_forwards SET status=\'stopped\',last_seen_at=? WHERE id=? AND account_id=?')
    .bind(now, row.id, clean(accountId)).run();
  return { forward: { ...row, status: 'stopped', last_seen_at: now }, stopped: true };
}

export async function sweepExpiredPortForwards(env, options = {}) {
  const now = nowSeconds(options.now);
  const result = await env.DB.prepare(`UPDATE terminal_port_forwards SET status='expired',last_seen_at=? WHERE status='active' AND expires_at IS NOT NULL AND expires_at<=?`)
    .bind(now, now).run();
  return { expired: Number(result?.meta?.changes || 0), at: now };
}
