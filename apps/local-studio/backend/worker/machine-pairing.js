import {
  createAccountProviderCredentialResolver,
  storeAccountProviderSecret,
} from './provider-credential-runtime.js';

/**
 * Machine pairing and control. A machine is an account-owned terminal instance
 * plus a connection. The daemon redeems a one-time code, installs a local
 * runtime token, and stays unavailable to remote execution until it reports a
 * publicly reachable HTTPS endpoint.
 */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RUNTIME_TOKEN_PURPOSE = 'terminal.runtime';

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
    existingAgentConnection = await env.DB.prepare(`SELECT c.id,c.is_default,c.credential_ref,
        (SELECT COUNT(*) FROM terminal_connection_credentials k
          WHERE k.account_id=c.account_id AND k.connection_id=c.id
            AND k.revoked_at_unix IS NULL AND (k.expires_at_unix IS NULL OR k.expires_at_unix>?)) AS active_credentials
      FROM terminal_connections c
      WHERE c.account_id=? AND c.instance_id=? AND c.runtime_adapter='agentsamd'
        AND COALESCE(json_extract(c.provider_metadata_json,'$.runtime_name'),'')=?
      ORDER BY c.updated_at DESC LIMIT 1`).bind(nowSeconds(), accountId, instanceId, runtimeName).first();
    if (Number(existingAgentConnection?.active_credentials || 0) > 0) {
      // Enrollment never replaces a live credential. Credential recovery for this
      // connection is an explicit rotation (POST /api/machines/:id/rotate).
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
  // No built-in expiry: a code is single-use, replaced when a new one is issued for the connection, and revocable.
  const expiresAt = null;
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
  if (existingAgentConnection) {
    statements.push(env.DB.prepare(`UPDATE terminal_connections SET name=?,runtime_adapter='agentsamd',transport='pairing',
      endpoint_url=NULL,auth_mode='connection_token',is_default=?,is_active=0,priority=50,health_status='unknown',
      health_checked_at=NULL,health_error=NULL,provider_metadata_json=?,updated_at=?
      WHERE account_id=? AND id=? AND instance_id=?`)
      .bind(connectionName, isDefault, JSON.stringify(runtimeMetadata), nowSeconds(), accountId, connectionId, instanceId));
  } else {
    statements.push(env.DB.prepare(`INSERT INTO terminal_connections(id,account_id,instance_id,name,runtime_adapter,transport,auth_mode,is_default,is_active,priority,provider_metadata_json)
      VALUES (?,?,?,?,'agentsamd','pairing','connection_token',?,0,50,?)`)
      .bind(connectionId, accountId, instanceId, connectionName, isDefault, JSON.stringify(runtimeMetadata)));
  }
  statements.push(env.DB.prepare(`INSERT INTO terminal_enrollment_tokens(token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at)
    VALUES (?,?,?,?,?,?)`).bind(await sha(code), accountId, instanceId, connectionId, accountId, expiresAt));
  await env.DB.batch(statements);
  return { instanceId, connectionId, name, runtimeName: runtimeName || null, code, expiresAt, attachedToExistingMachine: Boolean(existingInstance) };
}

