import {
  createAccountProviderCredentialResolver,
  storeAccountProviderSecret,
} from './provider-credential-runtime.js';
import { connectionDaemon, isProtocolDaemon, normalizeDaemonImplementation } from '../../../../packages/runtime-protocol/src/daemon.js';

/**
 * Machine pairing and control. A machine is an account-owned terminal instance
 * plus a connection. The daemon redeems a one-time code, installs a local
 * runtime token, and stays unavailable to remote execution until it reports a
 * publicly reachable HTTPS endpoint.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RUNTIME_TOKEN_PURPOSE = 'terminal.runtime';

function fail(code) { const error = new Error(code); error.code = code; throw error; }
/**
 * Enrollment-code expiry (Decision D, Dec 24 2026): every code is bounded.
 * Default 900 seconds; callers may explicitly request 300s–24h (provisioning
 * flows embedding a code in a VM startup script pass a longer bound). There
 * is no never-expire path: a pairing code is a standing invitation to mint a
 * machine credential, so it dies on schedule whether or not it is redeemed.
 * Legacy rows minted before this policy carry expires_at NULL; redemption
 * treats NULL as expired (see redeemMachineEnrollment) — prod audit showed
 * zero live codes, so no legitimate pairing depends on them.
 */
export const ENROLLMENT_DEFAULT_EXPIRY_SECONDS = 900;
export function enrollmentExpiry(input = {}, now = nowSeconds()) {
  const seconds = input.expiresInSeconds ?? input.expires_in_seconds;
  if (seconds == null) return now + ENROLLMENT_DEFAULT_EXPIRY_SECONDS;
  const value = Math.floor(Number(seconds));
  if (!Number.isFinite(value) || value < 300 || value > 86_400) fail('machine_enrollment_expiry_invalid');
  return now + value;
}
async function sha(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function randomToken(length) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return [...bytes].map(byte => ALPHABET[byte % ALPHABET.length]).join('');
}
const nowSeconds = () => Math.floor(Date.now() / 1000);
const newEnrollmentId = () => 'tenr_' + randomToken(16).toLowerCase();
// Keep the single account/connection authority. A stale code may be revoked
// even after a daemon has provisionally claimed it, until the credential swap
// commits. It cannot undo a newer rotation or resurrect a revoked connection.
function invalidateEnrollment(env, accountId, connectionId, now, state = 'superseded', extra = '', params = []) {
  return env.DB.prepare(`UPDATE terminal_enrollment_tokens
    SET consumed_at=COALESCE(consumed_at,?),metadata_json=json_set(metadata_json,'$.enrollment_state',?)
    WHERE account_id=? AND connection_id=?
      AND (consumed_at IS NULL OR json_extract(metadata_json,'$.enrollment_state')='claimed')${extra}`)
    .bind(now, state, accountId, connectionId, ...params);
}
function randomHexToken(bytes = 32) {
  return [...crypto.getRandomValues(new Uint8Array(bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
}
function cleanName(value, fallback) {
  const name = typeof value === 'string' ? value.trim().slice(0, 80) : '';
  return name || fallback;
}
function endpointOrNull(value) {
  if (value == null || value === '') return null;
  let url;
  try { url = new URL(String(value)); } catch { fail('machine_endpoint_invalid'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') fail('machine_endpoint_invalid');
  if (url.username || url.password || url.search || url.hash) fail('machine_endpoint_invalid');
  return url.toString().replace(/\/$/, '');
}
function normalizedHost(hostname) {
  return String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}
function isLoopbackHost(hostname) {
  const host = normalizedHost(hostname);
  return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '::' || host === '0.0.0.0' || /^127\./.test(host);
}
function isPrivateIpv4(host) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return false;
  const parts = host.split('.').map(Number);
  if (parts.some(part => part < 0 || part > 255)) return true;
  const [a, b] = parts;
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
    || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19))
    || a >= 224;
}
function isPrivateHost(hostname) {
  const host = normalizedHost(hostname);
  if (isPrivateIpv4(host)) return true;
  if (host.includes(':')) {
    return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe8')
      || host.startsWith('fe9') || host.startsWith('fea') || host.startsWith('feb')
      || host.startsWith('ff') || host.startsWith('::ffff:');
  }
  return host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')
    || host.endsWith('.home.arpa') || host === 'host.docker.internal' || !host.includes('.');
}
function remoteEndpointOrNull(value) {
  const endpoint = endpointOrNull(value);
  if (!endpoint) return null;
  const url = new URL(endpoint);
  if (isLoopbackHost(url.hostname)) return null;
  if (url.protocol !== 'https:') fail('machine_endpoint_https_required');
  if (isPrivateHost(url.hostname)) fail('machine_endpoint_not_public');
  return endpoint;
}

/** One freshness window for probe evidence everywhere (Settings, registry, runtime manager). */
export const MACHINE_HEALTH_FRESH_SECONDS = 300;

/**
 * Canonical machine identity vocabulary, shared with the CLI collector
 * (src/lib/terminal/machine-identity.js): macos|linux|windows,
 * arm64|x86_64|x86, hostname without the mDNS ".local" suffix. Legacy rows
 * written with raw os values (darwin, Sams-iMac.local, x64) normalize on read
 * so duplicate detection compares like with like.
 */
export function normalizeMachineHostname(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/[\u0000\r\n]/g, '').replace(/\.local$/i, '').replace(/\.$/, '') : '';
  return raw ? raw.slice(0, 120) : null;
}
export function normalizeMachinePlatform(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (['darwin', 'macos', 'mac', 'osx'].includes(raw)) return 'macos';
  if (['win32', 'windows', 'win'].includes(raw)) return 'windows';
  if (raw === 'linux') return 'linux';
  return null;
}
export function normalizeMachineArch(value) {
  const raw = typeof value === 'string' ? value.trim().toLowerCase().replace(/-/g, '_') : '';
  if (['arm64', 'aarch64'].includes(raw)) return 'arm64';
  if (['x64', 'x86_64', 'amd64'].includes(raw)) return 'x86_64';
  if (['ia32', 'i386', 'i686', 'x86'].includes(raw)) return 'x86';
  return null;
}
export function normalizeMachineHwModel(value) {
  const raw = typeof value === 'string' ? value.trim().replace(/[\u0000\r\n]/g, ' ').replace(/\s+/g, ' ') : '';
  if (!raw || ['unknown', 'to be filled by o.e.m.', 'system product name'].includes(raw.toLowerCase())) return null;
  return raw.slice(0, 128);
}
/** Normalized identity reported at pairing. Never a raw OS machine-id. */
export function normalizeMachineIdentity(input = {}) {
  return {
    hostname: normalizeMachineHostname(input.hostname),
    platform: normalizeMachinePlatform(input.platform),
    arch: normalizeMachineArch(input.arch),
    hwModel: normalizeMachineHwModel(input.hwModel ?? input.hw_model ?? input.model),
  };
}
/**
 * Duplicate-candidate key only. Identical models with the same hostname can
 * collide, so this suggests a merge for the owner to confirm; it never
 * merges or attaches anything by itself and is not a unique device id.
 */
export function machineIdentityKey(identity = {}) {
  const { hostname, platform, arch, hwModel } = normalizeMachineIdentity({
    hostname: identity.hostname, platform: identity.platform, arch: identity.arch,
    hwModel: identity.hwModel ?? identity.hw_model ?? identity.model,
  });
  if (!hostname || !platform) return null;
  return [hostname.toLowerCase(), platform, arch || '', (hwModel || '').toLowerCase()].join('|');
}

/**
 * Candidate match: hostname + platform must agree; arch and hardware model
 * must agree when both records report them (a legacy record missing hw_model
 * still matches its twin that has one).
 */
export function machineIdentitiesMatch(a = {}, b = {}) {
  const left = normalizeMachineIdentity({ ...a, hwModel: a.hwModel ?? a.hw_model ?? a.model });
  const right = normalizeMachineIdentity({ ...b, hwModel: b.hwModel ?? b.hw_model ?? b.model });
  if (!left.hostname || !left.platform) return false;
  if (left.hostname.toLowerCase() !== (right.hostname || '').toLowerCase()) return false;
  if (left.platform !== right.platform) return false;
  if (left.arch && right.arch && left.arch !== right.arch) return false;
  if (left.hwModel && right.hwModel && left.hwModel.toLowerCase() !== right.hwModel.toLowerCase()) return false;
  return true;
}

const STATUS_LABELS = {
  waiting_for_pairing: 'Waiting for pairing',
  not_paired: 'Not paired',
  credential_expired: 'Pairing expired',
  revoked: 'Access revoked',
  transport_retired: 'Transport retired',
  paired_local_only: 'Paired \u00b7 local only',
  disabled: 'Disabled',
  verified_online: 'Verified online',
  paired_not_verified: 'Paired \u00b7 not verified',
  probe_failed: 'Connection check failed',
};
/**
 * Server-owned status vocabulary. Enrollment (paired?), reachability
 * (remote endpoint / local only / disabled), verification (fresh execution
 * probe?) and heartbeat (last seen) are separate axes; the headline code is
 * derived from them once, here, so every surface tells the same story.
 * A heartbeat never proves health and "not verified" is never a catch-all
 * for paired-local, revoked, expired or probe-failed states.
 */
export function deriveMachineConnectionStatus(connection, { instanceStatus = null, lastSeenAt = null, now = nowSeconds() } = {}) {
  const retired = connection.transport === 'cloudflare_relay';
  const revoked = connection.healthError === 'machine_credentials_revoked';
  // Paired means a credential-bearing daemon connection holds a live
  // credential. Which implementation the daemon is (Go, Rust, ExecOS...)
  // does not change that; connections with no credential axis at all
  // (provider-discovered rows) are not "unpaired" for lacking one.
  const credentialBearing = connection.runtimeAdapter === 'agentsamd'
    || connection.authMode === 'connection_token'
    || Number(connection.activeCredentials || 0) > 0
    || Number(connection.expiredCredentials || 0) > 0;
  const credentialed = !credentialBearing || Number(connection.activeCredentials || 0) > 0;
  const enrollment = revoked ? 'revoked'
    : credentialed ? 'paired'
    : Number(connection.expiredCredentials || 0) > 0 ? 'credential_expired'
    : instanceStatus === 'provisioning' ? 'waiting_for_pairing' : 'not_paired';
  const reachability = retired ? 'retired'
    : !connection.endpointUrl ? 'local_only'
    : connection.isActive ? 'remote' : 'disabled';
  const probeFresh = connection.health === 'healthy' && connection.healthCheckedAt
    && now - connection.healthCheckedAt >= 0 && now - connection.healthCheckedAt <= MACHINE_HEALTH_FRESH_SECONDS;
  const verification = probeFresh ? 'verified'
    : ['degraded', 'unreachable'].includes(connection.health) && connection.endpointUrl ? 'probe_failed'
    : 'not_verified';
  const code = retired ? 'transport_retired'
    : enrollment !== 'paired' ? enrollment
    : reachability === 'local_only' ? 'paired_local_only'
    : reachability === 'disabled' ? 'disabled'
    : verification === 'verified' ? 'verified_online'
    : verification === 'probe_failed' ? 'probe_failed'
    : 'paired_not_verified';
  return {
    code,
    label: STATUS_LABELS[code],
    enrollment,
    reachability,
    verification,
    heartbeat: {
      lastSeenAt: lastSeenAt ?? null,
      fresh: Boolean(lastSeenAt && now - lastSeenAt >= 0 && now - lastSeenAt <= MACHINE_HEALTH_FRESH_SECONDS),
    },
  };
}
const STATUS_RANK = {
  // An active remote route with a failed probe must not be hidden by an inactive pairing-only route.
  verified_online: 0, paired_not_verified: 1, probe_failed: 2, paired_local_only: 3,
  disabled: 4, waiting_for_pairing: 5, credential_expired: 6, not_paired: 7,
  revoked: 8, transport_retired: 9,
};

function parseJson(text, fallback) {
  try { const value = JSON.parse(text); return value && typeof value === 'object' ? value : fallback; }
  catch { return fallback; }
}

async function resolveRuntimeToken(env, accountId, credentialRef) {
  if (!credentialRef) return null;
  try {
    const resolver = createAccountProviderCredentialResolver(env, accountId, {
      actor: 'agentsam:machine-lifecycle',
    });
    const credential = await resolver.resolveById({
      accountId,
      credentialId: credentialRef,
      purpose: RUNTIME_TOKEN_PURPOSE,
      actor: 'agentsam:machine-lifecycle',
    });
    return credential?.value || null;
  } catch {
    return null;
  }
}

async function revokeRemoteRuntime(env, endpointUrl, runtimeToken) {
  if (!endpointUrl || !runtimeToken) return false;
  try {
    const fetcher = env.RUNTIME_FETCH || fetch;
    const response = await fetcher(new URL('/v1/auth/revoke', endpointUrl), {
      method: 'POST',
      headers: { 'X-Agentsamd-Token': runtimeToken },
      signal: AbortSignal.timeout(3000),
    });
    return response.status === 204 || response.status === 200;
  } catch {
    // Server-side revocation is authoritative even when the machine is offline.
    // Managed expose sessions also stop when the next heartbeat is rejected.
    return false;
  }
}

function deactivateVaultCredential(env, accountId, credentialRef, now = nowSeconds()) {
  if (!credentialRef) return null;
  return env.DB.prepare('UPDATE user_secrets SET is_active=0,updated_at=? WHERE id=? AND account_id=?')
    .bind(now, credentialRef, accountId);
}

/** Create an AgentSam runtime connection, optionally attached to an existing machine identity. */
export async function mintMachineEnrollment(env, accountId, input = {}) {
  if (!accountId) fail('machine_account_required');
  const requestedInstanceId = String(input.instanceId || input.instance_id || '').trim();
  const runtimeName = String(input.runtimeName || input.runtime_name || '').trim();
  if (runtimeName && (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(runtimeName) || runtimeName.length > 64)) {
    fail('machine_runtime_name_invalid');
  }
  const executionLane = String(input.executionLane || input.execution_lane || 'local').trim().toLowerCase();
  const substrate = String(input.substrate || input.machineType || 'host').trim().toLowerCase();
  if (!['local', 'remote', 'sandbox'].includes(executionLane)) fail('machine_execution_lane_invalid');
  if (!['host', 'vm', 'container', 'sandbox'].includes(substrate)) fail('machine_substrate_invalid');
  if (executionLane === 'sandbox' && substrate === 'host') fail('machine_sandbox_requires_isolated_substrate');

  let instanceId = requestedInstanceId;
  let name = cleanName(input.name, 'My computer');
  let existingInstance = null;
  if (instanceId) {
    existingInstance = await env.DB.prepare(`SELECT id,name,status,substrate FROM terminal_instances
      WHERE account_id=? AND id=? LIMIT 1`).bind(accountId, instanceId).first();
    if (!existingInstance) fail('machine_not_found');
    name = cleanName(input.name, existingInstance.name || 'My computer');
  } else {
    instanceId = 'tinst_' + randomToken(16).toLowerCase();
  }

  // A physical machine gets one instance identity. Its AgentSam daemon is a
  // transport connection attached to that identity, not another machine.
  const runtimeMetadata = {
    execution_lane: executionLane, machine_runtime: 'agentsamd', substrate,
    ...(runtimeName ? { runtime_name: runtimeName } : {}),
  };
  const connectionName = runtimeName || name;
  let existingAgentConnection = null;
  if (existingInstance) {
    existingAgentConnection = await env.DB.prepare(`SELECT c.id,c.is_default,c.credential_ref,c.health_error,
        (SELECT COUNT(*) FROM terminal_connection_credentials k
          WHERE k.account_id=c.account_id AND k.connection_id=c.id) AS previous_credentials
      FROM terminal_connections c
      WHERE c.account_id=? AND c.instance_id=? AND c.runtime_adapter='agentsamd'
        AND COALESCE(json_extract(c.provider_metadata_json,'$.runtime_name'),'')=?
      ORDER BY c.updated_at DESC LIMIT 1`).bind(accountId, instanceId, runtimeName).first();
    if (Number(existingAgentConnection?.previous_credentials || 0) > 0 || existingAgentConnection?.credential_ref
      || existingAgentConnection?.health_error === 'machine_credentials_revoked') {
      // Enrollment only creates a new or as-yet-unpaired runtime. A previously
      // paired connection (including disabled, expired or revoked) must be
      // recovered by exact, explicit rotation (POST /api/machines/:id/rotate).
      const error = new Error('machine_runtime_already_paired');
      error.code = 'machine_runtime_already_paired';
      error.connectionId = existingAgentConnection.id;
      error.instanceId = instanceId;
      throw error;
    }
  }

  // A named runtime has a stable connection ID so concurrent first enrollments
  // cannot create two connections for the same account, machine and runtime.
  const connectionId = existingAgentConnection?.id || 'conn_' + (runtimeName
    ? (await sha(JSON.stringify([accountId, instanceId, runtimeName]))).slice(0, 32)
    : randomToken(16).toLowerCase());
  const code = 'agsm-' + randomToken(4) + '-' + randomToken(4) + '-' + randomToken(4);
  const enrollmentId = newEnrollmentId();
  // Single-use, bounded expiry by default (900s), superseded on re-issue:
  // minting a fresh code for a connection kills every outstanding code for
  // that connection in the same batch, so at most one live code exists.
  const expiresAt = enrollmentExpiry(input);
  const [instanceDefault, laneDefault] = await Promise.all([
    env.DB.prepare(`SELECT COUNT(*) AS n FROM terminal_connections
      WHERE account_id=? AND instance_id=? AND is_default=1 AND id<>?`)
      .bind(accountId, instanceId, connectionId).first(),
    env.DB.prepare(`SELECT COUNT(*) AS n FROM terminal_connections
      WHERE account_id=? AND is_default=1
        AND json_extract(provider_metadata_json,'$.execution_lane')=? AND id<>?`)
      .bind(accountId, executionLane, connectionId).first(),
  ]);
  const isDefault = Number(instanceDefault?.n || 0) === 0 && Number(laneDefault?.n || 0) === 0 ? 1 : 0;
  const statements = [];
  if (!existingInstance) {
    statements.push(env.DB.prepare(`INSERT INTO terminal_instances(id,account_id,name,provider,substrate,provider_product,status,metadata_json)
      VALUES (?,?,?,'agentsam',?,'agentsamd','provisioning',?)`)
      .bind(instanceId, accountId, name, substrate, JSON.stringify({ execution_lane: executionLane })));
  }
  const issueNow = nowSeconds();
  // Check again inside the batch: a redeem could have committed since the
  // initial read. A normal enrollment must never replace an existing credential.
  const noPriorCredential = `NOT EXISTS(SELECT 1 FROM terminal_connection_credentials
    WHERE account_id=? AND connection_id=?)
    AND NOT EXISTS(SELECT 1 FROM terminal_connections
      WHERE account_id=? AND id=? AND health_error='machine_credentials_revoked')`;
  const unpairedParams = [accountId, connectionId, accountId, connectionId];
  if (existingAgentConnection) {
    statements.push(invalidateEnrollment(env, accountId, connectionId, issueNow,
      'superseded', ' AND ' + noPriorCredential, unpairedParams));
    statements.push(env.DB.prepare(`UPDATE terminal_connections SET name=?,runtime_adapter='agentsamd',transport='pairing',
      endpoint_url=NULL,auth_mode='connection_token',is_default=?,is_active=0,priority=50,health_status='unknown',
      health_checked_at=NULL,health_error=NULL,provider_metadata_json=?,updated_at=?
      WHERE account_id=? AND id=? AND instance_id=? AND ${noPriorCredential}`)
      .bind(connectionName, isDefault, JSON.stringify(runtimeMetadata), issueNow, accountId, connectionId, instanceId, ...unpairedParams));
  } else {
    statements.push(env.DB.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority,provider_metadata_json)
      VALUES (?,?,?,?,'agentsamd','pairing','connection_token',?,0,50,?)`)
      .bind(connectionId, accountId, instanceId, connectionName, isDefault, JSON.stringify(runtimeMetadata)));
  }
  statements.push(env.DB.prepare(`INSERT INTO terminal_enrollment_tokens(id,token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at)
    SELECT ?,?,?,?,?,?,? WHERE ${noPriorCredential}`)
    .bind(enrollmentId, await sha(code), accountId, instanceId, connectionId, accountId, expiresAt, ...unpairedParams));
  const results = await env.DB.batch(statements);
  if (Number(results.at(-1)?.meta?.changes || 0) !== 1) {
    const error = new Error('machine_runtime_already_paired');
    error.code = 'machine_runtime_already_paired';
    error.connectionId = connectionId;
    error.instanceId = instanceId;
    throw error;
  }
  return { accountId, enrollmentId, instanceId, connectionId, name, runtimeName: runtimeName || null, code, expiresAt, attachedToExistingMachine: Boolean(existingInstance) };
}

/** The daemon trades the code for its machine credential and local runtime token. */
export async function redeemMachineEnrollment(env, input = {}) {
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  if (!code) fail('machine_code_required');
  const endpointUrl = remoteEndpointOrNull(input.endpointUrl);
  const hash = await sha(code);
  const now = nowSeconds();
  // New clients bind the exact account and device selected by the user.
  // A mismatched command does not burn the legitimate owner's code, nor
  // reveal which account or connection a supplied code belongs to.
  const expected = [input.accountId, input.instanceId, input.connectionId].map(value => {
    if (value == null) return null; // compatibility with older clients
    if (typeof value !== 'string' || !value.trim() || value.length > 160) fail('machine_code_invalid_or_used');
    return value;
  });
  // Atomic single-use claim, bound to the token row's account/instance/
  // connection: the connection must still belong to that account and
  // instance, must not be revoked or superseded, and the code must carry a
  // live expiry. Legacy NULL-expiry codes are treated as expired (Decision
  // D): they predate bounded enrollment and must be re-issued, never
  // redeemed. The conditional UPDATE is the race gate — concurrent
  // redeemers and revoke/redeem races serialize on consumed_at.
  const claimed = await env.DB.prepare(
    `UPDATE terminal_enrollment_tokens SET consumed_at=?,metadata_json=json_set(metadata_json,'$.enrollment_state','claimed')
      WHERE token_hash=? AND consumed_at IS NULL
        AND expires_at IS NOT NULL AND expires_at>?
        AND (? IS NULL OR account_id=?) AND (? IS NULL OR instance_id=?) AND (? IS NULL OR connection_id=?)
        AND EXISTS (SELECT 1 FROM terminal_connections c
          WHERE c.account_id=terminal_enrollment_tokens.account_id
            AND c.id=terminal_enrollment_tokens.connection_id
            AND c.instance_id=terminal_enrollment_tokens.instance_id
            AND COALESCE(c.health_error,'')<>'machine_credentials_revoked'
            AND json_extract(c.provider_metadata_json,'$.superseded_by') IS NULL)
        AND EXISTS (SELECT 1 FROM terminal_instances i
          WHERE i.account_id=terminal_enrollment_tokens.account_id
            AND i.id=terminal_enrollment_tokens.instance_id)`)
    .bind(now, hash, now, ...expected.flatMap(value => [value, value])).run();
  if (Number(claimed?.meta?.changes || 0) !== 1) {
    // Classify truthfully for the code holder: expired/legacy, revoked or
    // superseded connection, or plain invalid/used. Unknown codes stay
    // indistinguishable from used ones.
    const state = await env.DB.prepare(`
      SELECT t.consumed_at,t.expires_at,c.health_error,
        json_extract(c.provider_metadata_json,'$.superseded_by') AS superseded_by
        FROM terminal_enrollment_tokens t
        LEFT JOIN terminal_connections c
          ON c.account_id=t.account_id AND c.id=t.connection_id AND c.instance_id=t.instance_id
       WHERE t.token_hash=? AND (? IS NULL OR t.account_id=?) AND (? IS NULL OR t.instance_id=?) AND (? IS NULL OR t.connection_id=?) LIMIT 1`).bind(hash, ...expected.flatMap(value => [value, value])).first();
    if (state && state.consumed_at == null && (state.expires_at == null || state.expires_at <= now)) {
      fail('machine_code_expired');
    }
    if (state && state.consumed_at == null && state.health_error === 'machine_credentials_revoked') {
      fail('machine_code_revoked');
    }
    if (state && state.consumed_at == null && state.superseded_by) {
      fail('machine_code_superseded');
    }
    fail('machine_code_invalid_or_used');
  }
  const token = await env.DB.prepare(`
    SELECT t.id AS enrollment_id,t.account_id,t.instance_id,t.connection_id,c.credential_ref,c.endpoint_url,c.runtime_adapter,c.provider_metadata_json,
      i.hostname AS instance_hostname,i.platform AS instance_platform,i.arch AS instance_arch,
      i.hw_model AS instance_hw_model,i.substrate AS instance_substrate,i.metadata_json AS instance_metadata_json
      FROM terminal_enrollment_tokens t
      JOIN terminal_connections c ON c.account_id=t.account_id AND c.id=t.connection_id AND c.instance_id=t.instance_id
      JOIN terminal_instances i ON i.account_id=t.account_id AND i.id=t.instance_id
     WHERE t.token_hash=? AND t.consumed_at=? AND json_extract(t.metadata_json,'$.enrollment_state')='claimed'
       AND (? IS NULL OR t.account_id=?) AND (? IS NULL OR t.instance_id=?) AND (? IS NULL OR t.connection_id=?)
     LIMIT 1`).bind(hash, now, ...expected.flatMap(value => [value, value])).first();
  if (!token?.account_id || !token?.connection_id) {
    // A concurrent owner-confirmed merge may have retargeted the enrollment
    // between claim and read. Preserve the code only if this exact claim still
    // exists; a superseded/revoked claim remains unusable.
    await env.DB.prepare(`UPDATE terminal_enrollment_tokens SET consumed_at=NULL,metadata_json=json_remove(metadata_json,'$.enrollment_state')
      WHERE token_hash=? AND consumed_at=? AND json_extract(metadata_json,'$.enrollment_state')='claimed'`).bind(hash, now).run();
    fail('machine_code_invalid_or_used');
  }

  const metadata = parseJson(token.provider_metadata_json, {});
  const namedRuntime = Boolean(metadata.runtime_name);
  const previousRuntimeToken = await resolveRuntimeToken(env, token.account_id, token.credential_ref);
  const credential = 'agsc_' + randomToken(40);
  const runtimeToken = randomHexToken(32);
  const capabilities = input.capabilities && typeof input.capabilities === 'object' && !Array.isArray(input.capabilities)
    ? input.capabilities : {};
  // The enrolling daemon describes itself (implementation + language, e.g.
  // agentsamd/go today, agentsamd/rust when it reaches parity). Record it
  // in connection metadata so every surface honors the real daemon type
  // instead of assuming the Go binary. Unknown daemons are preserved as
  // custom entries with no assumed capabilities.
  const daemon = normalizeDaemonImplementation(input.daemon || input);
  const daemonMetadata = daemon ? {
    daemon_implementation: daemon.id, implementation: daemon.implementation || daemon.id,
    language: daemon.language, kind: daemon.kind, protocol: daemon.protocol,
  } : null;
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '') || null;
  // Normalized identity for both named and unnamed runtimes. A named runtime
  // (e.g. a container on this host) only fills identity the host record is
  // missing; it never overwrites the host's own hostname/platform. An unnamed
  // pairing is the host reporting itself, so its report wins, but a missing
  // field never erases a known one.
  const reported = normalizeMachineIdentity(input);
  const existingIdentity = normalizeMachineIdentity({
    hostname: token.instance_hostname, platform: token.instance_platform,
    arch: token.instance_arch, hwModel: token.instance_hw_model,
  });
  const identity = Object.fromEntries(Object.keys(reported).map((field) => [
    field, namedRuntime ? (existingIdentity[field] ?? reported[field]) : (reported[field] ?? existingIdentity[field]),
  ]));
  const identityKey = machineIdentityKey(identity);
  const instanceMetadata = parseJson(token.instance_metadata_json, {});
  if (identityKey) {
    instanceMetadata.identity = { key: identityKey, ...identity, source: 'pairing_report', unique: false };
  }
  let runtimeCredential = null;
  // D1 executes every guarded swap statement in one atomic batch. Rotation,
  // revocation or re-issue may invalidate a provisional claim while Vault
  // stores the candidate secret; in that case, no active credential or
  // runtime connection may be altered by this stale redemption.
  const claimGuard = `EXISTS(SELECT 1 FROM terminal_enrollment_tokens
    WHERE token_hash=? AND consumed_at=? AND account_id=? AND instance_id=? AND connection_id=?
      AND json_extract(metadata_json,'$.enrollment_state')='claimed'
      AND EXISTS (SELECT 1 FROM terminal_connections c WHERE c.account_id=terminal_enrollment_tokens.account_id AND c.id=terminal_enrollment_tokens.connection_id AND c.instance_id=terminal_enrollment_tokens.instance_id AND COALESCE(c.health_error,'')<>'machine_credentials_revoked' AND json_extract(c.provider_metadata_json,'$.superseded_by') IS NULL))`;
  const claimParams = [hash, now, token.account_id, token.instance_id, token.connection_id];
  try {
    runtimeCredential = await storeAccountProviderSecret(env, token.account_id, {
      provider: 'agentsamd',
      secretName: `machine-${token.connection_id}-runtime-${randomToken(8).toLowerCase()}`,
      value: runtimeToken,
      kind: 'app_secret',
      secretType: 'token',
      description: `Local runtime authentication for ${identity.hostname || 'paired machine'}`,
      purpose: RUNTIME_TOKEN_PURPOSE,
      resourceScope: token.connection_id,
      scopes: ['terminal.execute'],
      actor: 'agentsam:machine-pairing',
    });
    const statements = [
      env.DB.prepare(`UPDATE terminal_connection_credentials SET revoked_at_unix=? WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL AND ${claimGuard}`)
        .bind(now, token.account_id, token.connection_id, ...claimParams),
      env.DB.prepare(`INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix,rotated_from_id,metadata_json,scopes_json)
        SELECT ?,?,?,?,(SELECT k.id FROM terminal_connection_credentials k WHERE k.account_id=? AND k.connection_id=?
          ORDER BY k.created_at_unix DESC,k.rowid DESC LIMIT 1),?,? WHERE ${claimGuard}`)
        .bind(token.account_id, token.connection_id, await sha(credential), credential.slice(0, 9),
          token.account_id, token.connection_id, JSON.stringify({ enrollment_id: token.enrollment_id }), JSON.stringify(['terminal.execute', 'terminal.read', 'terminal.machine.tunnel']), ...claimParams),
      namedRuntime
        ? env.DB.prepare(`UPDATE terminal_instances SET hostname=?,platform=?,arch=?,hw_model=?,metadata_json=?,
            status='ready',last_seen_at=?,updated_at=? WHERE account_id=? AND id=? AND ${claimGuard}`)
          .bind(identity.hostname, identity.platform, identity.arch, identity.hwModel,
            JSON.stringify(instanceMetadata), now, now, token.account_id, token.instance_id, ...claimParams)
        : env.DB.prepare(`UPDATE terminal_instances SET hostname=?,platform=?,arch=?,hw_model=?,default_shell=?,capabilities_json=?,metadata_json=?,
          status='ready',last_seen_at=?,updated_at=? WHERE account_id=? AND id=? AND ${claimGuard}`)
          .bind(identity.hostname, identity.platform, identity.arch, identity.hwModel, text(input.defaultShell, 200),
            JSON.stringify(capabilities), JSON.stringify(instanceMetadata), now, now, token.account_id, token.instance_id, ...claimParams),
      env.DB.prepare(`UPDATE terminal_connections SET runtime_adapter='agentsamd',transport=?,endpoint_url=?,credential_ref=?,auth_mode='connection_token',
        is_active=?,health_status=?,health_checked_at=NULL,health_error=?,updated_at=? WHERE account_id=? AND id=? AND ${claimGuard}`)
        .bind(endpointUrl ? 'direct_https' : 'pairing', endpointUrl, runtimeCredential.credentialId,
          endpointUrl ? 1 : 0, endpointUrl ? 'unknown' : 'unreachable',
          endpointUrl ? null : 'machine_endpoint_required', now, token.account_id, token.connection_id, ...claimParams),
    ];
    statements.push(env.DB.prepare(`UPDATE terminal_connections SET provider_metadata_json=?
      WHERE account_id=? AND id=? AND ${claimGuard}`)
      .bind(JSON.stringify({
        ...metadata, capabilities,
        ...(daemonMetadata ? { daemon: daemonMetadata } : {}),
        ...(namedRuntime ? { identity: { ...reported, key: machineIdentityKey(reported) } } : {}),
      }), token.account_id, token.connection_id, ...claimParams));
    if (token.credential_ref) statements.push(env.DB.prepare(`UPDATE user_secrets SET is_active=0,updated_at=? WHERE id=? AND account_id=? AND ${claimGuard}`)
      .bind(now, token.credential_ref, token.account_id, ...claimParams));
    statements.push(env.DB.prepare(`UPDATE terminal_enrollment_tokens
      SET metadata_json=json_set(metadata_json,'$.enrollment_state','redeemed')
      WHERE token_hash=? AND consumed_at=? AND account_id=? AND instance_id=? AND connection_id=?
        AND json_extract(metadata_json,'$.enrollment_state')='claimed'
        AND EXISTS (SELECT 1 FROM terminal_connections c WHERE c.account_id=terminal_enrollment_tokens.account_id AND c.id=terminal_enrollment_tokens.connection_id AND c.instance_id=terminal_enrollment_tokens.instance_id AND COALESCE(c.health_error,'')<>'machine_credentials_revoked' AND json_extract(c.provider_metadata_json,'$.superseded_by') IS NULL)`)
      .bind(...claimParams));
    const committed = await env.DB.batch(statements);
    if (Number(committed[1]?.meta?.changes || 0) !== 1 || Number(committed.at(-1)?.meta?.changes || 0) !== 1) fail('machine_code_invalid_or_used');
    // The new daemon is authoritative now; best-effort revoke the previous
    // runtime token after the account-side credential swap has committed.
    if (token.credential_ref && token.endpoint_url) {
      await revokeRemoteRuntime(env, token.endpoint_url, previousRuntimeToken);
    }
  } catch (error) {
    if (runtimeCredential?.credentialId) {
      try { await deactivateVaultCredential(env, token.account_id, runtimeCredential.credentialId, now)?.run(); }
      catch { /* best-effort cleanup of an orphaned Vault secret */ }
    }
    if (error?.code !== 'machine_code_revoked' && error?.code !== 'machine_code_superseded') {
    try {
      await env.DB.prepare(`UPDATE terminal_enrollment_tokens SET consumed_at=NULL,metadata_json=json_remove(metadata_json,'$.enrollment_state')
        WHERE token_hash=? AND consumed_at=? AND json_extract(metadata_json,'$.enrollment_state')='claimed'`)
        .bind(hash, now).run();
    } catch { /* preserve the original pairing failure */ }
    }
    throw error;
  }
  // Suggest, never silently attach: another host record with the same
  // normalized identity may be this same computer (or an identical twin).
  // The owner confirms a merge in Settings; pairing itself changes nothing.
  let possibleDuplicateInstanceIds = [];
  if (identityKey) {
    const others = await env.DB.prepare(`SELECT id,hostname,platform,arch,hw_model FROM terminal_instances
      WHERE account_id=? AND id<>? AND substrate=?`).bind(token.account_id, token.instance_id, token.instance_substrate).all();
    possibleDuplicateInstanceIds = (others.results || [])
      .filter((row) => machineIdentitiesMatch(identity, row)).map((row) => row.id);
  }
  return { accountId: token.account_id, enrollmentId: token.enrollment_id, connectionId: token.connection_id, instanceId: token.instance_id, credential, runtimeToken, endpointUrl, possibleDuplicateInstanceIds };
}

/**
 * Liveness write coalescing (10k load budget): daemons heartbeat every
 * 30s, but consumers only treat last_seen as fresh within
 * MACHINE_HEALTH_FRESH_SECONDS (300s). Writing last_seen/last_used on
 * every beat is 2 writes/30s/machine into D1's single writer for
 * granularity nobody reads. Conditional updates coalesce to one write
 * per 120s per field; status transitions still write immediately.
 */
export const MACHINE_LIVENESS_WRITE_COALESCE_SECONDS = 120;

/** Verify the credential the daemon presents on later calls. */
export async function authenticateMachine(env, credential) {
  if (typeof credential !== 'string' || !credential) return null;
  const now = nowSeconds();
  const row = await env.DB.prepare(
    `SELECT id,account_id,connection_id,scopes_json FROM terminal_connection_credentials
     WHERE credential_hash=? AND revoked_at_unix IS NULL AND (expires_at_unix IS NULL OR expires_at_unix>?)`)
    .bind(await sha(credential), now).first();
  if (!row) return null;
  await env.DB.prepare(
    `UPDATE terminal_connection_credentials SET last_used_at_unix=?
     WHERE id=? AND (last_used_at_unix IS NULL OR last_used_at_unix<?)`)
    .bind(now, row.id, now - MACHINE_LIVENESS_WRITE_COALESCE_SECONDS).run();
  return { accountId: row.account_id, connectionId: row.connection_id, restricted: row.scopes_json == null, scopes: row.scopes_json == null ? [] : JSON.parse(row.scopes_json) };
}

export async function listMachines(env, accountId) {
  const now = nowSeconds();
  const rows = await env.DB.prepare(`SELECT i.id AS instance_id,i.name AS instance_name,i.provider,i.substrate,i.provider_product,i.status,i.hostname,i.platform,i.arch,i.hw_model,
      i.capabilities_json,i.last_seen_at,i.metadata_json,c.id AS connection_id,c.name AS connection_name,c.runtime_adapter,c.transport,c.endpoint_url,c.is_default,c.is_active,
      c.priority,c.health_status,c.health_checked_at,c.health_error,c.provider_metadata_json,c.auth_mode,
      (SELECT COUNT(*) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id AND k.revoked_at_unix IS NULL AND (k.expires_at_unix IS NULL OR k.expires_at_unix>?)) AS active_credentials,
      (SELECT COUNT(*) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id AND k.revoked_at_unix IS NULL AND k.expires_at_unix IS NOT NULL AND k.expires_at_unix<=?) AS expired_credentials,
      (SELECT MAX(last_used_at_unix) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id) AS credential_last_used,
      (SELECT json_extract(k.metadata_json,'$.enrollment_id') FROM terminal_connection_credentials k
        WHERE k.connection_id=c.id AND k.account_id=c.account_id AND k.revoked_at_unix IS NULL
          AND (k.expires_at_unix IS NULL OR k.expires_at_unix>?)
        ORDER BY k.created_at_unix DESC,k.id DESC LIMIT 1) AS active_enrollment_id
    FROM terminal_instances i JOIN terminal_connections c ON c.instance_id=i.id AND c.account_id=i.account_id
    WHERE i.account_id=? ORDER BY i.name,c.priority,c.name,c.id`).bind(now, now, now, accountId).all();
  const machines = new Map();
  for (const row of rows.results || []) {
    let machine = machines.get(row.instance_id);
    if (!machine) {
      // Legacy rows normalize on read (darwin -> macos, host.local -> host)
      // so every surface and duplicate detection share one vocabulary.
      const identity = normalizeMachineIdentity({
        hostname: row.hostname, platform: row.platform, arch: row.arch, hwModel: row.hw_model,
      });
      machine = {
        instanceId: row.instance_id,
        name: row.instance_name || row.connection_name,
        provider: row.provider,
        substrate: row.substrate,
        providerProduct: row.provider_product,
        status: row.status,
        hostname: identity.hostname,
        platform: identity.platform,
        arch: identity.arch,
        hwModel: identity.hwModel,
        identityKey: machineIdentityKey(identity),
        capabilities: parseJson(row.capabilities_json, {}),
        lastSeenAt: row.last_seen_at,
        connections: [],
      };
      machines.set(row.instance_id, machine);
    }
    const metadata = parseJson(row.provider_metadata_json, {});
    const instanceMetadata = parseJson(row.metadata_json, {});
    // During migration, retired relay rows must not advertise a live transport.
    const retiredRelay = row.transport === 'cloudflare_relay';
    const connection = {
      connectionId: row.connection_id,
      name: row.connection_name,
      runtimeName: metadata.runtime_name || null,
      substrate: metadata.substrate || row.substrate,
      capabilities: metadata.capabilities || machine.capabilities,
      runtimeAdapter: row.runtime_adapter,
      authMode: row.auth_mode || null,
      // Which daemon implementation serves this connection (Go agentsamd,
      // Rust foundation, ExecOS, sandbox worker, ...). Derived from stored
      // metadata/adapter; naming it never grants capabilities.
      daemon: connectionDaemon({
        runtime_adapter: row.runtime_adapter,
        metadata: { daemon: metadata.daemon || null },
      }),
      transport: row.transport,
      endpointUrl: row.endpoint_url,
      executionLane: metadata.execution_lane || instanceMetadata.execution_lane || null,
      isDefault: row.is_default === 1,
      isActive: !retiredRelay && row.is_active === 1,
      priority: row.priority,
      // Stored health is evidence with a timestamp, not a badge: a healthy
      // value with no fresh probe behind it reads as unknown.
      health: retiredRelay ? 'unreachable'
        : row.health_status === 'healthy' && (!row.health_checked_at || now - row.health_checked_at > MACHINE_HEALTH_FRESH_SECONDS)
          ? 'unknown' : row.health_status,
      healthCheckedAt: row.health_checked_at,
      healthError: retiredRelay ? 'transport_retired' : (row.health_error || null),
      tunnel: metadata.tunnel || null,
      activeCredentials: Number(row.active_credentials || 0),
      expiredCredentials: Number(row.expired_credentials || 0),
      credentialLastUsed: row.credential_last_used,
      activeEnrollmentId: row.active_enrollment_id || null,
    };
    connection.connectionStatus = deriveMachineConnectionStatus(connection, {
      instanceStatus: row.status, lastSeenAt: row.last_seen_at, now,
    });
    machine.connections.push(connection);
  }
  const list = [...machines.values()];
  // Duplicate candidates: same substrate + same normalized identity key.
  // A suggestion for owner-confirmed merge, never proof of sameness.
  for (const machine of list) {
    machine.possibleDuplicateInstanceIds = machine.identityKey
      ? list.filter((other) => other.instanceId !== machine.instanceId
          && other.substrate === machine.substrate && machineIdentitiesMatch(machine, other))
        .map((other) => other.instanceId)
      : [];
  }
  return list.map((machine) => {
    machine.connections.sort((a, b) => {
      // Primary connection: a protocol-speaking machine daemon first,
      // then any other dispatchable daemon, then the rest. Implementation
      // language never enters the ranking.
      const rank = (c) => isProtocolDaemon(c) ? 0 : c.daemon?.dispatchable ? 1 : 2;
      const aAgent = rank(a);
      const bAgent = rank(b);
      return aAgent - bAgent || Number(b.isDefault) - Number(a.isDefault)
        || Number(b.isActive) - Number(a.isActive) || a.priority - b.priority;
    });
    const primary = machine.connections[0];
    // Device rollup is the best connection's status, so a healthy second
    // connection is never hidden behind a stale primary row.
    const best = [...machine.connections].sort((a, b) =>
      STATUS_RANK[a.connectionStatus.code] - STATUS_RANK[b.connectionStatus.code]
      || Number(b.isDefault) - Number(a.isDefault) || a.priority - b.priority)[0];
    return {
      ...machine,
      deviceStatus: best.connectionStatus,
      bestConnectionId: best.connectionId,
      connectionId: primary.connectionId,
      runtimeAdapter: primary.runtimeAdapter,
      transport: primary.transport,
      endpointUrl: primary.endpointUrl,
      executionLane: primary.executionLane,
      isDefault: primary.isDefault,
      isActive: primary.isActive,
      machineIsActive: machine.connections.some((connection) => connection.isActive),
      priority: primary.priority,
      health: primary.health,
      healthCheckedAt: primary.healthCheckedAt,
      healthError: primary.healthError,
      tunnel: primary.tunnel,
      activeCredentials: primary.activeCredentials,
      expiredCredentials: primary.expiredCredentials,
      credentialLastUsed: primary.credentialLastUsed,
      activeEnrollmentId: primary.activeEnrollmentId,
    };
  });
}


/**
 * Owner-confirmed merge of two records for the same physical machine.
 * Never automatic: identity keys only suggest candidates, because identical
 * machines can share a hostname and model. Every connection, credential,
 * session, job, port forward, enrollment token and instance-bound API
 * credential of the duplicate is repointed to the survivor in one batch;
 * credentials themselves are preserved untouched, so a daemon paired under
 * the duplicate keeps authenticating and learns the survivor instance id
 * from its next report. Defaults that would collide are demoted. The
 * duplicate record itself is NOT deleted: it stays as an aligned alias
 * (metadata merged_into + status stopped, no connections), so history and
 * external references to its id remain resolvable. Deployed/built records
 * are registered and aligned, never orphan-deleted.
 */
export async function mergeMachines(env, accountId, { survivorInstanceId, duplicateInstanceId } = {}) {
  const survivorId = String(survivorInstanceId || '').trim();
  const duplicateId = String(duplicateInstanceId || '').trim();
  if (!survivorId || !duplicateId) fail('machine_merge_instance_required');
  if (survivorId === duplicateId) fail('machine_merge_same_instance');
  const instances = await env.DB.prepare(`SELECT id,name,substrate,status,hostname,platform,arch,hw_model,
      default_shell,last_seen_at,metadata_json FROM terminal_instances
    WHERE account_id=? AND id IN (?,?)`).bind(accountId, survivorId, duplicateId).all();
  const byId = new Map((instances.results || []).map((row) => [row.id, row]));
  const survivor = byId.get(survivorId);
  const duplicate = byId.get(duplicateId);
  if (!survivor || !duplicate) fail('machine_not_found');
  if (survivor.substrate !== duplicate.substrate) fail('machine_merge_substrate_mismatch');
  if (parseJson(duplicate.metadata_json, {}).merged_into) fail('machine_already_merged');

  const connectionRows = await env.DB.prepare(`SELECT id,instance_id,is_default,is_active,
      json_extract(provider_metadata_json,'$.execution_lane') AS execution_lane
    FROM terminal_connections WHERE account_id=? AND instance_id IN (?,?)`)
    .bind(accountId, survivorId, duplicateId).all();
  const connections = connectionRows.results || [];
  const survivorDefaults = connections.filter((row) => row.instance_id === survivorId && row.is_default === 1);
  const demoteIds = connections
    .filter((row) => row.instance_id === duplicateId && row.is_default === 1)
    .filter((row) => survivorDefaults.some((other) =>
      (other.execution_lane || 'local') === (row.execution_lane || 'local')
      || (other.is_active === 1 && row.is_active === 1)))
    .map((row) => row.id);
  const movedConnectionIds = connections.filter((row) => row.instance_id === duplicateId).map((row) => row.id);

  // Optional execution tables exist in deployed databases but not in every
  // fixture or self-hosted install; repoint only what is actually there.
  const optional = ['terminal_sessions', 'terminal_jobs', 'terminal_port_forwards', 'agentsam_api_credentials'];
  const present = await env.DB.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${optional.map(() => '?').join(',')})`,
  ).bind(...optional).all();
  const presentTables = new Set((present.results || []).map((row) => row.name));

  const now = nowSeconds();
  const survivorIdentity = normalizeMachineIdentity({ ...survivor, hwModel: survivor.hw_model });
  const duplicateIdentity = normalizeMachineIdentity({ ...duplicate, hwModel: duplicate.hw_model });
  const identity = Object.fromEntries(Object.keys(survivorIdentity).map((field) => [
    field, survivorIdentity[field] ?? duplicateIdentity[field],
  ]));
  const metadata = parseJson(survivor.metadata_json, {});
  const duplicateMetadata = parseJson(duplicate.metadata_json, {});
  metadata.merged_instance_ids = [...new Set([
    ...(Array.isArray(metadata.merged_instance_ids) ? metadata.merged_instance_ids : []),
    ...(Array.isArray(duplicateMetadata.merged_instance_ids) ? duplicateMetadata.merged_instance_ids : []),
    duplicateId,
  ])];
  const identityKey = machineIdentityKey(identity);
  if (identityKey) metadata.identity = { key: identityKey, ...identity, source: 'owner_confirmed_merge', unique: false };
  const status = survivor.status === 'ready' || duplicate.status === 'ready' ? 'ready' : survivor.status;
  const lastSeenAt = Math.max(Number(survivor.last_seen_at || 0), Number(duplicate.last_seen_at || 0)) || null;

  const statements = [
    // Sessions/jobs/forwards/tokens reference (account, instance, connection);
    // deferring FK checks to commit lets parent and children move together.
    env.DB.prepare('PRAGMA defer_foreign_keys=ON'),
  ];
  for (const id of demoteIds) {
    statements.push(env.DB.prepare('UPDATE terminal_connections SET is_default=0,updated_at=? WHERE account_id=? AND id=?')
      .bind(now, accountId, id));
  }
  statements.push(
    env.DB.prepare('UPDATE terminal_connections SET instance_id=?,updated_at=? WHERE account_id=? AND instance_id=?')
      .bind(survivorId, now, accountId, duplicateId),
    env.DB.prepare('UPDATE terminal_enrollment_tokens SET instance_id=? WHERE account_id=? AND instance_id=?')
      .bind(survivorId, accountId, duplicateId),
  );
  for (const table of ['terminal_sessions', 'terminal_jobs', 'terminal_port_forwards']) {
    if (presentTables.has(table)) {
      statements.push(env.DB.prepare(`UPDATE ${table} SET instance_id=? WHERE account_id=? AND instance_id=?`)
        .bind(survivorId, accountId, duplicateId));
    }
  }
  if (presentTables.has('agentsam_api_credentials')) {
    statements.push(env.DB.prepare(`UPDATE agentsam_api_credentials SET subject_id=?
      WHERE account_id=? AND subject_type='instance' AND subject_id=?`)
      .bind(survivorId, accountId, duplicateId));
  }
  // Container instances point at their host in metadata, not a column.
  statements.push(env.DB.prepare(`UPDATE terminal_instances
      SET metadata_json=json_set(metadata_json,'$.host_instance_id',?),updated_at=?
    WHERE account_id=? AND json_extract(metadata_json,'$.host_instance_id')=?`)
    .bind(survivorId, now, accountId, duplicateId));
  statements.push(
    env.DB.prepare(`UPDATE terminal_instances SET hostname=?,platform=?,arch=?,hw_model=?,
        default_shell=COALESCE(default_shell,?),status=?,last_seen_at=?,metadata_json=?,updated_at=?
      WHERE account_id=? AND id=?`)
      .bind(identity.hostname, identity.platform, identity.arch, identity.hwModel,
        duplicate.default_shell, status, lastSeenAt, JSON.stringify(metadata), now, accountId, survivorId),
    // Preserve the duplicate as a superseded alias record, never delete it.
    env.DB.prepare(`UPDATE terminal_instances SET status='stopped',metadata_json=?,updated_at=?
      WHERE account_id=? AND id=?`)
      .bind(JSON.stringify({ ...duplicateMetadata, merged_into: survivorId, merged_at: now, superseded: true }),
        now, accountId, duplicateId),
  );
  await env.DB.batch(statements);
  return { survivorInstanceId: survivorId, mergedInstanceId: duplicateId, movedConnectionIds, demotedDefaultConnectionIds: demoteIds };
}

