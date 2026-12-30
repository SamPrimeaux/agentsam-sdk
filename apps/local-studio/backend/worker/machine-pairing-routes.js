import { controllerDeviceName, controllerPairingStatus, issueControllerPairing, redeemControllerPairing, listControllerGrants, revokeControllerGrant } from './controller-pairing.js';
import { scopeCovers } from '@inneranimalmedia/agentsam-identity/core/studio-credentials';
import { lookupAccountApiKey } from './credential-authority.js';
import { requireStudioBridgeKey } from './studio-bridge-auth.js';
import {
  listMachines,
  mintMachineEnrollment,
  updateMachine,
  removeMachine,
  rotateMachineCredential,
  revokeMachineCredentials,
  setMachineTunnel,
  mergeMachines,
} from './machine-pairing.js';
import {
  beginDeviceEnrollment,
  activateDeviceEnrollment,
  compromiseDeviceKey,
  listDeviceKeys,
} from './device-enrollment.js';

const MACHINE_ROUTE = /^\/api\/machines(?:\/(merge|conn_[a-z0-9]+)(?:\/(rotate|revoke|tunnel))?)?$/i;
const MACHINE_READ = 'terminal.read';
const MACHINE_MANAGE = 'terminal.manage';

function response(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers: { 'cache-control': 'private, no-store', ...headers } });
}

/**
 * Only module-defined error codes (snake_case identifiers) reach callers.
 * Anything else is an infrastructure failure whose text can carry database or
 * runtime internals; it is logged by code class only and answered generically.
 */
export function machineErrorCode(error) {
  const candidate = String(error?.code || error?.message || '').slice(0, 120);
  return /^[a-z][a-z0-9_]{2,100}$/.test(candidate) ? candidate : null;
}

export function machineErrorResponse(code) {
  return code
    ? null
    : Response.json({ ok: false, error: 'machine_service_unavailable', retryable: true }, { status: 503 });
}

function machineError(error) {
  const code = machineErrorCode(error);
  console.warn('machine_request_failed', code || 'internal_error');
  if (!code) return machineErrorResponse(null);
  if (code === 'machine_runtime_already_paired') {
    return response({
      ok: false, error: code,
      ...(error.connectionId ? { connectionId: error.connectionId } : {}),
      ...(error.instanceId ? { instanceId: error.instanceId } : {}),
      recovery: 'rotate',
    }, 409);
  }
  return response(
    { ok: false, error: code },
    code === 'controller_rate_limited' ? 429
      : code.endsWith('_not_found') ? 404
      : code.startsWith('machine_code_') || code === 'device_scope_exceeds_catalog' ? 403
      : ['device_pop_replayed', 'device_key_already_active', 'device_enrollment_conflict', 'machine_connection_revoked'].includes(code) ? 409
      : 400,
  );
}

function bearerFrom(request) {
  const authorization = request.headers.get('authorization') || '';
  return /^Bearer\s+\S+$/i.test(authorization) ? authorization.replace(/^Bearer\s+/i, '').trim() : '';
}


async function activeCapability(db, capability) {
  return db.prepare(
    'SELECT capability_key FROM agentsam_capabilities WHERE capability_key = ? AND is_active = 1 LIMIT 1',
  ).bind(capability).first();
}

