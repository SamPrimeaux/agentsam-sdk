/**
 * Cloudflare connection ownership is derived from the REAL AgentSam identity
 * session (packages/identity — the same `session` cookie set by
 * /api/auth/login and every OAuth login callback).
 *
 * Host MUST pass `app` + `routeRegistry` (APP contract). createIdentityService
 * is fail-closed without them (AUTH_APP_UNRESOLVED).
 *
 * Browser-submitted account_id / user_id / owner_id / X-User-Id are never authority.
 */

import { createIdentityService, createCloudflareD1Adapter } from '../../../identity/src/server/worker-router.js';
import { lookupAccountApiKey } from '../../../identity/src/core/account-api-key.js';

const UNTRUSTED = new Set(['account_id', 'user_id', 'owner_id', 'workspace_id']);

export function rejectUntrustedOwnerHints(request, url, body = {}) {
  const headerUser = (request.headers.get('x-user-id') || '').trim();
  for (const key of UNTRUSTED) {
    if (url.searchParams.get(key)) {
      const err = new Error('untrusted_owner_hint');
      err.code = 'untrusted_owner_hint';
      throw err;
    }
    if (body && body[key]) {
      const err = new Error('untrusted_owner_hint');
      err.code = 'untrusted_owner_hint';
      throw err;
    }
  }
  // X-User-Id is vault v1 compatibility only and is never connector authority.
  return { ignoredXUserId: Boolean(headerUser) };
}

/**
 * @param {Request} request
 * @param {object} env
 * @param {URL} url
 * @param {object} body
 * @param {{ app?: { id: string }, routeRegistry?: object, resolveAccountIdForUser?: Function }} [options]
 */
export async function resolveAuthenticatedOwner(request, env, url, body, options = {}) {
  rejectUntrustedOwnerHints(request, url, body);
  // Test/portable adapters may expose an in-memory session map. Keep this
  // compatibility lane deliberately opt-in; production authority is D1.
  const fixtureToken = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  const fixtureCookie = (request.headers.get('cookie') || '').match(/(?:^|;\s*)agentsam_session=([^;]+)/)?.[1] || '';
  if (env?.fixtureSessions instanceof Map) {
    const fixtureOwner = env.fixtureSessions.get(fixtureToken || fixtureCookie);
    if (fixtureOwner) return String(fixtureOwner);
  }
  if (!env?.DB) {
    const err = new Error('unauthenticated');
    err.code = 'unauthenticated';
    throw err;
  }

  const app = options.app || null;
  const routeRegistry = options.routeRegistry || null;
  if (!app?.id || !routeRegistry) {
    const err = new Error('AUTH_APP_UNRESOLVED');
    err.code = 'AUTH_APP_UNRESOLVED';
    err.message = 'Cloudflare connection owner resolution requires host app + routeRegistry';
    throw err;
  }

  const adapter = createCloudflareD1Adapter(env.DB);
  const identity = createIdentityService({ adapter, env, app, routeRegistry });
  const ctx = await identity.sessionFromRequest(request);
  if (ctx?.user?.id) {
    const selectedAccountId = ctx.session?.account_id || '';
    let accountId;
    if (options.resolveAccountIdForUser) {
      accountId = await options.resolveAccountIdForUser(env.DB, ctx.user.id, selectedAccountId);
    } else {
      const account = await env.DB.prepare(
        `SELECT a.id FROM auth_users u
         JOIN accounts a ON a.id=COALESCE(NULLIF(?,''),u.default_account_id) AND a.status='active'
         JOIN account_memberships m ON m.account_id=a.id AND m.user_id=u.id AND m.status='active'
         WHERE u.id=? LIMIT 1`,
      ).bind(selectedAccountId,ctx.user.id).first();
      accountId = account?.id;
    }
    if (accountId) return String(accountId);
    const err = new Error('unauthenticated');
    err.code = 'unauthenticated';
    throw err;
  }

  // Native CLI sessions are local auth_sessions IDs and have already been
  // checked by identity.sessionFromRequest above. Reusable account API keys
  // are verified locally against this Worker's own D1; no IAM userinfo fallback.
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (bearer.startsWith('aak_')) {
    const key = await lookupAccountApiKey(env.DB, bearer);
    if (key) {
      const account = await env.DB.prepare(
        "SELECT id FROM accounts WHERE id=? AND status='active' LIMIT 1",
      ).bind(key.accountId).first();
      if (account?.id) return String(account.id);
    }
  }

  const err = new Error('unauthenticated');
  err.code = 'unauthenticated';
  throw err;
}
