import { lookupAccountApiKey } from './credential-authority.js';
import { listPlugins } from '@inneranimalmedia/agentsam-sdk/plugins';

// Explicit, bounded private service-binding probe. Report only the documented
// readiness state, never the root key, key records, external configuration or
// an operation authorization. Older ASRust deployments may omit KMS entirely.
async function readCryptographicAuthority(env, authType, tokenPermissions) {
  const result = {
    source: authType === 'api_key' ? (env.ASRUST ? 'asrust' : 'identity_registry') : 'auth_sessions',
    binding_state: env.ASRUST ? 'bound_unverified' : 'not_bound',
    kms_state: 'unknown',
    explicit_kms_scopes: authType === 'api_key'
      ? tokenPermissions.filter(scope => typeof scope === 'string' && /^kms\.[a-z0-9_.]+$/.test(scope))
      : [],
    operations_verified: false,
  };
  if (!env.ASRUST) return result;
  try {
    const response = await env.ASRUST.fetch('https://auth.internal/health', { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return { ...result, binding_state: 'unavailable' };
    const data = await response.json();
    if (data?.project !== 'asrust' || data?.status !== 'ok') return { ...result, binding_state: 'unavailable' };
    return { ...result, binding_state: 'responded',
      kms_state: ['configured', 'not_configured'].includes(data.kms?.status) ? data.kms.status : 'unknown' };
  } catch { return { ...result, binding_state: 'unavailable' }; }
}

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

  const requestedAccount = String(request.headers.get('x-agentsam-account') || '').trim();
  let principal = null;
  let authSession = null;
  try {
    // auth_sessions is the session SSOT: when the caller presents a session
    // credential, surface that row's id so CLI/RC identity aligns to it.
    // API-key authority has no auth session and reports session: null.
    const ctx = await options.resolveSessionContext?.(request, env) || null;
    principal = ctx?.user || await options.resolveSessionUser?.(request, env) || null;
    if (principal?.id && ctx?.session?.id) {
      authSession = {
        id: String(ctx.session.id),
        source: 'auth_sessions',
        // The session row belongs to this login principal; account_id is
        // present only where the hosted schema carries it.
        user_id: ctx.session.user_id ? String(ctx.session.user_id) : String(principal.id),
        account_id: ctx.session.account_id ? String(ctx.session.account_id) : null,
        type: ctx.session.type || null,
        expires_at: ctx.session.expires_at ?? null,
      };
    }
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
      accountId = String(await options.resolveAccountIdForUser?.(env.DB, userId, requestedAccount || authSession?.account_id || "") || '');
    } catch {
      return json({ ok: false, error: 'identity_store_unavailable' }, 503);
    }
    if (!accountId || (requestedAccount && requestedAccount !== accountId)) {
      return json({ ok: false, error: 'account_membership_unavailable' }, 403);
    }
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
      resolved = await lookupAccountApiKey(env, bearer);
    } catch {
      return json({ ok: false, error: 'identity_store_unavailable' }, 503);
    }
    if (!resolved?.accountId) return json({ ok: false, error: 'invalid_account_credential' }, 401);

    accountId = resolved.accountId;
    if (requestedAccount && requestedAccount !== accountId) {
      return json({ ok: false, error: 'account_membership_unavailable' }, 403);
    }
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

  // Email alignment: accounts.email is the account row of record,
  // auth_users.email (the session principal) is the login user's email, and
  // auth_sessions.email is only a login-time snapshot — never an override.
  // API-key authority has no user, so its account email stands alone.
  const accountEmail = String(account.email || '').trim() || null;
  const userEmail = principal ? String(principal.email || '').trim() || null : null;
  const email = userEmail || accountEmail;
  const accountDisplayName = String(account.display_name || '').trim() || null;
  const userDisplayName = principal
    ? String(principal.display_name || principal.displayName || '').trim() || null
    : null;
  const displayName = userDisplayName || accountDisplayName || email || accountId;

  let capabilityCatalog;
  let providerInventory;
  let toolCatalog;
  if (new URL(request.url).searchParams.get('include') === 'capabilities') {
    try {
      const result = await env.DB.prepare(
        'SELECT capability_key, domain, verb, description, is_mutating FROM agentsam_capabilities WHERE is_active = 1 ORDER BY domain, verb'
      ).all();
      capabilityCatalog = { state: 'verified', observed_at: new Date().toISOString(),
        source: 'agentsam_capabilities', capabilities: result.results || [] };
    } catch {
      capabilityCatalog = { state: 'unavailable', reason: 'capability_catalog_unavailable', capabilities: [] };
    }
    // Account-wide inventory is deliberately distinct from the public scope
    // vocabulary. Do not expose provider grants to a narrowly scoped key.
    if (tokenPermissions.includes('*')) {
      // The canonical runtime read model, projected to safe catalog metadata only.
      // Account credentials may inspect their own and global definitions; never another account's rows.
      try {
        const result = await env.DB.prepare(`SELECT id, tool_key, tool_name, display_name, domain, tool_category, description, capability_key, capabilities_json, plugin_key, handler_type, dispatch_target, risk_level, requires_approval, is_active, is_degraded, connector_visible, oauth_visible, is_global
          FROM v_agentsam_tools_runtime
          WHERE account_id = ? OR account_id IS NULL
          ORDER BY domain, tool_key, id`).bind(accountId).all();
        // Explicit output projection also protects against unexpected adapter fields.
        const fields = ['id','tool_key','tool_name','display_name','domain','tool_category','description','capability_key','capabilities_json','plugin_key','handler_type','dispatch_target','risk_level','requires_approval','is_active','is_degraded','connector_visible','oauth_visible','is_global'];
        const tools = (result.results || []).map(row => Object.fromEntries(fields.map(key => [key, row[key] ?? null])));
        toolCatalog = { state: 'observed', source: 'v_agentsam_tools_runtime', observed_at: new Date().toISOString(), tools, note: 'Registry metadata, not execution authorization or a live handler probe.' };
      } catch {
        toolCatalog = { state: 'unavailable', reason: 'tool_catalog_unavailable', tools: [] };
      }
      try {
        const [plugins, grants] = await Promise.all([
          listPlugins(env.DB, { accountId, includeDisabled: true }),
          env.DB.prepare(
            'SELECT plugin_id, installation_id, provider_key, provider_account_id, scopes_json, expires_at, revoked_at, last_refresh_at FROM agentsam_plugin_oauth_grants WHERE account_id = ? ORDER BY provider_key, installation_id'
          ).bind(accountId).all(),
        ]);
        // These are already account-owned connection stores. Read only safe metadata;
        // identity_provider_connections.user_id is a legacy column referencing accounts.id.
        // Independent failures must not erase the plugin grant inventory.
        const readMetadata = async (sql) => {
          try { return {state:'observed', rows:(await env.DB.prepare(sql).bind(accountId).all()).results || []}; }
          catch { return {state:'unavailable',rows:[]}; }
        };
        const [vault, login, cloud] = await Promise.all([
          readMetadata('SELECT id, service_name, kind, secret_type, project_id, expires_at, last_used_at, scopes_json FROM user_secrets WHERE account_id=? AND is_active=1 ORDER BY service_name,id'),
          readMetadata('SELECT id,provider,granted_scopes_json,expires_at,refreshable,updated_at FROM identity_provider_connections WHERE user_id=? ORDER BY provider,id'),
          readMetadata('SELECT id,provider,auth_strategy,provider_project_id,status,last_verified_at FROM cloud_provider_connections WHERE owner_account_id=? ORDER BY provider,id'),
        ]);
        const parseScopes = value => { try { const result=JSON.parse(value||'[]');return Array.isArray(result)?result.filter(v=>typeof v==='string'):[]; } catch{return [];} };
        providerInventory = {
          state: 'observed', observed_at: new Date().toISOString(),
          vault:{state:vault.state,credentials:vault.rows.map(row=>({
            id:row.id,provider:row.service_name,kind:row.kind,secret_type:row.secret_type,
            project_id:row.project_id,expires_at:row.expires_at,last_used_at:row.last_used_at,scopes:parseScopes(row.scopes_json),
          }))},
          identity_connections:{state:login.state,connections:login.rows.map(row=>({
            id:row.id,provider:row.provider,scopes:parseScopes(row.granted_scopes_json),
            expires_at:row.expires_at,refreshable:Number(row.refreshable)===1,updated_at:row.updated_at,
          }))},
          cloud_connections:{state:cloud.state,connections:cloud.rows.map(row=>({
            id:row.id,provider:row.provider,auth_strategy:row.auth_strategy,provider_project_id:row.provider_project_id,
            status:row.status,last_verified_at:row.last_verified_at,
          }))},
          installations: plugins.map(row => ({
            plugin_id: row.id, plugin_key: row.plugin_key, provider_key: row.provider_key,
            installation_id: row.installation_id, enabled: Number(row.is_enabled) === 1,
            setup_status: row.setup_status, health_status: row.health_status, last_health_at: row.last_health_at,
          })),
          grants: (grants.results || []).map(row => {
            let scopes = [];
            try { const parsed = JSON.parse(row.scopes_json); if (Array.isArray(parsed)) scopes = parsed.filter(value => typeof value === 'string'); } catch {}
            return { plugin_id: row.plugin_id, installation_id: row.installation_id,
              provider_key: row.provider_key, provider_account_id: row.provider_account_id,
              scopes, expires_at: row.expires_at, revoked_at: row.revoked_at, last_refresh_at: row.last_refresh_at };
          }),
          note: 'Recorded grants and health are not live provider authorization or effective shared-grant resolution.',
        };
        if (new URL(request.url).searchParams.get('probe') === 'providers') {
          try {
            const probe = options.probeProviderConnections || (await import('./provider-evidence.js')).probeHostedProviderConnections;
            providerInventory.verification = await probe(env,accountId);
          } catch { providerInventory.verification = {state:'unavailable'}; }
        }
      } catch {
        providerInventory = { state: 'unavailable', reason: 'account_provider_inventory_unavailable' };
      }
    } else {
      providerInventory = { state: 'not_requested_by_authority', reason: 'account_wide_inventory_requires_account_authority' };
      toolCatalog = { state: 'not_requested_by_authority', reason: 'account_wide_inventory_requires_account_authority', tools: [] };
    }
  }

  const cryptographicAuthority = new URL(request.url).searchParams.get('probe') === 'asrust'
    ? await readCryptographicAuthority(env, authType, tokenPermissions) : undefined;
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
      email: userEmail,
      display_name: userDisplayName,
    } : null,
    account: {
      id: accountId,
      email: accountEmail,
      display_name: accountDisplayName,
      status: account.status,
      user_id: userId,
    },
    credential,
    session: authSession ? { ...authSession, account_id: authSession.account_id || accountId } : null,
    session_id: authSession?.id || null,
    tokenPermissions,
    token_permissions: tokenPermissions,
    ...(cryptographicAuthority ? { cryptographic_authority: cryptographicAuthority } : {}),
    ...(capabilityCatalog ? { capability_catalog: capabilityCatalog } : {}),
    ...(providerInventory ? { provider_inventory: providerInventory } : {}),
    ...(toolCatalog ? { tool_catalog: toolCatalog } : {}),
  });
}
