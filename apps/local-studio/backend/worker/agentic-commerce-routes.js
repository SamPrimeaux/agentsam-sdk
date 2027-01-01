/** Link wallet belongs to the consenting customer, never the merchant Stripe key.
 * Uses the canonical account-owned encrypted plugin grants and refresh lease. */
import {
  CommerceError, LINK_ISSUER, LINK_RESOURCE, beginLinkAuthorization, hashLinkState,
  exchangeLinkCode, refreshLinkGrant, revokeLinkGrant, createLinkSdk, createLinkWallet,
} from '@inneranimalmedia/agentsam-payments/commerce';
import {
  savePluginOAuthState, consumePluginOAuthState, ensurePluginOAuthInstallation,
  savePluginOAuthGrant, getPluginOAuthGrant, getPluginOAuthCredentials,
  listPluginOAuthGrants, updatePluginOAuthGrantCredentials, withPluginOAuthRefreshLease,
  revokePluginOAuthGrant, markPluginOAuthGrantRefreshFailure,
} from './plugin-oauth-store.js';

const PREFIX = '/api/payments/agentic/';
const PROVIDER = 'stripe-link';
const json = (body, status = 200) => Response.json(body, { status, headers: {
  'cache-control': 'private, no-store', 'referrer-policy': 'no-referrer',
  ...(status === 202 || status === 429 ? { 'retry-after': '5' } : {}),
} });
const safeId = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,200}$/.test(v);
function config(env, origin) {
  const c = { clientId: env.STRIPE_LINK_CLIENT_ID, clientSecret: env.STRIPE_LINK_CLIENT_SECRET,
    publishableKey: env.STRIPE_LINK_PUBLISHABLE_KEY, redirectUri: env.STRIPE_LINK_REDIRECT_URI };
  if (!c.clientId || !c.clientSecret || !c.publishableKey || c.redirectUri !== origin + PREFIX + 'callback') {
    throw new CommerceError('link_not_configured', 503);
  }
  return c;
}
function metadata(row) {
  try { return JSON.parse(row?.metadata_json || '{}'); } catch { return {}; }
}
function owned(row, principal, cfg) {
  if (!row || row.provider_key !== PROVIDER || row.plugin_key !== PROVIDER || row.client_id !== cfg.clientId ||
      row.account_id !== principal.accountId || metadata(row).consenting_user_id !== principal.userId ||
      row.revoked_at || Number(row.installation_enabled) !== 1 || row.setup_status === 'disabled') {
    throw new CommerceError('link_connection_not_found', 404);
  }
  return row;
}
async function catalog(env) {
  const row = await env.DB.prepare("SELECT id,config_json FROM agentsam_plugins WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth' AND auth_type='oauth' LIMIT 1")
    .bind(PROVIDER, PROVIDER).first();
  if (!row) throw new CommerceError('link_catalog_not_registered', 503);
  let permissions;
  try { permissions = JSON.parse(row.config_json || '{}').oauth_permissions; } catch { /* fail closed */ }
  if (!Array.isArray(permissions?.available_scopes) || !permissions.available_scopes.length) throw new CommerceError('link_catalog_not_registered', 503);
  return { id: row.id, scopes: new Set(permissions.available_scopes) };
}
async function selected(env, principal, cfg, id) {
  if (!safeId(id)) throw new CommerceError('link_connection_required');
  return owned(await getPluginOAuthGrant(env, principal.accountId, id), principal, cfg);
}
async function fresh(env, principal, cfg, row, fetchImpl) {
  const prior = await getPluginOAuthCredentials(env, row);
  if (prior.expires_at > Math.floor(Date.now()/1000) + 90) return prior;
  return withPluginOAuthRefreshLease(env, row, async current => {
    // Lease reads don't include a fresh installation join; verify ownership and enabled state again.
    current = await selected(env, principal, cfg, current.installation_id);
    const credentials = await getPluginOAuthCredentials(env, current);
    if (credentials.expires_at > Math.floor(Date.now()/1000) + 90) return credentials;
    let rotated;
    try { rotated = await refreshLinkGrant(cfg, credentials, fetchImpl); }
    catch (error) {
      if (error?.code === 'link_reconnect_required') await markPluginOAuthGrantRefreshFailure(env, current, 'LINK_RECONNECT_REQUIRED', { authError: true });
      throw error;
    }
    await updatePluginOAuthGrantCredentials(env, current, rotated, { scopes: rotated.scopes, expiresAt: rotated.expires_at });
    const persisted = await getPluginOAuthCredentials(env, await selected(env, principal, cfg, current.installation_id));
    if (persisted.refresh_token !== rotated.refresh_token) throw new CommerceError('link_grant_changed', 409);
    return persisted;
  });
}
async function callback(request, env, principal, cfg, fetchImpl) {
  const url = new URL(request.url);
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  if (!state || !/^[A-Za-z0-9_-]{43}$/.test(state)) throw new CommerceError('link_callback_invalid');
  const stateHash = await hashLinkState(state);
  // Verify owner before consuming a single-use state. The canonical consumer CAS is the replay gate.
  const pending = await env.DB.prepare('SELECT account_id,plugin_id,provider_key,client_id,redirect_uri,metadata_json FROM agentsam_plugin_oauth_states WHERE state_hash=? AND consumed_at IS NULL AND expires_at>unixepoch()')
    .bind(stateHash).first();
  const registered = await catalog(env);
  if (!pending || pending.account_id !== principal.accountId || pending.plugin_id !== registered.id ||
      metadata(pending).consenting_user_id !== principal.userId || pending.provider_key !== PROVIDER || pending.client_id !== cfg.clientId || pending.redirect_uri !== cfg.redirectUri) throw new CommerceError('link_callback_invalid');
  const consumed = await consumePluginOAuthState(env, stateHash);
  if (!consumed || consumed.row.flow_kind !== 'provider' || consumed.payload.consenting_user_id !== principal.userId) throw new CommerceError('link_callback_invalid');
  if (!code || url.searchParams.has('error')) throw new CommerceError('link_consent_declined', 403);
  const grant = await exchangeLinkCode(cfg, code, consumed.payload.verifier, fetchImpl);
  if (!grant.scopes.includes('userinfo:read')) throw new CommerceError('link_identity_consent_required', 403);
  // The provider's stable ID is the only valid identifier; do not fall back to email.
  let profile;
  try { profile = await createLinkSdk(grant.access_token, fetchImpl).userInfo.retrieve(); } catch { throw new CommerceError('link_identity_unavailable', 502); }
  if (!safeId(profile?.id)) throw new CommerceError('link_identity_unavailable', 502);
  // Qualify by consenting actor even within shared organizations. Never let a different member use this grant.
  const identity = await hashLinkState(principal.userId + ':' + profile.id);
  const { plugin, installation } = await ensurePluginOAuthInstallation(env, {
    accountId: principal.accountId, pluginKey: PROVIDER, providerKey: PROVIDER, instanceKey: identity, providerAccountId: identity,
  });
  // Do not accept permissions beyond both the request and registered catalog.
  const requested = new Set(consumed.payload.requested_scopes);
  grant.scopes = grant.scopes.filter(s => requested.has(s) && registered.scopes.has(s));
  const requestedActions = new Set(consumed.payload.requested_actions);
  grant.financialActions = grant.financialActions.filter(a => requestedActions.has(a));
  await savePluginOAuthGrant(env, {
    accountId: principal.accountId, pluginId: plugin.id, installationId: installation.id,
    providerKey: PROVIDER, providerAccountId: identity, clientId: cfg.clientId,
    grantKind: 'provider', resourceUrl: LINK_RESOURCE, issuerUrl: LINK_ISSUER,
    credentials: grant, scopes: grant.scopes, expiresAt: grant.expires_at,
    metadata: { consenting_user_id: principal.userId, scope_provenance: 'token_response' },
  }, { stateHash, stateFlowKind: 'provider' });
  // Return to a safe first-party settings route. No code/token in the redirect.
  return new Response(null, { status: 303, headers: { location: '/api/connections/stripe-link/start', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
}

export async function handleAgenticCommerceRoutes(request, env, { resolvePrincipal, fetchImpl = fetch }) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  const action = url.pathname.slice(PREFIX.length);
  const get = action === 'callback' || action === 'connections';
  const allowed = ['callback','connections','connect','disconnect','spend','spend-status','spend-cancel','sources','balances','transactions'];
  if (!allowed.includes(action)) return json({ error: 'link_route_not_found' }, 404);
  if (request.method !== (get ? 'GET' : 'POST')) return json({ error: 'method_not_allowed' }, 405);
  if (!get && request.headers.get('origin') !== url.origin) return json({ error: 'origin_not_allowed' }, 403);
  try {
    const principal = await resolvePrincipal();
    if (!safeId(principal?.userId) || !safeId(principal?.accountId)) throw new CommerceError('authentication_required', 401);
    if (!env.DB) throw new CommerceError('link_storage_unavailable', 503);
    const cfg = config(env, url.origin);
    if (action === 'callback') return await callback(request, env, principal, cfg, fetchImpl);
    if (action === 'connections') {
      const rows = await listPluginOAuthGrants(env, principal.accountId, { providerKey: PROVIDER, pluginKey: PROVIDER, clientId: cfg.clientId });
      return json({ connections: rows.filter(row => metadata(row).consenting_user_id === principal.userId).map(row => ({
        id: row.installation_id, scopes: JSON.parse(row.scopes_json || '[]'), enabled: Number(row.installation_enabled) === 1,
        expiresAt: row.expires_at ?? null,
      })) });
    }
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new CommerceError('link_request_invalid');
    if (action === 'connect') {
      const registered = await catalog(env);
      const intent = await beginLinkAuthorization(cfg, { payments: body.payments, financialActions: body.financialActions ?? [] });
      if (intent.scopes.some(s => !registered.scopes.has(s))) throw new CommerceError('link_scope_not_registered', 403);
      await savePluginOAuthState(env, {
        accountId: principal.accountId, pluginId: registered.id, providerKey: PROVIDER, clientId: cfg.clientId,
        resourceUrl: LINK_RESOURCE, redirectUri: cfg.redirectUri, stateHash: intent.stateHash, verifier: intent.verifier,
        scopes: intent.scopes, expiresAt: intent.expiresAt, flowKind: 'provider',
        payload: { consenting_user_id: principal.userId, requested_scopes: intent.scopes, requested_actions: intent.actions },
        metadata: { consenting_user_id: principal.userId },
      });
      return json({ authorizeUrl: intent.authorizeUrl });
    }
    const row = await selected(env, principal, cfg, body.connectionId);
    if (action === 'disconnect') {
      // Serialize remote revocation with rotating refresh. Expire even consumed in-flight callback state
      // belonging to this actor, so the guarded upsert cannot silently restore the disconnected grant.
      await env.DB.prepare("UPDATE agentsam_plugin_oauth_states SET expires_at=0 WHERE account_id=? AND plugin_id=? AND provider_key=? AND json_extract(metadata_json,'$.consenting_user_id')=? AND expires_at>unixepoch()")
        .bind(principal.accountId, row.plugin_id, PROVIDER, principal.userId).run();
      return await withPluginOAuthRefreshLease(env, row, async () => {
        const current = await selected(env, principal, cfg, body.connectionId);
        await revokeLinkGrant(cfg, await getPluginOAuthCredentials(env, current), fetchImpl);
        await revokePluginOAuthGrant(env, principal.accountId, current.installation_id);
        return json({ disconnected: true });
      });
    }
    const grant = await fresh(env, principal, cfg, row, fetchImpl);
    const registered = await catalog(env);
    const permittedGrant = { ...grant, scopes: grant.scopes.filter(scope => registered.scopes.has(scope)) };
    const wallet = createLinkWallet(permittedGrant, { mode: env.STRIPE_LINK_LIVE_SPEND === 'enabled' ? 'live' : 'test', fetchImpl });
    // No credential retrieval endpoint, full financial exports or arbitrary MPP HTTP proxy.
    switch (action) {
      case 'spend': return json(await wallet.proposeSpend(body.proposal));
      case 'spend-status': return json(await wallet.getSpend(body.spendId));
      case 'spend-cancel': return json(await wallet.cancelSpend(body.spendId));
      case 'sources': return json(await wallet.listSources(body.query ?? {}));
      case 'balances': return json(await wallet.listBalances(body.query ?? {}));
      case 'transactions': return json(await wallet.listTransactions(body.query ?? {}));
      default: throw new CommerceError('link_route_not_found', 404);
    }
  } catch (error) {
    if (error instanceof CommerceError) return json({ error: error.code }, error.status);
    // Never return or log a third-party response, token, OAuth code or financial details.
    return json({ error: 'link_operation_unavailable' }, 503);
  }
}
