// Agent-facing delegated credential operations. A delegation root (a service
// credential its owner authorized to delegate) exchanges itself for short-lived,
// narrower credentials. Authority is decided by the credential registry, never
// by this route: account, root and subject come from the verified bearer.
import { lookupServiceApiKey } from '@inneranimalmedia/agentsam-identity/core/service-api-key';
import {
  DelegationError,
  isMissingDelegationSchema,
  issueDelegatedCredential,
  renewDelegatedCredential,
  revokeDelegatedChild,
} from './agentsam-credentials-mint.js';

const ROUTE = /^\/api\/agent\/credentials(?:\/([A-Za-z0-9_-]{4,80})(?:\/(renew))?)?$/;
const HEADERS = { 'cache-control': 'private, no-store' };

const reply = (body, status = 200) => Response.json(body, { status, headers: HEADERS });

function publicCredential(minted) {
  const now = Math.floor(Date.now() / 1000);
  return {
    id: minted.id,
    kind: minted.kind,
    prefix: minted.prefix,
    client_type: minted.client_type,
    subject_type: minted.subject_type,
    subject_id: minted.subject_id,
    parent_credential_id: minted.parent_credential_id,
    agent_run_id: minted.agent_run_id || null,
    scopes: minted.scopes,
    created_at_unix: minted.created_at_unix,
    expires_at_unix: minted.expires_at_unix,
    expires_in: minted.expires_at_unix ? Math.max(0, minted.expires_at_unix - now) : null,
  };
}

/** @returns {Promise<Response|null>} null when the path is not a delegated-credential route. */
export async function handleDelegatedCredentialRoute(request, env) {
  const url = new URL(request.url);
  const match = ROUTE.exec(url.pathname);
  if (!match) return null;
  const [, credentialId, action] = match;

  const authorization = request.headers.get('authorization') || '';
  const bearer = /^Bearer\s+\S+$/i.test(authorization) ? authorization.replace(/^Bearer\s+/i, '').trim() : '';
  if (!bearer.startsWith('brk_')) return reply({ ok: false, error: 'unauthorized' }, 401);
  if (!env?.DB?.prepare) return reply({ ok: false, error: 'credential_store_unavailable', retryable: true }, 503);

  let root;
  try { root = await lookupServiceApiKey(env.DB, bearer); }
  catch { return reply({ ok: false, error: 'credential_store_unavailable', retryable: true }, 503); }
  if (!root) return reply({ ok: false, error: 'unauthorized' }, 401);

  try {
    if (!credentialId && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const minted = await issueDelegatedCredential(env, {
        accountId: root.accountId,
        parentCredentialId: root.id,
        scopes: Array.isArray(body.scopes) ? body.scopes : [],
        subjectType: body.subject_type,
        subjectId: body.subject_id,
        ttlSeconds: body.ttl_seconds,
        name: body.name,
        agentRunId: body.agent_run_id,
      });
      return reply({ ok: true, credential: publicCredential(minted), token_type: 'Bearer', secret_once: minted.secret_once }, 201);
    }
    if (credentialId && action === 'renew' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const minted = await renewDelegatedCredential(env, {
        accountId: root.accountId, parentCredentialId: root.id, credentialId, ttlSeconds: body.ttl_seconds,
      });
      return reply({ ok: true, credential: publicCredential(minted), token_type: 'Bearer', secret_once: minted.secret_once });
    }
    if (credentialId && !action && request.method === 'DELETE') {
      const result = await revokeDelegatedChild(env, { accountId: root.accountId, parentCredentialId: root.id, credentialId });
      return reply({ ok: result.ok, revoked_at_unix: result.revoked_at_unix }, result.ok ? 200 : 404);
    }
    return reply({ ok: false, error: 'method_not_allowed' }, 405);
  } catch (error) {
    if (error instanceof DelegationError) return reply({ ok: false, error: error.code, detail: error.message }, error.status);
    if (isMissingDelegationSchema(error)) return reply({ ok: false, error: 'delegation_unavailable', retryable: true }, 503);
    console.warn('delegated_credential_failed', error?.code || error?.name || 'unknown');
    return reply({ ok: false, error: 'delegated_credential_failed' }, 500);
  }
}
