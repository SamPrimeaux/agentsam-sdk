import {
  listMachines,
  mintMachineEnrollment,
  updateMachine,
  removeMachine,
  rotateMachineCredential,
  revokeMachineCredentials,
  setMachineTunnel,
} from './machine-pairing.js';

const MACHINE_ROUTE = /^\/api\/machines(?:\/(conn_[a-z0-9]+)(?:\/(rotate|revoke|tunnel))?)?$/i;

function response(body, status = 200, headers = {}) {
  return Response.json(body, { status, headers });
}

function machineError(error) {
  const code = String(error?.code || error?.message || 'machine_request_failed').slice(0, 120);
  console.warn('machine_request_failed', code);
  return response(
    { ok: false, error: code },
    code.endsWith('_not_found') ? 404 : code === 'machine_code_invalid_or_used' ? 403 : 400,
  );
}

/**
 * Handle browser-authenticated machine management routes.
 *
 * The session resolver returns a user principal, but terminal machine records
 * are owned by accounts.id. The caller must supply the canonical account
 * resolver; this boundary intentionally never accepts an account/user ID from
 * request parameters or headers.
 */
export async function handleMachineAccountRoute(request, env, { sessionAccount } = {}) {
  const url = new URL(request.url);
  const match = MACHINE_ROUTE.exec(url.pathname);
  if (!match) return null;

  let accountId;
  try {
    accountId = typeof sessionAccount === 'function' ? await sessionAccount() : null;
  } catch {
    return response(
      { ok: false, error: 'identity_unavailable', retryable: true },
      503,
      { 'cache-control': 'private, no-store', 'retry-after': '5' },
    );
  }
  if (!accountId) return response({ ok: false, error: 'unauthorized' }, 401, { 'cache-control': 'private, no-store' });

  if (request.method !== 'GET') {
    const origin = request.headers.get('origin');
    if (origin && origin !== url.origin) return response({ ok: false, error: 'origin_not_allowed' }, 403);
  }

  const [, connectionId, action] = match;
  const body = request.method === 'GET' || request.method === 'DELETE'
    ? {}
    : await request.json().catch(() => ({}));

  try {
    if (!connectionId) {
      if (request.method === 'GET') return response({ ok: true, machines: await listMachines(env, accountId) });
      if (request.method === 'POST') return response({ ok: true, ...await mintMachineEnrollment(env, accountId, body) }, 201);
    } else if (!action) {
      if (request.method === 'PATCH') return response({ ok: true, ...await updateMachine(env, accountId, connectionId, body) });
      if (request.method === 'DELETE') return response({ ok: true, ...await removeMachine(env, accountId, connectionId) });
    } else if (action === 'rotate' && request.method === 'POST') {
      return response({ ok: true, ...await rotateMachineCredential(env, accountId, connectionId) });
    } else if (action === 'revoke' && request.method === 'POST') {
      return response({ ok: true, ...await revokeMachineCredentials(env, accountId, connectionId) });
    } else if (action === 'tunnel' && (request.method === 'PUT' || request.method === 'DELETE')) {
      return response({ ok: true, ...await setMachineTunnel(env, accountId, connectionId, request.method === 'DELETE' ? null : body) });
    }
    return response({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (error) {
    return machineError(error);
  }
}
