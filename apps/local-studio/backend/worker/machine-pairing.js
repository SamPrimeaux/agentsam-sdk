/**
 * Machine pairing and control. A "machine" is a terminal_instances row with a
 * terminal_connections row (runtime_adapter agentsamd). Pairing never needs
 * Cloudflare: the daemon redeems a one-time code and reports where it listens
 * (a loopback address when Local Studio runs on the same computer, or any URL
 * the user exposes). Nothing here reads an environment variable or host default.
 *
 * Code and credential values are shown once and only their SHA-256 is stored.
 */
const CODE_TTL_SECONDS = 600;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function fail(code) { const error = new Error(code); error.code = code; throw error; }
async function sha(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function randomToken(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map(byte => ALPHABET[byte % ALPHABET.length]).join('');
}
const nowSeconds = () => Math.floor(Date.now() / 1000);
function cleanName(value, fallback) {
  const name = typeof value === 'string' ? value.trim().slice(0, 80) : '';
  return name || fallback;
}
function endpointOrNull(value) {
  if (value == null || value === '') return null;
  let url;
  try { url = new URL(String(value)); } catch { fail('machine_endpoint_invalid'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('machine_endpoint_invalid');
  if (url.username || url.password) fail('machine_endpoint_invalid');
  return url.toString().replace(/\/$/, '');
}
function parseJson(text, fallback) {
  try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : fallback; }
  catch { return fallback; }
}

/** Create the machine shell and a one-time pairing code for it. */
export async function mintMachineEnrollment(env, accountId, input = {}) {
  if (!accountId) fail('machine_account_required');
  const name = cleanName(input.name, 'My computer');
  const instanceId = 'tinst_' + randomToken(16).toLowerCase();
  const connectionId = 'conn_' + randomToken(16).toLowerCase();
  const code = 'agsm-' + randomToken(4) + '-' + randomToken(4) + '-' + randomToken(4);
  const expiresAt = nowSeconds() + CODE_TTL_SECONDS;
  const existing = await env.DB.prepare(
    'SELECT COUNT(*) AS n FROM terminal_connections WHERE account_id=? AND is_default=1').bind(accountId).first();
  const isDefault = Number(existing?.n || 0) === 0 ? 1 : 0;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,status)
      VALUES (?,?,?,'local','host','provisioning')`).bind(instanceId, accountId, name),
    env.DB.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority)
      VALUES (?,?,?,?,'agentsamd','pairing','connection_token',?,0,50)`).bind(connectionId, accountId, instanceId, name, isDefault),
    env.DB.prepare(`INSERT INTO terminal_enrollment_tokens(token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at)
      VALUES (?,?,?,?,?,?)`).bind(await sha(code), accountId, instanceId, connectionId, accountId, expiresAt),
  ]);
  return { instanceId, connectionId, name, code, expiresAt };
}