/** The daemon trades the code for its machine credential and local runtime token. */
export async function redeemMachineEnrollment(env, input = {}) {
  const code = typeof input.code === 'string' ? input.code.trim() : '';
  if (!code) fail('machine_code_required');
  const endpointUrl = remoteEndpointOrNull(input.endpointUrl);
  const hash = await sha(code);
  const now = nowSeconds();
  const claimed = await env.DB.prepare(
    `UPDATE terminal_enrollment_tokens SET consumed_at=? WHERE token_hash=? AND consumed_at IS NULL AND (expires_at IS NULL OR expires_at>?)`)
    .bind(now, hash, now).run();
  if (Number(claimed?.meta?.changes || 0) !== 1) fail('machine_code_invalid_or_used');
  const token = await env.DB.prepare(`
    SELECT t.account_id,t.instance_id,t.connection_id,c.credential_ref,c.endpoint_url,c.runtime_adapter,c.provider_metadata_json
      FROM terminal_enrollment_tokens t
      JOIN terminal_connections c ON c.account_id=t.account_id AND c.id=t.connection_id
     WHERE t.token_hash=? LIMIT 1`).bind(hash).first();
  if (!token?.account_id || !token?.connection_id) fail('machine_code_invalid_or_used');

  const metadata = parseJson(token.provider_metadata_json, {});
  const namedRuntime = Boolean(metadata.runtime_name);
  const previousRuntimeToken = await resolveRuntimeToken(env, token.account_id, token.credential_ref);
  const credential = 'agsc_' + randomToken(40);
  const runtimeToken = randomHexToken(32);
  const capabilities = input.capabilities && typeof input.capabilities === 'object' && !Array.isArray(input.capabilities)
    ? input.capabilities : {};
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '') || null;
  let runtimeCredential = null;
  try {
    runtimeCredential = await storeAccountProviderSecret(env, token.account_id, {
      provider: 'agentsamd',
      secretName: `machine-${token.connection_id}-runtime-${randomToken(8).toLowerCase()}`,
      value: runtimeToken,
      kind: 'app_secret',
      secretType: 'token',
      description: `Local runtime authentication for ${text(input.hostname, 120) || 'paired machine'}`,
      purpose: RUNTIME_TOKEN_PURPOSE,
      resourceScope: token.connection_id,
      scopes: ['terminal.execute'],
      actor: 'agentsam:machine-pairing',
    });
    const statements = [
      env.DB.prepare('UPDATE terminal_connection_credentials SET revoked_at_unix=? WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
        .bind(now, token.account_id, token.connection_id),
      env.DB.prepare(`INSERT INTO terminal_connection_credentials(account_id,connection_id,credential_hash,prefix)
        VALUES (?,?,?,?)`).bind(token.account_id, token.connection_id, await sha(credential), credential.slice(0, 9)),
      namedRuntime
        ? env.DB.prepare(`UPDATE terminal_instances SET status='ready',last_seen_at=?,updated_at=? WHERE account_id=? AND id=?`)
          .bind(now, now, token.account_id, token.instance_id)
        : env.DB.prepare(`UPDATE terminal_instances SET hostname=?,platform=?,arch=?,default_shell=?,capabilities_json=?,
          status='ready',last_seen_at=?,updated_at=? WHERE account_id=? AND id=?`)
          .bind(text(input.hostname, 120), text(input.platform, 40), text(input.arch, 40), text(input.defaultShell, 200),
            JSON.stringify(capabilities), now, now, token.account_id, token.instance_id),
      env.DB.prepare(`UPDATE terminal_connections SET runtime_adapter='agentsamd',transport=?,endpoint_url=?,credential_ref=?,auth_mode='connection_token',
        is_active=?,health_status=?,health_checked_at=NULL,health_error=?,updated_at=? WHERE account_id=? AND id=?`)
        .bind(endpointUrl ? 'direct_https' : 'pairing', endpointUrl, runtimeCredential.credentialId,
          endpointUrl ? 1 : 0, endpointUrl ? 'unknown' : 'unreachable',
          endpointUrl ? null : 'machine_endpoint_required', now, token.account_id, token.connection_id),
    ];
    if (namedRuntime) {
      statements.push(env.DB.prepare(`UPDATE terminal_connections SET provider_metadata_json=?
        WHERE account_id=? AND id=?`)
        .bind(JSON.stringify({ ...metadata, capabilities }), token.account_id, token.connection_id));
    }
    const deactivatePrevious = deactivateVaultCredential(env, token.account_id, token.credential_ref, now);
    if (deactivatePrevious) statements.push(deactivatePrevious);
    await env.DB.batch(statements);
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
    try {
      await env.DB.prepare('UPDATE terminal_enrollment_tokens SET consumed_at=NULL WHERE token_hash=? AND consumed_at=?')
        .bind(hash, now).run();
    } catch { /* preserve the original pairing failure */ }
    throw error;
  }
  return { connectionId: token.connection_id, instanceId: token.instance_id, credential, runtimeToken, endpointUrl };
}