async function ownedConnection(env, accountId, connectionId) {
  const row = await env.DB.prepare(`SELECT id,instance_id,runtime_adapter,transport,credential_ref,endpoint_url,is_active,is_default,provider_metadata_json
    FROM terminal_connections WHERE account_id=? AND id=?`).bind(accountId, connectionId).first();
  if (!row) fail('machine_not_found');
  return row;
}

export async function updateMachine(env, accountId, connectionId, patch = {}) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const now = nowSeconds();
  const statements = [];
  const metadata = parseJson(connection.provider_metadata_json, {});
  if (patch.executionLane !== undefined) {
    const executionLane = String(patch.executionLane || '').trim().toLowerCase();
    if (!['local', 'remote', 'sandbox'].includes(executionLane)) fail('machine_execution_lane_invalid');
    if (executionLane === 'sandbox') {
      const instance = await env.DB.prepare('SELECT substrate FROM terminal_instances WHERE id=? AND account_id=?')
        .bind(connection.instance_id, accountId).first();
      if (!['sandbox', 'vm', 'container'].includes(metadata.substrate || instance?.substrate)) {
        fail('machine_sandbox_requires_isolated_substrate');
      }
    }
    metadata.execution_lane = executionLane;
    statements.push(env.DB.prepare('UPDATE terminal_connections SET provider_metadata_json=?,updated_at=? WHERE account_id=? AND id=?')
      .bind(JSON.stringify(metadata), now, accountId, connectionId));
  }
  if (patch.name !== undefined) {
    const name = cleanName(patch.name, '');
    if (!name) fail('machine_name_required');
    statements.push(env.DB.prepare('UPDATE terminal_connections SET name=?,updated_at=? WHERE account_id=? AND id=?').bind(name, now, accountId, connectionId));
    if (!metadata.runtime_name) {
      statements.push(env.DB.prepare('UPDATE terminal_instances SET name=?,updated_at=? WHERE account_id=? AND id=?')
        .bind(name, now, accountId, connection.instance_id));
    }
  }
  if (patch.priority !== undefined) {
    const priority = Number(patch.priority);
    if (!Number.isInteger(priority) || priority < 0 || priority > 1000) fail('machine_priority_invalid');
    statements.push(env.DB.prepare('UPDATE terminal_connections SET priority=?,updated_at=? WHERE account_id=? AND id=?').bind(priority, now, accountId, connectionId));
  }
  if (patch.endpointUrl !== undefined || patch.isActive !== undefined) {
    const endpoint = patch.endpointUrl !== undefined ? remoteEndpointOrNull(patch.endpointUrl) : connection.endpoint_url;
    const active = patch.isActive !== undefined ? patch.isActive === true : Boolean(endpoint);
    if (active && !endpoint) fail('machine_runtime_not_configured');
    // An explicit endpoint changes the direct connection only. A simple
    // activation/deactivation must preserve an already configured transport.
    const transport = patch.endpointUrl !== undefined || connection.transport === 'cloudflare_relay'
      ? (endpoint ? 'direct_https' : 'pairing') : connection.transport;
    statements.push(env.DB.prepare(`UPDATE terminal_connections SET endpoint_url=?,transport=?,is_active=?,
      health_status=?,health_error=?,updated_at=? WHERE account_id=? AND id=?`)
      .bind(endpoint, transport, active ? 1 : 0,
        active ? 'unknown' : 'unreachable', active ? null : 'machine_disabled', now, accountId, connectionId));
  }
  const shouldBecomeDefault = patch.isDefault === true || (patch.executionLane !== undefined && connection.is_default === 1);
  if (shouldBecomeDefault || patch.isDefault === false) {
    const lane = String(metadata.execution_lane || 'local');
    if (shouldBecomeDefault) {
      statements.push(env.DB.prepare(`UPDATE terminal_connections SET is_default=0,updated_at=?
        WHERE account_id=? AND id<>? AND is_default=1
          AND (instance_id=? OR json_extract(provider_metadata_json,'$.execution_lane')=?)`)
        .bind(now, accountId, connectionId, connection.instance_id, lane));
    }
    statements.push(env.DB.prepare('UPDATE terminal_connections SET is_default=?,updated_at=? WHERE account_id=? AND id=?')
      .bind(shouldBecomeDefault ? 1 : 0, now, accountId, connectionId));
  }
  if (statements.length) await env.DB.batch(statements);
  return { connectionId };
}

