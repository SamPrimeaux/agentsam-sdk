import { lookupServiceApiKey } from '@inneranimalmedia/agentsam-identity/core/service-api-key';

async function equalSecret(left, right) {
  const encoder = new TextEncoder();
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(String(left || ''))),
    crypto.subtle.digest('SHA-256', encoder.encode(String(right || ''))),
  ]);
  const a = new Uint8Array(leftHash);
  const b = new Uint8Array(rightHash);
  let difference = a.length ^ b.length;
  for (let index = 0; index < a.length; index += 1) difference |= a[index] ^ b[index];
  return difference === 0;
}

function scopeAllows(scopes, requiredScope) {
  const requested = String(requiredScope || '').trim();
  if (!requested) return false;
  const grants = new Set(Array.isArray(scopes) ? scopes : []);
  if (grants.has(requested)) return true;
  const parts = requested.split('.');
  for (let length = parts.length - 1; length > 0; length -= 1) {
    if (grants.has(parts.slice(0, length).join('.') + '.*')) return true;
  }
  return false;
}

/**
 * The static Worker bridge secret remains available for trusted platform
 * services. Account-owned brk_* credentials are independently resolved from
 * D1 and must present an active, exact capability scope.
 */
export async function requireStudioBridgeKey(
  request,
  env,
  { requiredScope = null, allowServiceCredential = true, subjectType = null, subjectId = null, allowResourceSubject = false } = {},
) {
  const authorization = request.headers.get('authorization') || '';
  const bearer = authorization.toLowerCase().startsWith('bearer ')
    ? authorization.slice(7).trim()
    : '';
  const token = (request.headers.get('x-bridge-key') || '').trim() || bearer;

  if (token.startsWith('brk_')) {
    if (!allowServiceCredential) {
      return { ok: false, error: 'unauthorized', status: 401 };
    }
    if (!env?.DB || typeof env.DB.prepare !== 'function') {
      return { ok: false, error: 'bridge_credential_store_unavailable', status: 503 };
    }
    if (!requiredScope) {
      return { ok: false, error: 'bridge_scope_required', status: 403 };
    }

    let credential;
    try {
      credential = await lookupServiceApiKey(env.DB, token);
    } catch {
      return { ok: false, error: 'bridge_credential_store_unavailable', status: 503 };
    }
    if (!credential) return { ok: false, error: 'unauthorized', status: 401 };

    // Account-subject credentials are account-scoped. Resource-subject service
    // credentials must be presented to a consumer that binds the exact same
    // resource; a machine/repository key never becomes an account-wide key.
    if (credential.subjectType !== 'account' && !allowResourceSubject &&
      (subjectType !== credential.subjectType || String(subjectId || '') !== credential.subjectId)) {
      return { ok: false, error: 'bridge_subject_mismatch', status: 403 };
    }

    if (requiredScope === 'terminal.read' && credential.scopes.includes('terminal.manage')) {
      // Managing a connection necessarily includes reading its current state.
    } else if (!scopeAllows(credential.scopes, requiredScope)) {
      return { ok: false, error: 'bridge_scope_denied', status: 403 };
    }

    const capability = await env.DB.prepare(
      'SELECT capability_key FROM agentsam_capabilities WHERE capability_key = ? AND is_active = 1 LIMIT 1',
    ).bind(requiredScope).first();
    if (!capability) {
      return { ok: false, error: 'bridge_capability_inactive', status: 403 };
    }

    const account = await env.DB.prepare(
      "SELECT id FROM accounts WHERE id = ? AND status = 'active' LIMIT 1",
    ).bind(credential.accountId).first();
    if (!account) return { ok: false, error: 'account_unavailable', status: 403 };

    try {
      await env.DB.prepare(
        'UPDATE agentsam_api_credentials SET last_used_at_unix = ? WHERE id = ? AND revoked_at_unix IS NULL',
      ).bind(Math.floor(Date.now() / 1000), credential.id).run();
    } catch {
      // Usage telemetry must not turn a valid authorization into a failure.
    }

    return {
      ok: true,
      source: 'service_credential',
      accountId: credential.accountId,
      credentialId: credential.id,
      clientType: credential.clientType,
      scopes: credential.scopes,
      subjectType: credential.subjectType,
      subjectId: credential.subjectId,
    };
  }

  const expected = String(env?.AGENTSAM_BRIDGE_KEY || '').trim();
  if (!expected) {
    return { ok: false, error: 'AGENTSAM_BRIDGE_KEY not configured', status: 503 };
  }
  if (!token || !(await equalSecret(token, expected))) {
    return { ok: false, error: 'unauthorized', status: 401 };
  }
  return { ok: true, source: 'platform_bridge', accountId: null, scopes: [] };
}
