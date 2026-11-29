import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';

// Browser and desktop sessions are resolved by Local Studio Identity before
// this fallback is called. CLI API keys are verified against this Worker's own
// D1 credential store; Local Studio never introspects a bearer at platform IAM.
export async function resolveStudioGoalsCliAccount(request, env) {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization) || !env?.DB) return null;

  const bearer = authorization.replace(/^Bearer\s+/i, '').trim();
  if (!bearer.startsWith('aak_')) return null;

  const credential = await lookupAccountApiKey(env.DB, bearer);
  if (!credential) return null;

  const permissions = new Set(credential.scopes);
  if (!permissions.has('agentsam:context') || !permissions.has('models:invoke')) return null;

  const account = await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND status='active'")
    .bind(credential.accountId).first();
  return account?.id || null;
}