/**
 * Issue a replacement pairing code without interrupting the currently working
 * machine. The old runtime credential is revoked only after the new daemon
 * successfully redeems the code and the account-side credential swap commits.
 */
export async function rotateMachineCredential(env, accountId, connectionId, { refuseRevoked = false, expiresInSeconds = null } = {}) {
  const connection = await ownedConnection(env, accountId, connectionId);
  // An owner's explicit rotation may re-pair a revoked device. Automatic recovery
  // (the CLI's drift repair) sets refuseRevoked so it can never resurrect one:
  // a revoked device stays revoked until its owner deliberately re-pairs it.
  if (refuseRevoked) {
    const state = await env.DB.prepare('SELECT health_error FROM terminal_connections WHERE account_id=? AND id=?').bind(accountId, connectionId).first();
    if (state?.health_error === 'machine_credentials_revoked') fail('machine_connection_revoked');
  }
  const code = 'agsm-' + randomToken(4) + '-' + randomToken(4) + '-' + randomToken(4);
  const now = nowSeconds();
  const expiresAt = enrollmentExpiry({ expiresInSeconds }, now);
  const enrollmentId = newEnrollmentId();
  // Re-check refusal policy in the same D1 batch as mint. A concurrent revoke
  // must not allow automatic recovery to issue a code after the owner revoked it.
  const recoveryGuard = refuseRevoked
    ? `EXISTS(SELECT 1 FROM terminal_connections WHERE account_id=? AND id=?
        AND COALESCE(health_error,'')<>'machine_credentials_revoked')` : '1=1';
  const recoveryParams = refuseRevoked ? [accountId, connectionId] : [];
  const issued = await env.DB.batch([
    invalidateEnrollment(env, accountId, connectionId, now, 'superseded', ' AND ' + recoveryGuard, recoveryParams),
    ...(!refuseRevoked ? [
    env.DB.prepare(`UPDATE terminal_connections SET health_error='machine_repair_pending',updated_at=?
      WHERE account_id=? AND id=? AND health_error='machine_credentials_revoked'`)
      .bind(now, accountId, connectionId),
    ] : []),
    env.DB.prepare(`INSERT INTO terminal_enrollment_tokens(id,token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at)
      SELECT ?,?,?,?,?,?,? WHERE ${recoveryGuard}`)
      .bind(enrollmentId, await sha(code), accountId, connection.instance_id, connectionId, accountId, expiresAt, ...recoveryParams),
  ]);
  if (Number(issued.at(-1)?.meta?.changes || 0) !== 1) fail('machine_connection_revoked');
  return { accountId, enrollmentId, connectionId, instanceId: connection.instance_id, code, expiresAt };
}

