// Controller links select an existing account-owned execution host. They
// never enroll a daemon, mint credentials, grant OAuth scopes or authorize
// execution. The signed-in account and normal runtime policy still apply.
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

export async function issueControllerPairing(db, accountId, machines, connectionId, now = nowSeconds()) {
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
    ).bind('controller_' + hash, PROVIDER, hash, JSON.stringify({ accountId, ...target }), expiresAt, now).first();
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
export async function controllerPairingStatus(db, accountId, input, now = nowSeconds()) {
  const code = normalizeCode(input);
  if (!/^\d{8}$/.test(code)) fail('controller_code_invalid');
  const row = await db.prepare(
    "SELECT metadata_json,expires_at,consumed_at FROM oauth_state_nonces WHERE id=? AND provider=? AND json_extract(metadata_json,'$.accountId')=?"
  ).bind('controller_' + await digest(accountId, code), PROVIDER, accountId).first();
  if (row?.consumed_at) return { status: 'connected', device: JSON.parse(row.metadata_json).device || 'Another device' };
  return { status: row && row.expires_at > now ? 'waiting' : 'expired', device: null };
}

export async function redeemControllerPairing(db, accountId, machines, input, now = nowSeconds(), device = null) {
  const code = normalizeCode(input);
  if (!/^\d{8}$/.test(code)) fail('controller_code_invalid');
  const hash = await digest(accountId, code);
  const id = 'controller_' + hash;
  const row = await db.prepare(
    "SELECT metadata_json FROM oauth_state_nonces WHERE id=? AND provider=? AND state_hash=? AND consumed_at IS NULL AND expires_at>? AND json_extract(metadata_json,'$.accountId')=?"
  ).bind(id, PROVIDER, hash, now, accountId).first();
  if (!row) fail('controller_code_invalid_or_expired');
  const metadata = JSON.parse(row.metadata_json);
  const target = findTarget(machines, metadata.connectionId);
  if (target.instanceId !== metadata.instanceId) fail('controller_host_unavailable');
  // Conditional claim prevents simultaneous redemption and code replay.
  const consumed = await db.prepare(
    "UPDATE oauth_state_nonces SET consumed_at=?,metadata_json=? WHERE id=? AND provider=? AND state_hash=? AND consumed_at IS NULL AND expires_at>? AND metadata_json=? RETURNING id"
  ).bind(now, JSON.stringify({ ...metadata, device }), id, PROVIDER, hash, now, row.metadata_json).first();
  if (!consumed) fail('controller_code_invalid_or_expired');
  return target;
}