/** The daemon trades the code for a credential. Succeeds at most once. */
export async function redeemMachineEnrollment(env, input = {}) {
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  if (!code) fail('machine_code_required');
  const endpointUrl = endpointOrNull(input.endpointUrl);
  const hash = await sha(code);
  const now = nowSeconds();
  const claimed = await env.DB.prepare(
    `UPDATE terminal_enrollment_tokens SET consumed_at=? WHERE token_hash=? AND consumed_at IS NULL AND expires_at>?`)
    .bind(now, hash, now).run();
  if (Number(claimed?.meta?.changes || 0) !== 1) fail('machine_code_invalid_or_used');
  const token = await env.DB.prepare(
    'SELECT account_id,instance_id,connection_id FROM terminal_enrollment_tokens WHERE token_hash=?').bind(hash).first();
  const credential = 'agsc_' + randomToken(40);
  const capabilities = input.capabilities && typeof input.capabilities === 'object' && !Array.isArray(input.capabilities)
    ? input.capabilities : {};
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '') || null;
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix)
      VALUES (?,?,?,?)`).bind(token.account_id, token.connection_id, await sha(credential), credential.slice(0, 9)),
    env.DB.prepare(`UPDATE terminal_instances SET hostname=?,platform=?,arch=?,default_shell=?,capabilities_json=?,
      status='ready',last_seen_at=?,updated_at=? WHERE account_id=? AND id=?`)
      .bind(text(input.hostname, 120), text(input.platform, 40), text(input.arch, 40), text(input.defaultShell, 200),
        JSON.stringify(capabilities), now, now, token.account_id, token.instance_id),
    env.DB.prepare(`UPDATE terminal_connections SET transport=?,endpoint_url=?,is_active=1,health_status='unknown',updated_at=?
      WHERE account_id=? AND id=?`)
      .bind(endpointUrl ? 'direct_https' : 'pairing', endpointUrl, now, token.account_id, token.connection_id),
  ]);
  return { connectionId: token.connection_id, instanceId: token.instance_id, credential, endpointUrl };
}

/** Verify the credential the daemon presents on later calls. */
export async function authenticateMachine(env, credential) {
  if (typeof credential !== 'string' || !credential) return null;
  const row = await env.DB.prepare(
    `SELECT id,account_id,connection_id FROM terminal_connection_credentials
     WHERE credential_hash=? AND revoked_at_unix IS NULL AND (expires_at_unix IS NULL OR expires_at_unix>?)`)
    .bind(await sha(credential), nowSeconds()).first();
  if (!row) return null;
  await env.DB.prepare('UPDATE terminal_connection_credentials SET last_used_at_unix=? WHERE id=?').bind(nowSeconds(), row.id).run();
  return { accountId: row.account_id, connectionId: row.connection_id };
}

export async function listMachines(env, accountId) {
  const rows = await env.DB.prepare(`SELECT i.id AS instance_id,i.provider,i.status,i.hostname,i.platform,i.arch,
      i.capabilities_json,i.last_seen_at,c.id AS connection_id,c.name,c.runtime_adapter,c.transport,c.endpoint_url,c.is_default,c.is_active,
      c.priority,c.health_status,c.health_checked_at,c.provider_metadata_json,
      (SELECT COUNT(*) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id AND k.revoked_at_unix IS NULL) AS active_credentials,
      (SELECT MAX(last_used_at_unix) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id) AS credential_last_used
    FROM terminal_instances i JOIN terminal_connections c ON c.instance_id=i.id AND c.account_id=i.account_id
    WHERE i.account_id=? ORDER BY c.priority,c.name,c.id`).bind(accountId).all();
  return (rows.results || []).map(row => ({
    instanceId: row.instance_id, connectionId: row.connection_id, name: row.name, provider: row.provider,
    status: row.status, hostname: row.hostname, platform: row.platform, arch: row.arch,
    capabilities: parseJson(row.capabilities_json, {}), lastSeenAt: row.last_seen_at,
    runtimeAdapter: row.runtime_adapter, transport: row.transport, endpointUrl: row.endpoint_url,
    isDefault: row.is_default === 1, isActive: row.is_active === 1, priority: row.priority,
    health: row.health_status, healthCheckedAt: row.health_checked_at,
    tunnel: parseJson(row.provider_metadata_json, {}).tunnel || null,
    activeCredentials: Number(row.active_credentials || 0), credentialLastUsed: row.credential_last_used,
  }));
}

async function ownedConnection(env, accountId, connectionId) {
  const row = await env.DB.prepare('SELECT id,instance_id,provider_metadata_json FROM terminal_connections WHERE account_id=? AND id=?')
    .bind(accountId, connectionId).first();
  if (!row) fail('machine_not_found');
  return row;
}

export async function updateMachine(env, accountId, connectionId, patch = {}) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const now = nowSeconds();
  const statements = [];
  if (patch.name !== undefined) {
    const name = cleanName(patch.name, '');
    if (!name) fail('machine_name_required');
    statements.push(env.DB.prepare('UPDATE terminal_connections SET name=?,updated_at=? WHERE account_id=? AND id=?').bind(name, now, accountId, connectionId));
    statements.push(env.DB.prepare('UPDATE terminal_instances SET name=?,updated_at=? WHERE account_id=? AND id=?').bind(name, now, accountId, connection.instance_id));
  }
  if (patch.priority !== undefined) {
    const priority = Number(patch.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 1000) fail('machine_priority_invalid');
    statements.push(env.DB.prepare('UPDATE terminal_connections SET priority=?,updated_at=? WHERE account_id=? AND id=?').bind(priority, now, accountId, connectionId));
  }
  if (patch.isActive !== undefined) {
    statements.push(env.DB.prepare('UPDATE terminal_connections SET is_active=?,updated_at=? WHERE account_id=? AND id=?').bind(patch.isActive === true ? 1 : 0, now, accountId, connectionId));
  }
  if (patch.endpointUrl !== undefined) {
    const endpoint = endpointOrNull(patch.endpointUrl);
    statements.push(env.DB.prepare('UPDATE terminal_connections SET endpoint_url=?,transport=?,updated_at=? WHERE account_id=? AND id=?')
      .bind(endpoint, endpoint ? 'direct_https' : 'pairing', now, accountId, connectionId));
  }
  if (patch.isDefault === true) {
    statements.push(env.DB.prepare('UPDATE terminal_connections SET is_default=0,updated_at=? WHERE account_id=? AND is_default=1').bind(now, accountId));
    statements.push(env.DB.prepare('UPDATE terminal_connections SET is_default=1,updated_at=? WHERE account_id=? AND id=?').bind(now, accountId, connectionId));
  }
  if (statements.length) await env.DB.batch(statements);
  return { connectionId };
}

/** Revoke every live credential and issue a new one (shown once). */
export async function rotateMachineCredential(env, accountId, connectionId) {
  await ownedConnection(env, accountId, connectionId);
  const now = nowSeconds();
  const previous = await env.DB.prepare(
    'SELECT id FROM terminal_connection_credentials WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL ORDER BY created_at_unix DESC LIMIT 1')
    .bind(accountId, connectionId).first();
  const credential = 'agsc_' + randomToken(40);
  await env.DB.batch([
    env.DB.prepare('UPDATE terminal_connection_credentials SET revoked_at_unix=? WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
      .bind(now, accountId, connectionId),
    env.DB.prepare(`INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix,rotated_from_id)
      VALUES (?,?,?,?,?)`).bind(accountId, connectionId, await sha(credential), credential.slice(0, 9), previous?.id || null),
  ]);
  return { connectionId, credential };
}

export async function revokeMachineCredentials(env, accountId, connectionId) {
  await ownedConnection(env, accountId, connectionId);
  await env.DB.prepare('UPDATE terminal_connection_credentials SET revoked_at_unix=? WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
    .bind(nowSeconds(), accountId, connectionId).run();
  return { connectionId };
}

/** Removing the instance cascades to its connections, credentials and codes. */
export async function removeMachine(env, accountId, connectionId) {
  const connection = await ownedConnection(env, accountId, connectionId);
  await env.DB.prepare('DELETE FROM terminal_instances WHERE account_id=? AND id=?').bind(accountId, connection.instance_id).run();
  return { connectionId };
}

/** Record a tunnel the daemon reports (or the user supplies) for a machine. */
export async function setMachineTunnel(env, accountId, connectionId, tunnel) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const metadata = parseJson(connection.provider_metadata_json, {});
  if (tunnel == null) delete metadata.tunnel;
  else {
    const publicUrl = endpointOrNull(tunnel.publicUrl);
    if (!publicUrl || !publicUrl.startsWith('https://')) fail('machine_tunnel_url_invalid');
    const provider = typeof tunnel.provider === 'string' && /^[a-z0-9_-]{1,40}$/.test(tunnel.provider) ? tunnel.provider : 'custom';
    metadata.tunnel = { provider, publicUrl, status: tunnel.status === 'stopped' ? 'stopped' : 'running', updatedAt: nowSeconds() };
  }
  await env.DB.prepare('UPDATE terminal_connections SET provider_metadata_json=?,updated_at=? WHERE account_id=? AND id=?')
    .bind(JSON.stringify(metadata), nowSeconds(), accountId, connectionId).run();
  return { connectionId, tunnel: metadata.tunnel || null };
}

/**
 * The paired daemon reports in with its own credential: a heartbeat plus an
 * optional tunnel address it started (or null once the tunnel stops).
 */
export async function reportMachine(env, credential, report = {}) {
  const identity = await authenticateMachine(env, credential);
  if (!identity) fail('machine_credential_invalid');
  const now = nowSeconds();
  const statements = [
    env.DB.prepare(`UPDATE terminal_connections SET health_status='healthy',health_checked_at=?,health_error=NULL,updated_at=?
      WHERE account_id=? AND id=?`).bind(now, now, identity.accountId, identity.connectionId),
    env.DB.prepare(`UPDATE terminal_instances SET last_seen_at=?,status='ready',updated_at=?
      WHERE account_id=? AND id=(SELECT instance_id FROM terminal_connections WHERE account_id=? AND id=?)`)
      .bind(now, now, identity.accountId, identity.accountId, identity.connectionId),
  ];
  await env.DB.batch(statements);
  if (report.tunnel !== undefined) await setMachineTunnel(env, identity.accountId, identity.connectionId, report.tunnel);
  return { connectionId: identity.connectionId, reportedAt: now };
}
