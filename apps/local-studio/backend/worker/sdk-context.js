import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';

function bearerFrom(request) {
  const value = String(request?.headers?.get?.('authorization') || '');
  const match = value.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : '';
}

function json(body, status = 200) {
  return Response.json(body, {
    status,
    headers: { 'cache-control': 'private, no-store' },
  });
}

/**
 * Account context for AgentSam SDK clients.
 *
 * Interactive CLI login uses the Local Studio identity_native_handoffs flow
 * and arrives here with the resulting auth_sessions bearer. Headless SDK
 * clients use an account-subject aak_* credential from agentsam_api_credentials.
 * brk_* service credentials are intentionally not promoted to human/account
 * identity; their consumer must enforce the credential's bound subject.
 */
export async function handleSdkContextRequest(request, env, options = {}) {
  if (request.method !== 'GET') return json({ ok: false, error: 'method_not_allowed' }, 405);
  if (!env?.DB?.prepare) return json({ ok: false, error: 'identity_store_unavailable' }, 503);

  let principal = null;
  try {
    principal = await options.resolveSessionUser?.(request, env) || null;
  } catch {
    return json({ ok: false, error: 'identity_store_unavailable' }, 503);
  }

  let accountId = '';
  let userId = null;
  let authType = '';
  let tokenPermissions = [];
  let credential = null;

  if (principal?.id) {
    userId = String(principal.id);
    try {
      accountId = String(await options.resolveAccountIdForUser?.(env.DB, userId) || '');
    } catch {
      return json({ ok: false, error: 'identity_store_unavailable' }, 503);
    }
    if (!accountId) return json({ ok: false, error: 'account_membership_unavailable' }, 403);
    authType = 'local_studio_session';
    tokenPermissions = ['*'];
  } else {
    const bearer = bearerFrom(request);
    if (!bearer) return json({ ok: false, error: 'unauthorized' }, 401);
    if (bearer.startsWith('brk_')) {
      return json({ ok: false, error: 'service_credential_is_not_account_identity' }, 403);
    }

    let resolved;
    try {
      resolved = await lookupAccountApiKey(env.DB, bearer);
    } catch {
      return json({ ok: false, error: 'identity_store_unavailable' }, 503);
    }
    if (!resolved?.accountId) return json({ ok: false, error: 'invalid_account_credential' }, 401);

    accountId = resolved.accountId;
    authType = 'api_key';
    tokenPermissions = resolved.scopes || [];
    credential = {
      id: resolved.id,
      client_type: resolved.clientType,
      status: 'active',
      scopes: tokenPermissions,
    };
    await env.DB.prepare(
      'UPDATE agentsam_api_credentials SET last_used_at_unix = ? WHERE id = ? AND account_id = ? AND revoked_at_unix IS NULL',
    ).bind(Math.floor(Date.now() / 1000), resolved.id, accountId).run().catch(() => {});
  }

  let account;
  try {
    account = await env.DB.prepare(
      "SELECT id, display_name, email, status FROM accounts WHERE id = ? LIMIT 1",
    ).bind(accountId).first();
  } catch {
    return json({ ok: false, error: 'identity_store_unavailable' }, 503);
  }
  if (!account || account.status !== 'active') {
    return json({ ok: false, error: 'account_unavailable' }, 403);
  }

  const email = String(principal?.email || account.email || '').trim() || null;
  const displayName = String(
    principal?.display_name || principal?.displayName || account.display_name || email || accountId,
  ).trim();

  return json({
    ok: true,
    authenticated: true,
    auth_type: authType,
    user_id: userId,
    account_id: accountId,
    owner_account_id: accountId,
    email,
    user: principal ? {
      id: userId,
      email,
      display_name: displayName,
    } : null,
    account: {
      id: accountId,
      display_name: displayName,
      email,
    },
    credential,
    tokenPermissions,
    token_permissions: tokenPermissions,
  });
}