export async function revokeMachineCredentials(env, accountId, connectionId) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const runtimeToken = await resolveRuntimeToken(env, accountId, connection.credential_ref);
  const now = nowSeconds();
  const statements = [
    invalidateEnrollment(env, accountId, connectionId, now, 'revoked'),
    env.DB.prepare('UPDATE terminal_connection_credentials SET revoked_at_unix=? WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
      .bind(now, accountId, connectionId),
    // Consume outstanding enrollment codes in the same batch: a code issued
    // before revocation must never resurrect the connection afterwards.
    env.DB.prepare(`UPDATE terminal_enrollment_tokens SET consumed_at=?
      WHERE account_id=? AND connection_id=? AND consumed_at IS NULL`)
      .bind(now, accountId, connectionId),
    env.DB.prepare(`UPDATE terminal_connections SET credential_ref=NULL,is_active=0,endpoint_url=NULL,transport='pairing',health_status='unreachable',
      health_error='machine_credentials_revoked',updated_at=? WHERE account_id=? AND id=?`).bind(now, accountId, connectionId),
    env.DB.prepare(`UPDATE terminal_instances SET status=CASE WHEN EXISTS (
        SELECT 1 FROM terminal_connections other WHERE other.account_id=? AND other.instance_id=?
          AND other.id<>? AND other.is_active=1
      ) THEN status ELSE 'offline' END,updated_at=? WHERE account_id=? AND id=?`)
      .bind(accountId, connection.instance_id, connectionId, now, accountId, connection.instance_id),
  ];
  const deactivate = deactivateVaultCredential(env, accountId, connection.credential_ref, now);
  if (deactivate) statements.push(deactivate);
  await env.DB.batch(statements);
  const remoteRevoked = await revokeRemoteRuntime(env, connection.endpoint_url, runtimeToken);
  return { connectionId, remoteRevoked };
}