async function resolveMachinePrincipal(request, env, { sessionAccount } = {}, requiredScope) {
  const bearer = bearerFrom(request);
  const cookiePresent = Boolean(request.headers.get('cookie'));
  const requestedAccount = String(request.headers.get('x-agentsam-account') || '').trim();
  const accountMismatch = id => !!requestedAccount && requestedAccount !== id;
  let accountId = null;

  // Interactive browser identity wins when a browser cookie is present. AAK
  // and BRK callers skip the session adapter and resolve against the same D1
  // credential registry used by every other AgentSam API surface.
  if (cookiePresent || (!bearer.startsWith('aak_') && !bearer.startsWith('brk_'))) {
    try {
      accountId = typeof sessionAccount === 'function' ? await sessionAccount(requestedAccount) : null;
    } catch (error) {
      if (error?.code === 'account_membership_unavailable') {
        return { error: 'account_membership_unavailable', status: 403 };
      }
      if (!bearer.startsWith('aak_') && !bearer.startsWith('brk_')) {
        return { error: 'identity_unavailable', status: 503, retryable: true };
      }
    }
  }

  if (accountId) {
    if (accountMismatch(accountId)) return { error: 'account_membership_unavailable', status: 403 };
    const capability = await activeCapability(env.DB, requiredScope);
    if (!capability) return { error: 'machine_capability_inactive', status: 403 };
    return { accountId, subjectType: 'account', subjectId: accountId, scopes: ['*'], source: 'browser_session' };
  }

  if (bearer.startsWith('aak_')) {
    let credential;
    try { credential = await lookupAccountApiKey(env, bearer); }
    catch { return { error: 'credential_store_unavailable', status: 503, retryable: true }; }
    if (!credential) return { error: 'unauthorized', status: 401 };
    if (accountMismatch(credential.accountId)) return { error: 'account_membership_unavailable', status: 403 };
    if (!(requiredScope === MACHINE_READ && credential.scopes.includes(MACHINE_MANAGE)) && !scopeCovers(credential.scopes, requiredScope)) return { error: 'machine_scope_denied', status: 403 };
    const capability = await activeCapability(env.DB, requiredScope);
    if (!capability) return { error: 'machine_capability_inactive', status: 403 };
    const account = await env.DB.prepare(
      "SELECT id FROM accounts WHERE id = ? AND status = 'active' LIMIT 1",
    ).bind(credential.accountId).first();
    if (!account) return { error: 'account_unavailable', status: 403 };
    if (credential.id) {
      try {
        await env.DB.prepare('UPDATE agentsam_api_credentials SET last_used_at_unix = ? WHERE id = ? AND revoked_at_unix IS NULL')
          .bind(Math.floor(Date.now() / 1000), credential.id).run();
      } catch { /* usage telemetry cannot invalidate a successful authorization */ }
    }
    return { ...credential, subjectType: 'account', subjectId: credential.accountId, source: 'account_credential' };
  }

  if (bearer.startsWith('brk_')) {
    const gate = await requireStudioBridgeKey(request, env, {
      requiredScope,
      allowServiceCredential: true,
      allowResourceSubject: true,
    });
    if (!gate.ok) return { error: gate.error || 'unauthorized', status: gate.status || 401 };
    if (gate.source !== 'service_credential' || !gate.accountId) return { error: 'unauthorized', status: 401 };
    if (accountMismatch(gate.accountId)) return { error: 'account_membership_unavailable', status: 403 };
    return {
      accountId: gate.accountId,
      id: gate.credentialId,
      clientType: gate.clientType,
      scopes: gate.scopes || [],
      subjectType: gate.subjectType,
      subjectId: gate.subjectId,
      source: 'service_credential',
    };
  }

  // An explicit selection denied for a verified browser user is handled above.
  // An absent/invalid session is still unauthenticated, independent of a header.
  return { error: 'unauthorized', status: 401 };
}

function subjectMatchesMachine(principal, machine) {
  if (!principal || !machine) return false;
  if (principal.subjectType === 'account') return true;
  if (principal.subjectType === 'instance') return machine.instanceId === principal.subjectId;
  if (principal.subjectType === 'connection') return machine.connectionId === principal.subjectId
    || (Array.isArray(machine.connections) && machine.connections.some((connection) => connection.connectionId === principal.subjectId));
  return false;
}

/**
 * Account-owned machine CRUD. Browser sessions, delegated account keys, and
 * explicitly scoped service keys resolve to the same accounts.id owner. A
 * resource-bound BRK can only see and mutate its exact machine subject.
 */
