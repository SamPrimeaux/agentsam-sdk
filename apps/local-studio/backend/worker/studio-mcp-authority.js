import { lookupAccountApiKey } from '@inneranimalmedia/agentsam-identity/core/account-api-key';
import { lookupServiceApiKey } from '@inneranimalmedia/agentsam-identity/core/service-api-key';
import { createAccountWorkspacePolicy } from '@inneranimalmedia/agentsam-identity/server/mcp-workspace-policy';

function scopeAllows(scopes, required) {
  const requested = String(required || '').trim();
  const grants = new Set(Array.isArray(scopes) ? scopes : []);
  if (!requested) return false;
  if (grants.has(requested)) return true;
  const parts = requested.split('.');
  for (let length = parts.length - 1; length > 0; length -= 1) {
    if (grants.has(parts.slice(0, length).join('.') + '.*')) return true;
  }
  return false;
}

async function capabilityIsActive(db, capability) {
  const row = await db.prepare(
    'SELECT capability_key FROM agentsam_capabilities WHERE capability_key = ? AND is_active = 1 LIMIT 1',
  ).bind(capability).first();
  return Boolean(row);
}

async function localApiKeyContext(env, bearer) {
  if (bearer.startsWith('aak_')) {
    const key = await lookupAccountApiKey(env.DB, bearer);
    return key ? {
      auth_type: 'agentsam_api_key',
      owner_account_id: key.accountId,
      tokenPermissions: key.scopes,
    } : null;
  }
  if (bearer.startsWith('brk_')) {
    const key = await lookupServiceApiKey(env.DB, bearer);
    if (!key) return null;
    return {
      auth_type: 'agentsam_bridge_key',
      owner_account_id: key.accountId,
      tokenPermissions: key.scopes,
      credentialId: key.id,
    };
  }
  return null;
}

// Interactive sessions remain the preferred route. Non-interactive callers
// must present a locally issued account or service credential; no remote
// introspection or caller-supplied account id is trusted.
export async function resolveMcpCliAccount(request, env, purpose) {
  const authorization = request.headers.get('authorization') || '';
  const bearerHeader = authorization.toLowerCase().startsWith('bearer ')
    ? authorization.slice(7).trim()
    : '';
  const bearer = bearerHeader || (request.headers.get('x-bridge-key') || '').trim();
  if (!bearer || !env?.DB) return null;
  const context = await localApiKeyContext(env, bearer);
  if (!context) return null;

  const scopes = context.tokenPermissions || [];
  if (context.auth_type === 'agentsam_api_key') {
    // Personal API keys may read a local workspace policy when explicitly
    // granted local execution plus account/workspace read authority.
    if (purpose !== 'workspace') return null;
    if (!(scopes.includes('terminal:exec:local') &&
      (scopes.includes('account:read') || scopes.includes('iam:workspaces')))) return null;
  } else if (context.auth_type === 'agentsam_bridge_key') {
    let required = '';
    if (purpose === 'registry') {
      if (request.method === 'GET') required = 'mcp.servers.read';
      else if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) required = 'mcp.servers.write';
      else return null;
    } else if (purpose === 'workspace') {
      const operation = new URL(request.url).searchParams.get('operation') || '';
      if (!['workspace.read', 'workspace.stat', 'workspace.list'].includes(operation)) return null;
      if (!scopeAllows(scopes, 'mcp.servers.read')) return null;
      required = operation;
    } else {
      return null;
    }

    if (!scopeAllows(scopes, required)) return null;
    if (!(await capabilityIsActive(env.DB, required))) return null;
    if (context.credentialId) {
      try {
        await env.DB.prepare(
          'UPDATE agentsam_api_credentials SET last_used_at_unix = ? WHERE id = ? AND revoked_at_unix IS NULL',
        ).bind(Math.floor(Date.now() / 1000), context.credentialId).run();
      } catch {
        // Usage telemetry must not invalidate a successfully resolved credential.
      }
    }
  } else {
    return null;
  }

  const account = await env.DB.prepare("SELECT id FROM accounts WHERE id=? AND status='active'")
    .bind(context.owner_account_id).first();
  return account?.id || null;
}

export async function handleMcpWorkspacePolicy(request, env, accountId) {
  const reply = (body, status) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } });
  if (!accountId) return reply({ ok: false, error: 'unauthorized' }, 401);
  if (request.method !== 'GET') return reply({ ok: false, error: 'method_not_allowed' }, 405);
  const q = new URL(request.url).searchParams;
  const workspaceId = q.get('workspace_id');
  const connectionId = q.get('connection_id');
  const operation = q.get('operation');
  if (![workspaceId, connectionId].every((value) => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value)) ||
    !['workspace.read', 'workspace.stat', 'workspace.list'].includes(operation)) {
    return reply({ ok: false, error: 'mcp_workspace_context_invalid' }, 400);
  }
  const decision = await createAccountWorkspacePolicy({ db: env.DB, accountId, workspaceId, connectionId })({
    principal: { kind: 'oauth', account_id: accountId },
    operation,
  });
  return decision.allowed
    ? reply({ ok: true, accountId, workspaceId, connectionId, instanceId: decision.instanceId, root: decision.root }, 200)
    : reply({ ok: false, error: decision.reason }, 403);
}