/** Remove only this runtime connection; preserve the physical machine while another transport remains. */
export async function removeMachine(env, accountId, connectionId) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const runtimeToken = await resolveRuntimeToken(env, accountId, connection.credential_ref);
  const deactivate = deactivateVaultCredential(env, accountId, connection.credential_ref);
  if (deactivate) await deactivate.run();
  // Delete enrollment codes with the connection in one batch so no code
  // outlives removal (FK cascade would also clear them; explicit is safer
  // against a redeem racing the delete).
  await env.DB.batch([
    env.DB.prepare('DELETE FROM terminal_enrollment_tokens WHERE account_id=? AND connection_id=?')
      .bind(accountId, connectionId),
    env.DB.prepare('DELETE FROM terminal_connections WHERE account_id=? AND id=?').bind(accountId, connectionId),
    env.DB.prepare(`DELETE FROM terminal_instances WHERE account_id=? AND id=?
      AND NOT EXISTS (SELECT 1 FROM terminal_connections WHERE account_id=? AND instance_id=?)`)
      .bind(accountId, connection.instance_id, accountId, connection.instance_id),
  ]);
  const remoteRevoked = await revokeRemoteRuntime(env, connection.endpoint_url, runtimeToken);
  return { connectionId, instanceId: connection.instance_id, remoteRevoked };
}

