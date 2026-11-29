import { resolveIamIssuer } from '@inneranimalmedia/agentsam-identity/contracts/auth-config';

// CLI tokens use the same verified platform authority as agentsam whoami.
// Browser OAuth remains supported; API keys must explicitly carry both the
// AgentSam context and model-invocation grants before they can control runs.
export async function resolveStudioGoalsCliAccount(request, env, fetchImpl = fetch) {
  const authorization = request.headers.get('authorization') || '';
  if (!/^Bearer\s+\S+$/i.test(authorization) || !env.DB || !env.IAM_OAUTH_ISSUER) return null;
  const url = new URL('/api/sdk/context',resolveIamIssuer(env));
  const response = await fetchImpl(url,{
    headers: { authorization, accept: 'application/json' },
    // Cloudflare Workers do not implement redirect:'error'. Manual mode
    // preserves the no-redirect security boundary without rejecting every fetch.
    redirect: 'manual', signal: AbortSignal.timeout(8000),
  });
  if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) return null;
  if (response.status === 401 || response.status === 403) return null;
  if (!response.ok) throw new Error('account_authority_unavailable');
  const context = await response.json();
  if (!context.owner_account_id) return null;
  if (context.auth_type === 'agentsam_api_key') {
    const permissions = new Set(Array.isArray(context.tokenPermissions) ? context.tokenPermissions : []);
    if (!permissions.has('agentsam:context') || !permissions.has('models:invoke')) return null;
  } else if (context.auth_type !== 'agentsam_browser_oauth') {
    return null;
  }
  const account = await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND status='active'")
    .bind(context.owner_account_id).first();
  return account?.id || null;
}