export async function handleMachineAccountRoute(request, env, identity = {}) {
  const url = new URL(request.url);
  const controller = /^\/api\/machines\/controller\/(issue|redeem|status|list|revoke)$/.exec(url.pathname);
  if (controller) {
    if (request.method !== 'POST') return response({ ok: false, error: 'method_not_allowed' }, 405);
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response({ ok: false, error: 'origin_not_allowed' }, 403);
    const principal = await resolveMachinePrincipal(request, env, identity, ['issue','revoke'].includes(controller[1]) ? MACHINE_MANAGE : MACHINE_READ);
    if (!principal.accountId) return response({ ok: false, error: principal.error || 'unauthorized' }, principal.status || 401);
    if (principal.source !== 'browser_session') return response({ ok: false, error: 'controller_session_required' }, 403);
    const sessionId = await identity.sessionId?.();
    if (!sessionId) return response({ok:false,error:'controller_session_required'},403);
    const nativeIssuer = await identity.sessionType?.() === 'desktop';
    const body = await request.json().catch(() => null);
    if (controller[1] === 'list') {
      try { return response({ok:true,grants:await listControllerGrants(env.DB,principal.accountId,sessionId,nativeIssuer)}); } catch(error){ return machineError(error); }
    }
    if (controller[1] === 'revoke') {
      if (!body || typeof body.id !== 'string' || Object.keys(body).length !== 1) return response({ok:false,error:'controller_input_invalid'},400);
      try { await revokeControllerGrant(env.DB,principal.accountId,sessionId,body.id,undefined,nativeIssuer); return response({ok:true}); } catch(error){return machineError(error);}
    }
    const issue = controller[1] === 'issue';
    if (issue && !nativeIssuer) return response({ok:false,error:'controller_open_desktop_app'},403);
    const field = issue ? 'connectionId' : 'code';
    if (!body || typeof body[field] !== 'string' || Object.keys(body).length !== 1) return response({ ok: false, error: 'controller_input_invalid' }, 400);
    try {
      if (controller[1] === 'status') {
        return response({ ok: true, ...await controllerPairingStatus(env.DB, principal.accountId, body.code, undefined, sessionId) });
      }
      const machines = await listMachines(env, principal.accountId);
      const result = issue
        ? await issueControllerPairing(env.DB, principal.accountId, machines, body.connectionId, undefined, sessionId)
        : await redeemControllerPairing(env.DB, principal.accountId, machines, body.code, undefined,
          controllerDeviceName(request.headers.get('user-agent')), sessionId);
      // The invitation grants only its intended account session access to this host.
      const verificationUrl = issue ? `${url.origin}/admin/settings/connections?code=${result.code}` : undefined;
      return response({ ok: true, accountId: principal.accountId, ...result, verificationUrl }, issue ? 201 : 200);
    } catch (error) { return machineError(error); }
  }
  const match = MACHINE_ROUTE.exec(url.pathname);
  if (!match) return null;

  const [, connectionId, action] = match;
  const readOnly = request.method === 'GET';
  const requiredScope = readOnly ? MACHINE_READ : MACHINE_MANAGE;
  const principal = await resolveMachinePrincipal(request, env, identity, requiredScope);
  if (!principal.accountId) {
    return response(
      { ok: false, error: principal.error || 'unauthorized', ...(principal.retryable ? { retryable: true } : {}) },
      principal.status || 401,
      { 'cache-control': 'private, no-store', ...(principal.retryable ? { 'retry-after': '5' } : {}) },
    );
  }

  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response({ ok: false, error: 'origin_not_allowed' }, 403);
  }

  const body = request.method === 'GET' || request.method === 'DELETE'
    ? {}
    : await request.json().catch(() => ({}));

  try {
    if (!connectionId) {
      if (request.method === 'GET') {
        const machines = await listMachines(env, principal.accountId);
        const visible = machines.filter((machine) => subjectMatchesMachine(principal, machine))
          .map((machine) => {
            if (principal.subjectType !== 'connection') return machine;
            const connection = machine.connections.find((item) => item.connectionId === principal.subjectId);
            return { ...machine, ...connection, name: machine.name, connections: [connection], machineIsActive: connection.isActive };
          });
        return response({ ok: true, accountId: principal.accountId, machines: visible });
      }
      if (request.method === 'POST') {
        if (principal.subjectType !== 'account') {
          return response({ ok: false, error: 'machine_subject_cannot_create' }, 403);
        }
        return response({ ok: true, ...await mintMachineEnrollment(env, principal.accountId, body) }, 201);
      }
    } else if (connectionId === 'merge') {
      // Owner-confirmed same-device merge. Account principals only: a
      // resource-bound credential must never fold another record into itself.
      if (principal.subjectType !== 'account') {
        return response({ ok: false, error: 'machine_subject_cannot_merge' }, 403);
      }
      if (request.method !== 'POST') return response({ ok: false, error: 'method_not_allowed' }, 405);
      return response({ ok: true, ...await mergeMachines(env, principal.accountId, body) });
    } else {
      const machines = await listMachines(env, principal.accountId);
      const target = machines.find((machine) => machine.connections.some((item) => item.connectionId === connectionId));
      if (!subjectMatchesMachine(principal, target)
          || (principal.subjectType === 'connection' && principal.subjectId !== connectionId)) {
        return response({ ok: false, error: 'machine_not_found' }, 404);
      }
      if (!action) {
        if (request.method === 'PATCH') return response({ ok: true, ...await updateMachine(env, principal.accountId, connectionId, body) });
        if (request.method === 'DELETE') return response({ ok: true, ...await removeMachine(env, principal.accountId, connectionId) });
      } else if (action === 'rotate' && request.method === 'POST') {
        return response({ ok: true, ...await rotateMachineCredential(env, principal.accountId, connectionId, {
          refuseRevoked: body?.recover === true,
          expiresInSeconds: body?.expiresInSeconds ?? body?.expires_in_seconds ?? null,
        }) });
      } else if (action === 'revoke' && request.method === 'POST') {
        return response({ ok: true, ...await revokeMachineCredentials(env, principal.accountId, connectionId) });
      } else if (action === 'tunnel' && (request.method === 'PUT' || request.method === 'DELETE')) {
        return response({ ok: true, ...await setMachineTunnel(env, principal.accountId, connectionId, request.method === 'DELETE' ? null : body) });
      }
    }
    return response({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (error) {
    return machineError(error);
  }
}

const DEVICE_ENROLLMENT_ROUTE = /^\/api\/machines\/device-enrollment\/(begin|activate|keys)(?:\/(pdk_[a-z0-9]+)\/(compromise))?$/i;

async function sha256Hex(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * Claim a Decision-D enrollment code for device enrollment: same atomic
 * single-use gate as pairing redemption (bounded expiry, NULL = expired,
 * connection bound to account+instance, revoked/superseded refused). The
 * code authorizes exactly one begin; account/instance/connection come from
 * the token row, never from the request body.
 */
async function claimEnrollmentCodeForDevice(env, code) {
  const hash = await sha256Hex(code);
  const now = Math.floor(Date.now() / 1000);
  const claimed = await env.DB.prepare(
    `UPDATE terminal_enrollment_tokens SET consumed_at=?
      WHERE token_hash=? AND consumed_at IS NULL
        AND expires_at IS NOT NULL AND expires_at>?
        AND EXISTS (SELECT 1 FROM terminal_connections c
          WHERE c.account_id=terminal_enrollment_tokens.account_id
            AND c.id=terminal_enrollment_tokens.connection_id
            AND c.instance_id=terminal_enrollment_tokens.instance_id
            AND COALESCE(c.health_error,'')<>'machine_credentials_revoked'
            AND json_extract(c.provider_metadata_json,'$.superseded_by') IS NULL)
        AND EXISTS (SELECT 1 FROM terminal_instances i
          WHERE i.account_id=terminal_enrollment_tokens.account_id
            AND i.id=terminal_enrollment_tokens.instance_id)`,
  ).bind(now, hash, now).run();
  if (Number(claimed?.meta?.changes || 0) !== 1) {
    const state = await env.DB.prepare(
      `SELECT consumed_at,expires_at FROM terminal_enrollment_tokens WHERE token_hash=? LIMIT 1`,
    ).bind(hash).first();
    const error = new Error(
      state && state.consumed_at == null && (state.expires_at == null || state.expires_at <= now)
        ? 'machine_code_expired' : 'machine_code_invalid_or_used',
    );
    error.code = error.message;
    throw error;
  }
  const token = await env.DB.prepare(
    `SELECT account_id,instance_id,connection_id FROM terminal_enrollment_tokens
     WHERE token_hash=? LIMIT 1`,
  ).bind(hash).first();
  return {
    accountId: token.account_id, instanceId: token.instance_id,
    connectionId: token.connection_id, source: 'enrollment_code',
  };
}

/**
 * Device enrollment endpoints (Slice 2). Begin is authorized by an
 * authenticated account session (terminal.manage) or a Decision-D
 * enrollment code; activate is authorized by the proof-of-possession
 * signature itself; compromise/list are account operations.
 */
export async function handleDeviceEnrollmentRoute(request, env, identity = {}) {
  const url = new URL(request.url);
  const match = DEVICE_ENROLLMENT_ROUTE.exec(url.pathname);
  if (!match) return null;
  const [, action, keyId, keyAction] = match;
  const body = request.method === 'GET' ? {} : await request.json().catch(() => ({}));
  try {
    if (action === 'activate') {
      if (request.method !== 'POST') return response({ ok: false, error: 'method_not_allowed' }, 405);
      return response({ ok: true, ...await activateDeviceEnrollment(env, body) });
    }
    if (action === 'begin' && request.method === 'POST'
        && typeof body.code === 'string' && body.code.trim()) {
      const auth = await claimEnrollmentCodeForDevice(env, body.code.trim());
      return response({ ok: true, ...await beginDeviceEnrollment(env, auth, body) }, 201);
    }
    const readOnly = request.method === 'GET';
    const principal = await resolveMachinePrincipal(
      request, env, identity, readOnly ? MACHINE_READ : MACHINE_MANAGE,
    );
    if (!principal.accountId) {
      return response(
        { ok: false, error: principal.error || 'unauthorized', ...(principal.retryable ? { retryable: true } : {}) },
        principal.status || 401,
        { 'cache-control': 'private, no-store' },
      );
    }
    if (request.method !== 'GET') {
      const origin = request.headers.get('origin');
      if (origin && origin !== url.origin) return response({ ok: false, error: 'origin_not_allowed' }, 403);
    }
    if (action === 'begin' && request.method === 'POST') {
      if (principal.subjectType !== 'account') {
        return response({ ok: false, error: 'machine_subject_cannot_enroll_device' }, 403);
      }
      const auth = { accountId: principal.accountId, source: 'session' };
      return response({ ok: true, ...await beginDeviceEnrollment(env, auth, body) }, 201);
    }
    if (action === 'keys' && request.method === 'GET' && !keyId) {
      const keys = await listDeviceKeys(env, principal.accountId, url.searchParams.get('instanceId') || null);
      return response({ ok: true, keys });
    }
    if (action === 'keys' && keyAction === 'compromise' && request.method === 'POST') {
      if (principal.subjectType !== 'account') {
        return response({ ok: false, error: 'machine_subject_cannot_compromise_key' }, 403);
      }
      return response({ ok: true, ...await compromiseDeviceKey(env, principal.accountId, keyId) });
    }
    return response({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (error) {
    return machineError(error);
  }
}