/** Record a tunnel the daemon reports (or the user supplies) for a machine. */
export async function setMachineTunnel(env, accountId, connectionId, tunnel) {
  const connection = await ownedConnection(env, accountId, connectionId);
  return applyMachineTunnel(env, accountId, connection, tunnel);
}

function isQuickTunnelUrl(value) {
  try { return new URL(value).hostname.endsWith('.trycloudflare.com'); } catch { return false; }
}

async function applyMachineTunnel(env, accountId, connection, tunnel) {
  const connectionId = connection.id;
  const metadata = parseJson(connection.provider_metadata_json, {});
  const now = nowSeconds();
  if (tunnel == null || tunnel.status === 'stopped') {
    // Steady-state heartbeat repeats the same tunnel state every 30s;
    // re-stamping identical rows is pure D1 write amplification.
    if (!metadata.tunnel && (connection.endpoint_url || connection.is_active === 0)) {
      return { connectionId, tunnel: null };
    }
    const previousTunnel = metadata.tunnel?.publicUrl;
    delete metadata.tunnel;
    if (connection.runtime_adapter === 'agentsamd' &&
        (!connection.endpoint_url || connection.endpoint_url === previousTunnel)) {
      // A stopped tunnel is not another execution lane. Preserve the machine
      // and its credential, but wait for a real configured connection.
      await env.DB.prepare(`UPDATE terminal_connections SET provider_metadata_json=?,endpoint_url=NULL,transport='pairing',
        is_active=0,health_status='unreachable',health_checked_at=NULL,health_error='machine_tunnel_disconnected',
        updated_at=? WHERE account_id=? AND id=?`)
        .bind(JSON.stringify(metadata), now, accountId, connectionId).run();
    } else {
      await env.DB.prepare('UPDATE terminal_connections SET provider_metadata_json=?,updated_at=? WHERE account_id=? AND id=?')
        .bind(JSON.stringify(metadata), now, accountId, connectionId).run();
    }
  } else {
    if (connection.runtime_adapter === 'agentsamd' && !connection.credential_ref) fail('machine_runtime_not_configured');
    const publicUrl = remoteEndpointOrNull(tunnel.publicUrl);
    if (!publicUrl) fail('machine_tunnel_url_invalid');
    const provider = typeof tunnel.provider === 'string' && /^[a-z0-9_-]{1,40}$/.test(tunnel.provider) ? tunnel.provider : 'custom';
    const existingTunnel = metadata.tunnel;
    if (existingTunnel?.publicUrl === publicUrl && existingTunnel?.provider === provider
        && existingTunnel?.status === 'running'
        && (connection.runtime_adapter !== 'agentsamd'
          || (connection.endpoint_url === publicUrl && connection.is_active === 1
            && connection.transport === 'direct_https'))) {
      return { connectionId, tunnel: existingTunnel };
    }
    // A temporary address never replaces a permanent one. Quick tunnels change
    // on every restart, so saving one over a named route strands the machine.
    if (isQuickTunnelUrl(publicUrl) && connection.endpoint_url && !isQuickTunnelUrl(connection.endpoint_url)) {
      return { connectionId, tunnel: existingTunnel || null, keptEndpoint: connection.endpoint_url };
    }
    metadata.tunnel = { provider, publicUrl, status: 'running', updatedAt: now };
    if (connection.runtime_adapter === 'agentsamd') {
      await env.DB.prepare(`UPDATE terminal_connections SET provider_metadata_json=?,endpoint_url=?,transport='direct_https',
        is_active=1,
        health_status=CASE WHEN endpoint_url=? AND is_active=1 THEN health_status ELSE 'unknown' END,
        health_checked_at=CASE WHEN endpoint_url=? AND is_active=1 THEN health_checked_at END,
        health_error=CASE WHEN endpoint_url=? AND is_active=1 THEN health_error END,updated_at=?
        WHERE account_id=? AND id=?`).bind(JSON.stringify(metadata), publicUrl, publicUrl, publicUrl, publicUrl, now, accountId, connectionId).run();
    } else {
      await env.DB.prepare('UPDATE terminal_connections SET provider_metadata_json=?,updated_at=? WHERE account_id=? AND id=?')
        .bind(JSON.stringify(metadata), now, accountId, connectionId).run();
    }
  }
  return { connectionId, tunnel: metadata.tunnel || null };
}

