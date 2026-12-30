import { scopeCovers } from '@inneranimalmedia/agentsam-identity/core/studio-credentials';
import { lookupAccountApiKey } from './credential-authority.js';

// Browser and desktop sessions are resolved by Local Studio Identity before
// this fallback is called. CLI API keys are verified against this Worker's own
// D1 credential store; Local Studio never introspects a bearer at platform IAM.
export async function resolveStudioAccountCredential(request, env) {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization) || !env?.DB) return null;

  const bearer = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!bearer.startsWith('aak_')) return null;

  const credential = await lookupAccountApiKey(env, bearer);
  if (!credential) return null;

  const account = await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND status='active'")
    .bind(credential.accountId).first();
  if (!account?.id) return null;
  if (credential.id) {
    try {
      await env.DB.prepare('UPDATE agentsam_api_credentials SET last_used_at_unix=? WHERE id=? AND revoked_at_unix IS NULL')
        .bind(Math.floor(Date.now() / 1000), credential.id).run();
    } catch { /* usage telemetry cannot invalidate a successful authorization */ }
  }
  return { ...credential, accountId: account.id };
}

export async function resolveStudioGoalsCliCredential(request, env, { requiredScope = 'models.invoke' } = {}) {
  const credential = await resolveStudioAccountCredential(request, env);
  if (!credential) return null;
  const permissions = credential.scopes;
  const hasContext = scopeCovers(permissions, 'account.read') || permissions.includes('agentsam:context');
  const hasOperation = scopeCovers(permissions, requiredScope)
    || (['models.invoke', 'models.list'].includes(requiredScope) && permissions.includes('models:invoke'));
  if (!hasContext || !hasOperation) return null;

  return credential;
}

export async function resolveStudioGoalsCliAccount(request, env, options = {}) {
  return (await resolveStudioGoalsCliCredential(request, env, options))?.accountId ?? null;
}

export async function accountCredentialAllowsTool(db, credential, tool) {
  const scope = String(tool?.capability_key || '').trim();
  if (!credential?.accountId || !scope || !scopeCovers(credential.scopes, scope)) return false;
  if (tool.account_id && tool.account_id !== credential.accountId) return false;
  const active = await db.prepare('SELECT capability_key FROM agentsam_capabilities WHERE capability_key=? AND is_active=1 LIMIT 1')
    .bind(scope).first();
  return Boolean(active);
}
