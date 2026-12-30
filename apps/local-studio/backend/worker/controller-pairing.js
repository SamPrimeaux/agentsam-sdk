// Pairing grants one verified controller session access to one enrolled host.
// It never exposes daemon credentials or supersedes account execution policy.
const PROVIDER = 'identity.controller-pairing.v1';
export const CONTROLLER_PAIRING_TTL_SECONDS = 300;
// A person's own computer or a VM they enrolled; never a managed container.
const HOST_SUBSTRATES = new Set(['host', 'vm']);
const nowSeconds = () => Math.floor(Date.now() / 1000);
const fail = code => { throw Object.assign(new Error(code), { code }); };
const normalizeCode = input => String(input || '').trim().replace(/[- ]/g, '');
function randomCode() {
  // Rejection sampling for uniform eight-digit values, including leading zeros.
  const n = new Uint32Array(1);
  do { crypto.getRandomValues(n); } while (n[0] >= 4200000000);
  return String(n[0] % 100000000).padStart(8, '0');
}
async function digest(accountId, code) {
  const raw = new TextEncoder().encode(JSON.stringify([PROVIDER, accountId, code]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', raw)), byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function controllerSessionHash(sessionId) {
  if (typeof sessionId !== 'string' || !sessionId) fail('controller_session_required');
  return digest('session', sessionId);
}

export async function listControllerGrants(db, accountId, sessionId, manageAll = false) {
  const hash = await controllerSessionHash(sessionId);
  const { results } = await db.prepare(
    'SELECT id,connection_id,instance_id,device_name,created_at,controller_hash FROM agentsam_controller_grants WHERE account_id=? AND revoked_at IS NULL AND (?=1 OR issuer_hash=? OR controller_hash=?) ORDER BY created_at DESC'
  ).bind(accountId, Number(manageAll), hash, hash).all();
  return (results || []).map(({controller_hash, ...row}) => ({...row, current: controller_hash === hash}));
}

export async function revokeControllerGrant(db, accountId, sessionId, id, now = nowSeconds(), manageAll = false) {
  const hash = await controllerSessionHash(sessionId);
  const result = await db.prepare(
    'UPDATE agentsam_controller_grants SET revoked_at=? WHERE account_id=? AND id=? AND revoked_at IS NULL AND (?=1 OR issuer_hash=? OR controller_hash=?)'
  ).bind(now, accountId, id, Number(manageAll), hash, hash).run();
  if (!result.meta?.changes) fail('controller_grant_not_found');
}

export async function hasControllerGrant(db, accountId, sessionId, connectionId) {
  const hash = await controllerSessionHash(sessionId);
  return Boolean(await db.prepare(
    'SELECT id FROM agentsam_controller_grants WHERE account_id=? AND controller_hash=? AND connection_id=? AND revoked_at IS NULL'
  ).bind(accountId, hash, connectionId).first());
}

function findTarget(machines, connectionId) {
  for (const machine of machines) {
    const connection = (machine.connections || [machine]).find(c => c.connectionId === connectionId);
    if (connection && connection.runtimeAdapter === 'agentsamd' && connection.isActive &&
        connection.activeCredentials > 0 && connection.endpointUrl && HOST_SUBSTRATES.has(machine.substrate)) {
      return { instanceId: machine.instanceId, connectionId, name: machine.name };
    }
  }
  fail('controller_host_unavailable');
}

export async function issueControllerPairing(db, accountId, machines, connectionId, now = nowSeconds(), issuerSessionId) {
  const issuerHash = await controllerSessionHash(issuerSessionId);
  const target = findTarget(machines, connectionId);
  // Reuse the existing ephemeral identity nonce store, with a separate purpose
  // namespace. Never touch runtime enrollment or OAuth grants.
  await db.prepare('DELETE FROM oauth_state_nonces WHERE provider=? AND expires_at<=?').bind(PROVIDER, now).run();
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const hash = await digest(accountId, code);
    const expiresAt = now + CONTROLLER_PAIRING_TTL_SECONDS;
    const row = await db.prepare(
      'INSERT INTO oauth_state_nonces (id,provider,state_hash,metadata_json,expires_at,created_at) VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO NOTHING RETURNING id'
    ).bind('controller_' + hash, PROVIDER, hash, JSON.stringify({ accountId, ...target, issuerHash }), expiresAt, now).first();
    if (row) return { code, expiresAt, ...target };
  }
  fail('controller_code_unavailable');
}

/** Coarse, display-only name for the device that entered the code. */
export function controllerDeviceName(userAgent) {
  const ua = String(userAgent || '');
  return /iPhone/i.test(ua) ? 'iPhone' : /iPad/i.test(ua) ? 'iPad' : /Android/i.test(ua) ? 'Android device'
    : /Macintosh|Mac OS X/i.test(ua) ? 'Mac' : /Windows/i.test(ua) ? 'Windows PC' : /Linux|CrOS/i.test(ua) ? 'Linux computer'
    : 'Another device';
}

/** What the computer that shows the code should display next. */
export async function controllerPairingStatus(db, accountId, input, now = nowSeconds(), issuerSessionId) {
  const issuerHash = await controllerSessionHash(issuerSessionId);
  const code = normalizeCode(input);
  if (!/^\d{8}$/.test(code)) fail('controller_code_invalid');
  const row = await db.prepare(
    "SELECT metadata_json,expires_at,consumed_at FROM oauth_state_nonces WHERE id=? AND provider=? AND json_extract(metadata_json,'$.accountId')=?"
  ).bind('controller_' + await digest(accountId, code), PROVIDER, accountId).first();
  if (row && JSON.parse(row.metadata_json).issuerHash !== issuerHash) return { status: 'expired', device: null };
  if (row?.consumed_at) return { status: 'connected', device: JSON.parse(row.metadata_json).device || 'Another device' };
  return { status: row && row.expires_at > now ? 'waiting' : 'expired', device: null };
}

export async function redeemControllerPairing(db, accountId, machines, input, now = nowSeconds(), device = null, controllerSessionId) {
  const controllerHash = await controllerSessionHash(controllerSessionId);
  const code = normalizeCode(input);
  if (!/^\d{8}$/.test(code)) fail('controller_code_invalid');
  const attempt = await db.prepare(
    'INSERT INTO agentsam_controller_attempts(account_id,controller_hash,window_start,attempts) VALUES (?,?,?,1) ON CONFLICT(account_id,controller_hash) DO UPDATE SET attempts=CASE WHEN window_start<=excluded.window_start-60 THEN 1 ELSE attempts+1 END,window_start=CASE WHEN window_start<=excluded.window_start-60 THEN excluded.window_start ELSE window_start END RETURNING attempts'
  ).bind(accountId,controllerHash,now).first();
  if (Number(attempt?.attempts) > 10) fail('controller_rate_limited');
  const hash = await digest(accountId, code);
  const id = 'controller_' + hash;
  const row = await db.prepare(
    "SELECT metadata_json FROM oauth_state_nonces WHERE id=? AND provider=? AND state_hash=? AND consumed_at IS NULL AND expires_at>? AND json_extract(metadata_json,'$.accountId')=?"
  ).bind(id, PROVIDER, hash, now, accountId).first();
  if (!row) fail('controller_code_invalid_or_expired');
  const metadata = JSON.parse(row.metadata_json);
  if (!metadata.issuerHash || metadata.issuerHash === controllerHash) fail('controller_distinct_device_required');
  const target = findTarget(machines, metadata.connectionId);
  if (target.instanceId !== metadata.instanceId) fail('controller_host_unavailable');
  // D1 batch is transactional. The INSERT can only match this redemption's
  // unique claim; competing or replayed redemption cannot create a grant.
  const grantId = 'cgrant_' + crypto.randomUUID().replaceAll('-', '');
  const claimedMetadata = JSON.stringify({ ...metadata, device, claim: grantId });
  const writes = await db.batch([
    db.prepare(
      "UPDATE oauth_state_nonces SET consumed_at=?,metadata_json=? WHERE id=? AND provider=? AND state_hash=? AND consumed_at IS NULL AND expires_at>? AND metadata_json=?"
    ).bind(now, claimedMetadata, id, PROVIDER, hash, now, row.metadata_json),
    db.prepare(
      "INSERT INTO agentsam_controller_grants(id,account_id,connection_id,instance_id,controller_hash,issuer_hash,device_name,created_at) SELECT ?,?,?,?,?,?,?,? FROM oauth_state_nonces WHERE id=? AND metadata_json=? AND consumed_at=? ON CONFLICT(account_id,connection_id,controller_hash) DO UPDATE SET issuer_hash=excluded.issuer_hash,device_name=excluded.device_name,created_at=excluded.created_at,revoked_at=NULL"
    ).bind(grantId, accountId, target.connectionId, target.instanceId, controllerHash, metadata.issuerHash, device || 'Another device', now, id, claimedMetadata, now)
  ]);
  if (Number(writes[0]?.meta?.changes) !== 1 || Number(writes[1]?.meta?.changes) !== 1) fail('controller_code_invalid_or_expired');
  return target;
}

/** Enforce the grant on the selected host, never on a caller-provided name or lane. */
export async function authorizeControllerTarget(db, accountId, session, target) {
  if (session?.type === 'desktop') return;
  if (!target || target.runtime_adapter !== 'agentsamd' || !HOST_SUBSTRATES.has(target.substrate)) return;
  if (!await hasControllerGrant(db, accountId, session?.id, target.id)) {
    throw Object.assign(new Error('controller_pairing_required'), {code:'controller_pairing_required',status:403});
  }
}