/**
 * The paired daemon reports in with its own credential: a heartbeat plus an
 * optional tunnel address it started (or null once the tunnel stops).
 */
export async function reportMachine(env, credential, report = {}) {
  if (typeof credential !== 'string' || !credential) fail('machine_credential_invalid');
  const now = nowSeconds();
  // One joined read answers credential validity, supersession, liveness
  // freshness and tunnel state. A steady-state beat then issues zero
  // further statements: at 10k machines beating every 30s, every extra
  // statement per beat is ~333 statements/second into D1.
  const row = await env.DB.prepare(
    `SELECT k.id AS credential_id,k.account_id,k.connection_id,k.last_used_at_unix,k.scopes_json,
       c.instance_id,c.runtime_adapter,c.transport,c.credential_ref,c.endpoint_url,
       c.is_active,c.provider_metadata_json,
       json_extract(c.provider_metadata_json,'$.superseded_by') AS superseded_by,
       i.status AS instance_status,i.last_seen_at
     FROM terminal_connection_credentials k
     LEFT JOIN terminal_connections c ON c.account_id=k.account_id AND c.id=k.connection_id
     LEFT JOIN terminal_instances i ON i.account_id=k.account_id AND i.id=c.instance_id
     WHERE k.credential_hash=? AND k.revoked_at_unix IS NULL
       AND (k.expires_at_unix IS NULL OR k.expires_at_unix>?) LIMIT 1`)
    .bind(await sha(credential), now).first();
  if (!row) fail('machine_credential_invalid');
  const identity = { accountId: row.account_id, connectionId: row.connection_id };
  // A connection another runtime has superseded must not keep the machine
  // looking alive: its heartbeat proves only that a retired process is running.
  if (row.superseded_by && row.is_active !== 1) fail('machine_connection_superseded');
  // Verification proves the presented credential is the live one without
  // claiming the runtime is up: it writes no heartbeat, status or health.
  if (report.verify === true) return { accountId: identity.accountId, connectionId: identity.connectionId, instanceId: row.instance_id || null, verified: true };
  // Older RC clients reported shutdown as session.state='offline' against a
  // registry table that does not exist. Honor the intent on the existing
  // terminal_connections lifecycle (clear tunnel) and store nothing else.
  const offline = report.session?.state === 'offline';
  const staleBefore = now - MACHINE_LIVENESS_WRITE_COALESCE_SECONDS;
  if (row.last_used_at_unix == null || row.last_used_at_unix < staleBefore) {
    await env.DB.prepare(
      `UPDATE terminal_connection_credentials SET last_used_at_unix=?
       WHERE id=? AND (last_used_at_unix IS NULL OR last_used_at_unix<?)`)
      .bind(now, row.credential_id, staleBefore).run();
  }
  if (!offline && row.instance_id
      && (row.instance_status !== 'ready' || row.last_seen_at == null || row.last_seen_at < staleBefore)) {
    await env.DB.prepare(`UPDATE terminal_instances SET last_seen_at=?,status='ready',updated_at=?
      WHERE account_id=? AND id=?
        AND (status<>'ready' OR last_seen_at IS NULL OR last_seen_at<?)`)
      .bind(now, now, identity.accountId, row.instance_id, staleBefore).run();
  }
  // Legacy NULL-scope credentials are restricted to heartbeat/report,
  // self-verify and self-logout: tunnel changes are denied until rotated.
  if (row.scopes_json == null && report.tunnel !== undefined && !offline) fail('scope_denied');
  let applied = null;
  if (report.tunnel !== undefined || offline) {
    if (!row.instance_id && !row.runtime_adapter) fail('machine_not_found');
    applied = await applyMachineTunnel(env, identity.accountId, {
      id: identity.connectionId,
      instance_id: row.instance_id,
      runtime_adapter: row.runtime_adapter,
      transport: row.transport,
      credential_ref: row.credential_ref,
      endpoint_url: row.endpoint_url,
      is_active: row.is_active,
      provider_metadata_json: row.provider_metadata_json,
    }, offline ? null : report.tunnel);
  }
  // A heartbeat is a liveness hint only. It refreshes last_seen_at (above);
  // it never writes health_status. 'healthy' is written only by a real
  // execution probe (terminal-runtime-host invokeRuntimeOperation).
  return { connectionId: identity.connectionId, instanceId: row.instance_id || null, reportedAt: now, ...(offline ? { offline: true } : {}), ...(applied?.keptEndpoint ? { keptEndpoint: applied.keptEndpoint } : {}) };
}
