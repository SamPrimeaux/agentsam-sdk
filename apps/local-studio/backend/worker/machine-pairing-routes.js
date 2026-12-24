import { scopeCovers } from '@inneranimalmedia/agentsam-identity/core/studio-credentials';
import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';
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
    code.endsWith('_not_found') ? 404 : code === 'machine_code_invalid_or_used' ? 403
      : code === 'machine_connection_revoked' ? 409 : 400,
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
    try { credential = await lookupAccountApiKey(env.DB, bearer); }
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