/** Verify the credential the daemon presents on later calls. */
export async function authenticateMachine(env, credential) {
  if (typeof credential !== 'string' || !credential) return null;
  const row = await env.DB.prepare(
    `SELECT id,account_id,connection_id FROM terminal_connection_credentials
     WHERE credential_hash=? AND revoked_at_unix IS NULL AND (expires_at_unix IS NULL OR expires_at_unix>?)`)
    .bind(await sha(credential), nowSeconds()).first();
  if (!row) return null;
  await env.DB.prepare('UPDATE terminal_connection_credentials SET last_used_at_unix=? WHERE id=?')
    .bind(nowSeconds(), row.id).run();
  return { accountId: row.account_id, connectionId: row.connection_id };
}

export async function listMachines(env, accountId) {
  const rows = await env.DB.prepare(`SELECT i.id AS instance_id,i.name AS instance_name,i.provider,i.substrate,i.provider_product,i.status,i.hostname,i.platform,i.arch,
      i.capabilities_json,i.last_seen_at,i.metadata_json,c.id AS connection_id,c.name AS connection_name,c.runtime_adapter,c.transport,c.endpoint_url,c.is_default,c.is_active,
      c.priority,c.health_status,c.health_checked_at,c.health_error,c.provider_metadata_json,
      (SELECT COUNT(*) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id AND k.revoked_at_unix IS NULL) AS active_credentials,
      (SELECT MAX(last_used_at_unix) FROM terminal_connection_credentials k WHERE k.connection_id=c.id AND k.account_id=c.account_id) AS credential_last_used
    FROM terminal_instances i JOIN terminal_connections c ON c.instance_id=i.id AND c.account_id=i.account_id
    WHERE i.account_id=? ORDER BY i.name,c.priority,c.name,c.id`).bind(accountId).all();
  const machines = new Map();
  for (const row of rows.results || []) {
    let machine = machines.get(row.instance_id);
    if (!machine) {
      machine = {
        instanceId: row.instance_id,
        name: row.instance_name || row.connection_name,
        provider: row.provider,
        substrate: row.substrate,
        providerProduct: row.provider_product,
        status: row.status,
        hostname: row.hostname,
        platform: row.platform,
        arch: row.arch,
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
    machine.connections.push({
      connectionId: row.connection_id,
      name: row.connection_name,
      runtimeName: metadata.runtime_name || null,
      substrate: metadata.substrate || row.substrate,
      capabilities: metadata.capabilities || machine.capabilities,
      runtimeAdapter: row.runtime_adapter,
      transport: row.transport,
      endpointUrl: row.endpoint_url,
      executionLane: metadata.execution_lane || instanceMetadata.execution_lane || null,
      isDefault: row.is_default === 1,
      isActive: !retiredRelay && row.is_active === 1,
      priority: row.priority,
      // Stored health is evidence with a timestamp, not a badge: a healthy
      // value with no fresh probe behind it reads as unknown.
      health: retiredRelay ? 'unreachable'
        : row.health_status === 'healthy' && (!row.health_checked_at || nowSeconds() - row.health_checked_at > 300)
          ? 'unknown' : row.health_status,
      healthCheckedAt: row.health_checked_at,
      healthError: retiredRelay ? 'transport_retired' : (row.health_error || null),
      tunnel: metadata.tunnel || null,
      activeCredentials: Number(row.active_credentials || 0),
      credentialLastUsed: row.credential_last_used,
    });
  }
  return [...machines.values()].map((machine) => {
    machine.connections.sort((a, b) => {
      const aAgent = a.runtimeAdapter === 'agentsamd' ? 0 : 1;
      const bAgent = b.runtimeAdapter === 'agentsamd' ? 0 : 1;
      return aAgent - bAgent || Number(b.isDefault) - Number(a.isDefault)
        || Number(b.isActive) - Number(a.isActive) || a.priority - b.priority;
    });
    const primary = machine.connections[0];
    return {
      ...machine,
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
      credentialLastUsed: primary.credentialLastUsed,
    };
  });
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
export async function rotateMachineCredential(env, accountId, connectionId, { refuseRevoked = false } = {}) {
  const connection = await ownedConnection(env, accountId, connectionId);
  // An owner's explicit rotation may re-pair a revoked device. Automatic recovery
  // (the CLI's drift repair) sets refuseRevoked so it can never resurrect one:
  // a revoked device stays revoked until its owner deliberately re-pairs it.
  if (refuseRevoked) {
    const state = await env.DB.prepare('SELECT health_error FROM terminal_connections WHERE account_id=? AND id=?').bind(accountId, connectionId).first();
    if (state?.health_error === 'machine_credentials_revoked') fail('machine_connection_revoked');
  }
  const code = 'agsm-' + randomToken(4) + '-' + randomToken(4) + '-' + randomToken(4);
  // No built-in expiry: a code is single-use, replaced when a new one is issued for the connection, and revocable.
  const expiresAt = null;
  const now = nowSeconds();
  await env.DB.batch([
    env.DB.prepare(`UPDATE terminal_enrollment_tokens SET consumed_at=?
      WHERE account_id=? AND connection_id=? AND consumed_at IS NULL AND (expires_at IS NULL OR expires_at>?)`)
      .bind(now, accountId, connectionId, now),
    env.DB.prepare(`INSERT INTO terminal_enrollment_tokens(token_hash,account_id,instance_id,connection_id,created_by_account_id,expires_at)
      VALUES (?,?,?,?,?,?)`)
      .bind(await sha(code), accountId, connection.instance_id, connectionId, accountId, expiresAt),
  ]);
  return { connectionId, instanceId: connection.instance_id, code, expiresAt };
}

export async function revokeMachineCredentials(env, accountId, connectionId) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const runtimeToken = await resolveRuntimeToken(env, accountId, connection.credential_ref);
  const now = nowSeconds();
  const statements = [
    env.DB.prepare('UPDATE terminal_connection_credentials SET revoked_at_unix=? WHERE account_id=? AND connection_id=? AND revoked_at_unix IS NULL')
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
  await env.DB.prepare('DELETE FROM terminal_connections WHERE account_id=? AND id=?').bind(accountId, connectionId).run();
  await env.DB.prepare(`DELETE FROM terminal_instances WHERE account_id=? AND id=?
    AND NOT EXISTS (SELECT 1 FROM terminal_connections WHERE account_id=? AND instance_id=?)`)
    .bind(accountId, connection.instance_id, accountId, connection.instance_id).run();
  const remoteRevoked = await revokeRemoteRuntime(env, connection.endpoint_url, runtimeToken);
  return { connectionId, instanceId: connection.instance_id, remoteRevoked };
}

/** Record a tunnel the daemon reports (or the user supplies) for a machine. */
export async function setMachineTunnel(env, accountId, connectionId, tunnel) {
  const connection = await ownedConnection(env, accountId, connectionId);
  const metadata = parseJson(connection.provider_metadata_json, {});
  const now = nowSeconds();
  if (tunnel == null || tunnel.status === 'stopped') {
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

const REMOTE_SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Register/refresh/close the client's canonical RC session UUID.
 * Account, instance and connection come from the authenticated machine
 * credential; the caller supplies only the session id and display metadata.
 * A session id already owned by another account/connection is refused, so
 * one device's UUID can never be replayed onto another.
 */
export async function recordRemoteSession(env, identity, input = {}, now = nowSeconds()) {
  const id = typeof input?.id === 'string' ? input.id.trim().toLowerCase() : '';
  if (!REMOTE_SESSION_ID.test(id)) fail('remote_session_id_invalid');
  const state = input.state === 'offline' ? 'offline' : input.state === 'online' ? 'online' : null;
  if (!state) fail('remote_session_state_invalid');
  const connection = await env.DB.prepare(
    'SELECT instance_id FROM terminal_connections WHERE account_id=? AND id=?')
    .bind(identity.accountId, identity.connectionId).first();
  if (!connection) fail('machine_not_found');
  const existing = await env.DB.prepare(
    'SELECT account_id,connection_id,state FROM agentsam_remote_sessions WHERE id=?').bind(id).first();
  if (existing && (existing.account_id !== identity.accountId || existing.connection_id !== identity.connectionId)) {
    fail('remote_session_conflict');
  }
  const client = cleanName(typeof input.client === 'string' ? input.client : '', 'agentsam-rc').slice(0, 40);
  const version = typeof input.version === 'string' ? input.version.slice(0, 40) : null;
  const deviceName = typeof input.device_name === 'string' ? input.device_name.slice(0, 120) : null;
  const reason = state === 'offline' && typeof input.reason === 'string' ? input.reason.slice(0, 80) : null;
  await env.DB.prepare(`INSERT INTO agentsam_remote_sessions
      (id,account_id,instance_id,connection_id,state,client,client_version,device_name,started_at,last_seen_at,ended_at,close_reason,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      state=excluded.state, client=excluded.client,
      client_version=COALESCE(excluded.client_version, client_version),
      device_name=COALESCE(excluded.device_name, device_name),
      started_at=CASE WHEN excluded.state='online' AND state='offline' THEN excluded.started_at ELSE started_at END,
      last_seen_at=excluded.last_seen_at,
      ended_at=CASE WHEN excluded.state='offline' THEN excluded.ended_at ELSE NULL END,
      close_reason=excluded.close_reason, updated_at=excluded.updated_at`)
    .bind(id, identity.accountId, connection.instance_id, identity.connectionId, state, client, version,
      deviceName, now, now, state === 'offline' ? now : null, reason, now, now).run();
  return { id, state, connectionId: identity.connectionId, instanceId: connection.instance_id, lastSeenAt: now };
}

/**
 * The paired daemon reports in with its own credential: a heartbeat plus an
 * optional tunnel address it started (or null once the tunnel stops).
 */
export async function reportMachine(env, credential, report = {}) {
  const identity = await authenticateMachine(env, credential);
  if (!identity) fail('machine_credential_invalid');
  // A connection another runtime has superseded must not keep the machine
  // looking alive: its heartbeat proves only that a retired process is running.
  const superseded = await env.DB.prepare(`SELECT json_extract(provider_metadata_json,'$.superseded_by') AS by
      FROM terminal_connections WHERE account_id=? AND id=? AND is_active=0 LIMIT 1`)
    .bind(identity.accountId, identity.connectionId).first();
  if (superseded?.by) fail('machine_connection_superseded');
  // Verification proves the presented credential is the live one without
  // claiming the runtime is up: it writes no heartbeat, status or health.
  if (report.verify === true) return { connectionId: identity.connectionId, verified: true };
  const now = nowSeconds();
  const offline = report.session?.state === 'offline';
  if (!offline) {
    await env.DB.prepare(`UPDATE terminal_instances SET last_seen_at=?,status='ready',updated_at=?
      WHERE account_id=? AND id=(SELECT instance_id FROM terminal_connections WHERE account_id=? AND id=?)`)
      .bind(now, now, identity.accountId, identity.accountId, identity.connectionId).run();
  }
  if (report.tunnel !== undefined) {
    await setMachineTunnel(env, identity.accountId, identity.connectionId, report.tunnel);
  }
  // A heartbeat is a liveness hint only. It refreshes last_seen_at (above)
  // and the session registry (below); it never writes health_status.
  // 'healthy' is written only by a real execution probe
  // (terminal-runtime-host invokeRuntimeOperation).
  let session = null;
  if (report.session !== undefined) {
    session = await recordRemoteSession(env, identity, report.session, now);
  }
  return { connectionId: identity.connectionId, reportedAt: now, ...(session ? { session } : {}) };
}
