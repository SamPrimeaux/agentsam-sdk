import {
  CLOUDFLARE_CALLBACK_PATH,
  CLOUDFLARE_OAUTH_TOKEN_URL,
  CLOUDFLARE_OAUTH_REVOKE_URL,
  buildAuthorizeUrl,
  cloudflareConnectionSafeStatus,
  resolveCloudflareOAuthClient,
  assertConnectionOwner,
  upsertCloudflareUserOauthToken,
  upsertCloudflareOauthForDiscoveredAccounts,
  setPreferredCloudflareAccount,
  revokeCloudflareUserOauthTokens,
  loadCloudflareConnectionRecord,
  listCloudflareConnectionRecords,
  loadCloudflareFromUserOauthTokens,
  createCloudflareApiClient,
} from './index.js';
import { cloudflareMediaConnectUrl, discoverCloudflareMedia, listCloudflareR2Objects } from './families/media.js';
import { resolveAuthenticatedOwner } from './owner.js';
import { loadProviderPermissionCatalog, resolvePermissionScopes, activeGrantedScopes, listProviderScopeOptions } from './scope-registry.js';
import { decryptSecret, sealToken, vaultConfigured } from './vault.js';

const OAUTH_STATE_PROVIDER = 'cloudflare';
const OAUTH_STATE_TTL_SECONDS = 600;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

function redirect(location) {
  return new Response(null, { status: 302, headers: { location } });
}

function settingsRedirect(url, result, error = '', returnTo = '') {
  const destination = returnTo ? new URL(returnTo) : new URL('/settings/integrations', url.origin);
  destination.searchParams.set('connection', 'cloudflare');
  destination.searchParams.set('result', result);
  if (error) destination.searchParams.set('error', error);
  return redirect(destination.toString());
}

/** Build the immutable authorization facts stored with a one-time PKCE state. */
export function unionCloudflareScopes(previouslyGranted = [], newlyRequested = []) {
  return [...new Set([
    ...(Array.isArray(previouslyGranted) ? previouslyGranted : []),
    ...(Array.isArray(newlyRequested) ? newlyRequested : []),
  ].map(value => String(value || '').trim()).filter(Boolean))];
}

export function buildCloudflareOAuthStateMetadata({
  scopes = [], selection = {}, selectedAccountId = '', previouslyGrantedScopes = [],
} = {}) {
  return {
    requested_scopes: Array.isArray(scopes) ? [...new Set(scopes.filter(Boolean))] : [],
    previously_granted_scopes: Array.isArray(previouslyGrantedScopes)
      ? [...new Set(previouslyGrantedScopes.filter(Boolean))] : [],
    requested_capabilities: Array.isArray(selection.capabilities) ? selection.capabilities : [],
    requested_packs: Array.isArray(selection.packs) ? selection.packs : [],
    requested_plugin_keys: Array.isArray(selection.pluginKeys) ? selection.pluginKeys : [],
    selected_account_id: String(selectedAccountId || '').trim().toLowerCase() || null,
  };
}

/** Resolve callback account identity without allowing the selected account to drift. */
export function resolveCloudflareAccountSelection(requestedMeta = {}, tokens = {}) {
  const selectedAccountId = String(requestedMeta?.selected_account_id || '').trim().toLowerCase();
  const tokenAccountId = String(tokens?.account_id || '').trim().toLowerCase();
  if (selectedAccountId && !/^[a-f0-9]{32}$/.test(selectedAccountId)) {
    return { ok: false, error: 'cloudflare_invalid_account_id' };
  }
  if (tokenAccountId && !/^[a-f0-9]{32}$/.test(tokenAccountId)) {
    return { ok: false, error: 'cloudflare_invalid_account_id' };
  }
  if (selectedAccountId && tokenAccountId && selectedAccountId !== tokenAccountId) {
    return { ok: false, error: 'cloudflare_account_mismatch' };
  }
  return {
    ok: true,
    accountId: tokenAccountId || selectedAccountId || null,
    // A provider-returned account_id is authoritative. A state-selected ID
    // without one must be checked against the token's /accounts response.
    accountIdVerified: Boolean(tokenAccountId),
  };
}

function resolveReturnTo(url) {
  const raw = url.searchParams.get('return_to') || '';
  if (!raw) return '';
  try {
    const destination = new URL(raw, url.origin);
    if (destination.origin === url.origin) return destination.toString();
    if (
      destination.protocol === 'agentsamstudio:' &&
      destination.hostname === 'connection' &&
      destination.pathname === '/callback'
    ) {
      return destination.toString();
    }
    return '';
  } catch {
    return '';
  }
}

function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashOAuthState(state) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(String(state || '')));
  return bytesToHex(new Uint8Array(digest));
}

function oauthStateAad(ownerId) {
  return `oauth_state_nonces:${OAUTH_STATE_PROVIDER}:${ownerId}`;
}

async function deleteOAuthState(env, state) {
  if (env.DB) {
    const stateHash = await hashOAuthState(state);
    await env.DB.prepare(
      `DELETE FROM oauth_state_nonces WHERE state_hash = ? AND provider = ?`,
    ).bind(stateHash, OAUTH_STATE_PROVIDER).run();
  } else if (env.oauthState instanceof Map) {
    env.oauthState.delete(state);
  }
}

async function saveOAuthState(env, { state, ownerId, verifier, returnTo, metadata = null }) {
  const metadataJson = JSON.stringify(metadata && typeof metadata === 'object' ? metadata : {});
  // In-memory fixture path (tests / local without vault).
  if (env.oauthState instanceof Map && (!env.DB || !vaultConfigured(env))) {
    env.oauthState.set(state, {
      ownerId,
      verifier,
      returnTo,
      metadata: metadata && typeof metadata === 'object' ? metadata : {},
      createdAt: Math.floor(Date.now() / 1000),
    });
    return { ok: true };
  }
  if (!env.DB) return { ok: false, error: 'db_unavailable' };
  if (!vaultConfigured(env)) return { ok: false, error: 'vault_unavailable' };
  const stateHash = await hashOAuthState(state);
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = now + OAUTH_STATE_TTL_SECONDS;
  const encrypted = await sealToken(env, verifier, oauthStateAad(ownerId));
  const id = `osn_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  await env.DB.prepare(
    `DELETE FROM oauth_state_nonces
     WHERE provider = ? AND (expires_at < ? OR consumed_at IS NOT NULL)`,
  ).bind(OAUTH_STATE_PROVIDER, now).run();
  await env.DB.prepare(
    `INSERT INTO oauth_state_nonces (
       id, tenant_id, user_id, provider, state_hash, code_verifier_encrypted,
       redirect_after, metadata_json, expires_at, consumed_at, created_at
     ) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
  ).bind(id, ownerId, OAUTH_STATE_PROVIDER, stateHash, encrypted, returnTo || null, metadataJson, expiresAt, now).run();
  return { ok: true };
}

async function consumeOAuthState(env, state) {
  if (env.oauthState instanceof Map && (!env.DB || env.oauthState.has(state))) {
    const stored = env.oauthState.get(state);
    if (!stored) {
      // Fall through to D1 when Map miss and DB present.
    } else {
      env.oauthState.delete(state);
      return {
        owner_id: stored.ownerId,
        code_verifier: stored.verifier,
        return_to: stored.returnTo || '',
        created_at: stored.createdAt || 0,
        metadata: stored.metadata && typeof stored.metadata === 'object' ? stored.metadata : {},
      };
    }
  }
  if (!env.DB) return null;
  const stateHash = await hashOAuthState(state);
  const row = await env.DB.prepare(
    `SELECT id, user_id, code_verifier_encrypted, redirect_after, metadata_json, expires_at, created_at, consumed_at
     FROM oauth_state_nonces
     WHERE state_hash = ? AND provider = ?
     LIMIT 1`,
  ).bind(stateHash, OAUTH_STATE_PROVIDER).first();
  if (!row || row.consumed_at) return null;
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `UPDATE oauth_state_nonces SET consumed_at = ? WHERE id = ?`,
  ).bind(now, row.id).run();
  if (Number(row.expires_at) <= now) return null;
  if (!vaultConfigured(env) || !row.code_verifier_encrypted) return null;
  const verifier = await decryptSecret(env, row.code_verifier_encrypted, oauthStateAad(row.user_id));
  let metadata = {};
  try {
    metadata = row.metadata_json ? JSON.parse(row.metadata_json) : {};
  } catch {
    metadata = {};
  }
  return {
    owner_id: row.user_id,
    code_verifier: verifier,
    return_to: row.redirect_after || '',
    created_at: row.created_at,
    metadata: metadata && typeof metadata === 'object' ? metadata : {},
  };
}

export function isCloudflareConnectionPath(pathname) {
  return pathname === '/api/connections/cloudflare'
    || pathname === '/api/connections/cloudflare/start'
    || pathname === CLOUDFLARE_CALLBACK_PATH
    || pathname === '/api/connections/cloudflare/disconnect'
    || pathname === '/api/connections/cloudflare/select'
    || pathname === '/api/connections/cloudflare/accounts'
    || pathname === '/api/connections/cloudflare/resources'
    || pathname === '/api/connections/cloudflare/permissions'
    || /^\/api\/connections\/cloudflare\/r2\/buckets\/[^/]+\/objects$/.test(pathname);
}

async function ensureTables(env) {
  if (!env?.DB?.prepare) return;
  // Legacy standalone-host PKCE state + resource inventory. AgentSam uses plugin OAuth state.
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS oauth_state_nonces (
    id TEXT PRIMARY KEY,
    tenant_id TEXT,
    user_id TEXT,
    provider TEXT NOT NULL,
    state_hash TEXT NOT NULL,
    code_verifier_encrypted TEXT,
    redirect_after TEXT,
    metadata_json TEXT DEFAULT '{}',
    expires_at INTEGER NOT NULL,
    consumed_at INTEGER,
    created_at INTEGER DEFAULT (unixepoch())
  )`).run();
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS integration_resources (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL,
    connection_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    provider_resource_id TEXT,
    name TEXT,
    url TEXT,
    metadata_json TEXT DEFAULT '{}',
    synced_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`).run();
  // Legacy standalone-host compatibility only. AgentSam injects the plugin OAuth store.
  await migrateLegacyCloudflareConnections(env);
}

let legacyMigrateAttempted = false;

/**
 * One-shot migrate of connected legacy rows into user_oauth_tokens, then supersede legacy.
 * Safe no-op when the legacy table is absent or vault cannot decrypt.
 */
async function migrateLegacyCloudflareConnections(env) {
  if (legacyMigrateAttempted || !env?.DB?.prepare) return;
  legacyMigrateAttempted = true;
  if (!vaultConfigured(env)) return;
  let results = [];
  try {
    const out = await env.DB.prepare(`
      SELECT connection_id, owner_id, cloudflare_account_id, scopes,
             access_token_encrypted, refresh_token_encrypted, expires_at
      FROM agentsam_cloudflare_connections
      WHERE status = 'connected' AND access_token_encrypted IS NOT NULL
    `).all();
    results = out?.results || [];
  } catch {
    return;
  }
  for (const row of results) {
    const ownerId = String(row.owner_id || '').trim();
    if (!ownerId) continue;
    try {
      const existing = await loadCloudflareConnectionRecord(env, ownerId);
      if (existing) {
        await env.DB.prepare(`
          UPDATE agentsam_cloudflare_connections
          SET status = 'superseded', access_token_encrypted = NULL,
              refresh_token_encrypted = NULL, updated_at = unixepoch()
          WHERE connection_id = ?
        `).bind(row.connection_id).run();
        continue;
      }
      const aad = `cloudflare-connection:${ownerId}`;
      const accessToken = await decryptSecret(env, row.access_token_encrypted, aad);
      const refreshToken = row.refresh_token_encrypted
        ? await decryptSecret(env, row.refresh_token_encrypted, aad)
        : null;
      const spine = await upsertCloudflareUserOauthToken(env, {
        userId: ownerId,
        accessToken,
        refreshToken,
        scopes: row.scopes || '',
        accountId: row.cloudflare_account_id || null,
        expiresAt: row.expires_at ? Number(row.expires_at) : null,
      });
      if (spine?.ok) {
        await env.DB.prepare(`
          UPDATE agentsam_cloudflare_connections
          SET status = 'superseded', access_token_encrypted = NULL,
              refresh_token_encrypted = NULL, updated_at = unixepoch()
          WHERE connection_id = ?
        `).bind(row.connection_id).run();
      }
    } catch (err) {
      console.error('cloudflare_legacy_migrate_failed', String(err?.message || err));
    }
  }
}

/**
 * Optional host-declared resources only — never bake product account IDs here.
 * Shape: env.AGENTSAM_RESOURCE_SCOPE_JSON = { "resources": [ { key, type, id, name, metadata? } ] }
 */
async function seedKnownCloudflareResources(env, ownerId, connectionId, cloudflareAccountId) {
  if (!env?.DB?.prepare || !cloudflareAccountId) return;
  let configured = {};
  try { configured = JSON.parse(env.AGENTSAM_RESOURCE_SCOPE_JSON || '{}'); } catch { configured = {}; }
  const resources = Array.isArray(configured.resources) ? configured.resources : [];
  if (!resources.length) return;
  const statements = resources.map((resource) => env.DB.prepare(`
    INSERT OR REPLACE INTO integration_resources (
      id, tenant_id, connection_id, provider, resource_type, provider_resource_id,
      name, metadata_json, synced_at, updated_at
    ) VALUES (?, ?, ?, 'cloudflare', ?, ?, ?, ?, datetime('now'), datetime('now'))
  `).bind(
    `ires_cf_${cloudflareAccountId}_${resource.key}`,
    ownerId,
    connectionId,
    resource.type || 'worker',
    resource.id || resource.key,
    resource.name || resource.key,
    JSON.stringify({ cloudflare_account_id: cloudflareAccountId, ...(resource.metadata || {}) }),
  ));
  if (typeof env.DB.batch === 'function') await env.DB.batch(statements);
  else for (const statement of statements) await statement.run();
}

/**
 * @param {Request} request
 * @param {object} env
 * @param {{
 *   permissionRegistry?: {
 *     getOAuthPermissionCatalog(providerKey: string): Promise<object|null>,
 *     getActiveGrantedScopes(input: { ownerId: string, providerKey: string, accountIdentifier: string }): Promise<string[]|null>,
 *   },
 *   app?: { id: string },
 *   routeRegistry?: object,
 *   resolveAccountIdForUser?: (db: object, userId: string, selectedAccountId: string) => Promise<string|null>,
 *   loginPath?: string,
 * }} [options]
 *   The host injects its provider permission catalog and active-grant reader.
 *   The connector package never reads the host plugin table or provider-scope table.
 *   Host MUST supply app + routeRegistry for session owner resolution.
 */
export async function handleCloudflareConnectionRequest(request, env, options = {}) {
  const url = new URL(request.url);
  const pluginOAuthStore = options.pluginOAuthStore || env.pluginOAuthStore || null;
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }

  let body = {};
  if (request.method === 'POST') {
    body = await request.json().catch(() => ({}));
  }

  const isCallback = url.pathname === CLOUDFLARE_CALLBACK_PATH && request.method === 'GET';
  const isStart = url.pathname === '/api/connections/cloudflare/start' && request.method === 'GET';
  // Older reconnect links used account_id for the Cloudflare resource account.
  // Keep it out of the principal resolver, which only accepts authenticated owners.
  const legacyAccount = isStart ? url.searchParams.get('account_id') || '' : '';
  const ownerUrl = new URL(url);
  if (/^[a-f0-9]{32}$/i.test(legacyAccount)) ownerUrl.searchParams.delete('account_id');

  let ownerId = '';
  try {
    ownerId = await resolveAuthenticatedOwner(request, env, ownerUrl, body, {
      app: options.app,
      routeRegistry: options.routeRegistry,
      resolveAccountIdForUser: options.resolveAccountIdForUser,
    });
  } catch (err) {
    if (!isCallback || err.code === 'untrusted_owner_hint') {
      const code = err.code || 'unauthenticated';
      // Browser GET /start without a session → Local Studio login, then return here.
      if (isStart && (code === 'unauthenticated' || code === 'AUTH_APP_UNRESOLVED')) {
        if (code === 'AUTH_APP_UNRESOLVED' && (!options.app?.id || !options.routeRegistry)) {
          return json({
            ok: false,
            error: 'AUTH_APP_UNRESOLVED',
            message: 'Host must pass app + routeRegistry into Cloudflare connection handler',
          }, 500);
        }
        const loginPath = String(options.loginPath || '/auth/login').startsWith('/')
          ? String(options.loginPath || '/auth/login')
          : `/${options.loginPath}`;
        const next = `${url.pathname}${url.search}`;
        const login = new URL(loginPath, url.origin);
        login.searchParams.set('next', next);
        return redirect(login.toString());
      }
      return json({ ok: false, error: code }, code === 'untrusted_owner_hint' ? 400 : 401);
    }
  }

  // A hosted connector supplies its existing DB registration. Standalone
  // hosts without that adapter retain the explicit environment compatibility path.
  let registration;
  try { registration = pluginOAuthStore?.resolveOAuthClient ? await pluginOAuthStore.resolveOAuthClient() : null; }
  catch { return json({ ok: false, error: 'cloudflare_oauth_registration_unavailable', retryable: true }, 503); }
  const clientId = pluginOAuthStore?.resolveOAuthClient ? registration?.clientId || '' : String(env.CLOUDFLARE_OAUTH_CLIENT_ID || '');
  const client = resolveCloudflareOAuthClient(env, { clientId });
  if (!client.productionReady) {
    if (url.pathname === '/api/connections/cloudflare' && request.method === 'GET') {
      return json({
        ok: true,
        ...cloudflareConnectionSafeStatus(env, null, ownerId, { clientId }),
      });
    }
    if (url.pathname === '/api/connections/cloudflare/start') {
      return json({
        ok: false,
        error: 'not_configured',
        message: 'real Cloudflare OAuth client still required',
        fixture: client.fixture,
      }, 503);
    }
    if (pluginOAuthStore?.resolveOAuthClient) return json({ ok:false, error:'cloudflare_oauth_client_missing' },503);
  }

  if (!pluginOAuthStore) await ensureTables(env);

  if (url.pathname === '/api/connections/cloudflare/permissions' && request.method === 'GET') {
    const [catalog, preferred] = await Promise.all([
      loadProviderPermissionCatalog(options.permissionRegistry, 'cloudflare'),
      loadCloudflareConnectionRecord(env, ownerId).catch(() => null),
    ]);
    if (!catalog) {
      return json({ ok: false, error: 'cloudflare_permission_registry_unavailable' }, 503);
    }
    const granted = Array.isArray(preferred?.scopes) ? preferred.scopes : [];
    const available = listProviderScopeOptions(catalog) || [];
    return json({
      ok: true,
      provider: 'cloudflare',
      total: available.length,
      // Offerable catalog scopes are never presented as granted permissions.
      available_permissions: available,
      registered_packs: catalog.packs.map((pack) => ({
        // Each permission pack is owned by one independently installable AgentSam plugin.
        plugin_id: pack.pluginId || pack.plugin_id || null,
        plugin_key: pack.pluginKey || pack.plugin_key || null,
        pack_id: pack.id,
        label: pack.label,
        description: pack.description,
        requested_scopes: pack.scopes,
        capabilities: pack.capabilities,
      })),
      baseline_scopes: catalog.baselineScopes,
      default_packs: catalog.defaultPacks,
      default_capabilities: catalog.defaultCapabilities,
      full_catalog_opt_in: catalog.allowFullCatalogOptIn,
      aliases: catalog.aliases,
      available_capabilities: catalog.capabilities,
      connection_id: preferred?.connectionId || null,
      granted_scopes: granted,
      account_selection_required: !preferred,
    });
  }

  if (url.pathname === '/api/connections/cloudflare' && request.method === 'GET') {
    const connection = env.DB
      ? await loadCloudflareConnectionRecord(env, ownerId)
      : null;
    return json({ ok: true, ...cloudflareConnectionSafeStatus(env, connection, ownerId, { clientId }) });
  }

  if (url.pathname === '/api/connections/cloudflare/start' && request.method === 'GET') {
    const returnTo = resolveReturnTo(url);
    const redirectUri = registration?.redirectUri || `${url.origin}${CLOUDFLARE_CALLBACK_PATH}`;
    const capabilityParam = url.searchParams.get('capabilities') || url.searchParams.get('capability') || '';
    const packsParam = url.searchParams.get('packs') || url.searchParams.get('pack') || '';
    const requestedCapabilities = capabilityParam.split(',').map((value) => value.trim()).filter(Boolean);
    const requestedPacks = packsParam.split(',').map((value) => value.trim().toLowerCase()).filter(Boolean);
    const catalog = await loadProviderPermissionCatalog(options.permissionRegistry, 'cloudflare');
    if (!catalog) {
      return json({ ok: false, error: 'cloudflare_permission_registry_unavailable' }, 503);
    }
    const selection = resolvePermissionScopes(catalog, {
      packs: requestedPacks,
      capabilities: requestedCapabilities,
    });
    if (!selection.ok) {
      const status = selection.error === 'cloudflare_permission_registry_unavailable' ? 503 : 400;
      return json(selection, status);
    }
    // Only carry forward grants from the explicitly selected/preferred account.
    // Existing grants are preserved; new scopes can only come from the injected catalog.
    const selectedAccountId = String(url.searchParams.get('connection_id') || legacyAccount).trim();
    if (selectedAccountId && !/^[a-f0-9]{32}$/i.test(selectedAccountId)) {
      return json({ ok: false, error: 'cloudflare_invalid_account_id' }, 400);
    }
    let existingConnection;
    try {
      existingConnection = await loadCloudflareConnectionRecord(
        env, ownerId, selectedAccountId ? { connectionId: selectedAccountId } : {},
      );
    } catch {
      return json({ ok: false, error: 'cloudflare_grant_reuse_unavailable', retryable: true }, 503);
    }
    const alreadyGranted = existingConnection && !existingConnection.account_selection_required
      ? await activeGrantedScopes(options.permissionRegistry, {
        ownerId,
        providerKey: 'cloudflare',
        accountIdentifier: existingConnection.connectionId,
        oauthClientId: clientId,
      })
      : [];
    if (alreadyGranted === null) {
      return json({ ok: false, error: 'cloudflare_granted_scope_registry_unavailable' }, 503);
    }
    const accept = String(request.headers.get('accept') || '');
    const mode = String(request.headers.get('sec-fetch-mode') || '');
    const wantsJson = accept.includes('application/json')
      || mode === 'cors'
      || request.headers.get('x-agentsam-oauth') === 'json'
      || url.searchParams.get('format') === 'json';
    // Consent is for a new or expanded grant, not every request to use it.
    // Bind reuse to the same explicitly selected/preferred provider account.
    const grantedSet = new Set(alreadyGranted);
    const forceReauth = url.searchParams.get('force_reauth') === '1';
    if (!forceReauth && !selectedAccountId && existingConnection?.account_selection_required) {
      // Multiple existing grants require selection, not another provider login.
      if (!wantsJson) return settingsRedirect(url, 'account_selection_required', '', returnTo);
      return json({ ok: false, error: 'cloudflare_account_selection_required' }, 409);
    }
    if (!forceReauth && existingConnection?.status === 'connected'
        && !existingConnection.account_selection_required
        && existingConnection.connectionId
        && selection.scopes.every(scope => grantedSet.has(scope))) {
      let credential;
      let reconnectRequired = false;
      try {
        const resolve = pluginOAuthStore?.resolveAccessToken
          ? (opts => pluginOAuthStore.resolveAccessToken(ownerId, opts))
          : (opts => loadCloudflareFromUserOauthTokens(env, ownerId, opts));
        credential = await resolve({ connectionId: existingConnection.connectionId });
      } catch (error) {
        // Transient outages should not manufacture an OAuth consent flow.
        // A revoked/expired grant that cannot refresh needs a real reconnect.
        const code = String(error?.code || error?.message || '');
        reconnectRequired = ['invalid_grant','cloudflare_reconnect_required','cloudflare_refresh_token_missing','cloudflare_connection_disabled'].includes(code);
        if (!reconnectRequired)
          return json({ ok: false, error: 'cloudflare_grant_reuse_unavailable', retryable: true }, 503);
      }
      // A connected record with unreadable credentials is a custody failure,
      // not implicit permission to start a fresh OAuth state.
      if (!reconnectRequired && (!credential?.bearerToken || credential.accountId !== existingConnection.connectionId))
        return json({ ok: false, error: 'cloudflare_credential_unavailable', retryable: true }, 503);
      if (credential?.bearerToken && credential.accountId === existingConnection.connectionId) {
        const effectiveScopes = Array.isArray(credential.grantedScopes) ? credential.grantedScopes : alreadyGranted;
        if (!selection.scopes.every(scope => effectiveScopes.includes(scope))) {
          return json({ ok: false, error: 'cloudflare_grant_scope_changed', missing_scopes: selection.scopes.filter(scope => !effectiveScopes.includes(scope)) }, 409);
        }
        // The host may reconcile stale materialized install rows without
        // writing a new OAuth grant or re-enabling user-disabled plugins.
        try { await pluginOAuthStore?.reconcileExistingGrant?.(ownerId); }
        catch { return json({ ok: false, error: 'cloudflare_installation_sync_failed', retryable: true }, 503); }
        const destination = settingsRedirect(url, 'connected', '', returnTo);
        if (!wantsJson) return destination;
        const returnUrl = destination.headers.get('location');
        const browserHop = new URL(url);
        browserHop.searchParams.delete('format');
        // Legacy JSON clients expect an authorize_url. For a desktop deep
        // link, use this same-origin start page as the compatibility hop.
        return json({ ok: true, status: 'already_authorized', already_authorized: true,
          connection_id: existingConnection.connectionId,
          capabilities: selection.capabilities, packs: selection.packs,
          plugin_keys: selection.pluginKeys || [], scopes: effectiveScopes,
          return_url: returnUrl,
          authorize_url: /^https?:\/\//i.test(returnUrl || '') ? returnUrl : browserHop.toString(),
        });
      }
    }
    const state = crypto.randomUUID().replace(/-/g, '');
    const verifierBytes = crypto.getRandomValues(new Uint8Array(32));
    const verifier = btoa(String.fromCharCode(...verifierBytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const scopes = unionCloudflareScopes(alreadyGranted, selection.scopes);
    const stateMetadata = buildCloudflareOAuthStateMetadata({
      scopes, selection,
      selectedAccountId: selectedAccountId
        || (existingConnection && !existingConnection.account_selection_required ? existingConnection.connectionId : ''),
      previouslyGrantedScopes: alreadyGranted,
    });
    const saved = pluginOAuthStore
      ? await pluginOAuthStore.saveState({
          state,ownerId,verifier,returnTo,metadata:stateMetadata,
          redirectUri,clientId,
        }).then(()=>({ok:true}),error=>({ok:false,error:error?.message||"oauth_state_unavailable"}))
      : await saveOAuthState(env, { state,ownerId,verifier,returnTo,metadata:stateMetadata });
    if (!saved.ok) {
      return json({
        ok: false,
        error: saved.error || 'oauth_state_unavailable',
        message: saved.error === 'vault_unavailable'
          ? 'VAULT_MASTER_KEY required to encrypt OAuth PKCE verifier'
          : 'oauth state store unavailable',
      }, 503);
    }
    const authorize = buildAuthorizeUrl({
      clientId: clientId,
      redirectUri,
      state,
      codeChallenge: challenge,
      scopes,
    });
    // Browser navigation → 302 to Cloudflare. XHR/fetch (Integrations UI) → JSON.
    if (!wantsJson) {
      return Response.redirect(authorize, 302);
    }
    return json({
      ok: true,
      authorize_url: authorize,
      callback: CLOUDFLARE_CALLBACK_PATH,
      capabilities: selection.capabilities,
      packs: selection.packs,
      plugin_keys: selection.pluginKeys || [],
      scopes,
    });
  }

  if (url.pathname === CLOUDFLARE_CALLBACK_PATH && request.method === 'GET') {
    const code = url.searchParams.get('code') || '';
    const state = url.searchParams.get('state') || '';
    const providerError = url.searchParams.get('error') || '';
    let stored = null;
    try {
      stored = pluginOAuthStore
        ? await pluginOAuthStore.consumeState(state)
        : await consumeOAuthState(env, state);
    } catch (err) {
      console.error('cloudflare_oauth_state_consume_failed', String(err?.message || err));
      return settingsRedirect(url, 'error', 'oauth_state_unavailable', '');
    }
    if (!stored) {
      // A callback without a one-time PKCE state is forged or expired. Keep
      // this as an explicit 403 instead of redirecting into a misleading UI.
      return json({ ok: false, error: 'cloudflare_connection_forbidden' }, 403);
    }
    if (registration && (stored.client_id !== clientId || stored.redirect_uri !== registration.redirectUri || `${url.origin}${url.pathname}` !== registration.redirectUri)) {
      return settingsRedirect(url, 'error', 'cloudflare_oauth_registration_mismatch', stored.return_to || '');
    }
    if (!ownerId) ownerId = stored.owner_id;
    if (stored.owner_id !== ownerId) {
      return settingsRedirect(url, 'error', 'cloudflare_connection_forbidden', stored.return_to || '');
    }
    const createdAt = Number(stored.created_at || 0);
    const now = Math.floor(Date.now() / 1000);
    if (createdAt && now - createdAt > OAUTH_STATE_TTL_SECONDS) {
      return settingsRedirect(url, 'error', 'oauth_state_expired', stored.return_to || '');
    }
    if (providerError) {
      return settingsRedirect(url, 'error', providerError, stored.return_to || '');
    }
    if (!code) {
      return settingsRedirect(url, 'error', 'authorization_code_missing', stored.return_to || '');
    }
    // This is Cloudflare's public PKCE client (Token Authentication Method:
    // None). Do not add client_secret, even if an obsolete Worker binding is
    // present; a mixed-auth exchange is rejected by Cloudflare.
    const tokenParams = {
      grant_type: 'authorization_code',
      code,
      redirect_uri: registration?.redirectUri || `${url.origin}${CLOUDFLARE_CALLBACK_PATH}`,
      client_id: clientId,
      code_verifier: stored.code_verifier,
    };
    const tokenRes = await fetch(CLOUDFLARE_OAUTH_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(tokenParams),
    });
    if (!tokenRes.ok) {
      console.error('cloudflare_token_exchange_failed', tokenRes.status);
      return settingsRedirect(url, 'error', 'token_exchange_failed', stored.return_to || '');
    }
    const tokens = await tokenRes.json();
    const requestedMeta = stored.metadata && typeof stored.metadata === 'object' ? stored.metadata : {};
    const requestedScopes = Array.isArray(requestedMeta.requested_scopes)
      ? requestedMeta.requested_scopes.filter(Boolean)
      : [];
    const requestedCapabilities = Array.isArray(requestedMeta.requested_capabilities)
      ? requestedMeta.requested_capabilities.filter(Boolean)
      : [];
    const requestedPacks = Array.isArray(requestedMeta.requested_packs)
      ? requestedMeta.requested_packs.filter(Boolean)
      : [];
    const requestedPluginKeys = Array.isArray(requestedMeta.requested_plugin_keys)
      ? requestedMeta.requested_plugin_keys.filter(Boolean)
      : [];
    const accountSelection = resolveCloudflareAccountSelection(requestedMeta, tokens);
    if (!accountSelection.ok) {
      return settingsRedirect(url, 'error', accountSelection.error, stored.return_to || '');
    }
    let previouslyGrantedScopes;
    if (Array.isArray(requestedMeta.previously_granted_scopes)) {
      previouslyGrantedScopes = [...new Set(requestedMeta.previously_granted_scopes.filter(Boolean))];
    } else if (accountSelection.accountId) {
      // A callback created before the additive-scope metadata change may still
      // be in flight during deployment. Re-read the selected account's grant
      // rather than letting that older state replace a wider token.
      previouslyGrantedScopes = await activeGrantedScopes(options.permissionRegistry, {
        ownerId,
        providerKey: 'cloudflare',
        accountIdentifier: accountSelection.accountId,
        oauthClientId: clientId,
      });
      if (previouslyGrantedScopes === null) {
        return settingsRedirect(url, 'error', 'cloudflare_granted_scope_registry_unavailable', stored.return_to || '');
      }
    } else {
      previouslyGrantedScopes = [];
    }
    // OAuth may omit 'scope' when the issued grant is identical to the
    // request. The only valid fallback is THIS saved PKCE state's scope set,
    // never current host defaults or a previous token's permissions.
    const providerReportedScope = Object.hasOwn(tokens, 'scope');
    if (providerReportedScope && (typeof tokens.scope !== 'string' || !tokens.scope.trim())) {
      return settingsRedirect(url, 'error', 'cloudflare_token_scope_invalid', stored.return_to || '');
    }
    const providerScopeStr = providerReportedScope ? tokens.scope.trim() : '';
    if (!providerReportedScope && requestedScopes.length === 0) {
      return settingsRedirect(url, 'error', 'oauth_requested_scopes_missing', stored.return_to || '');
    }
    const grantedScopeStr = providerScopeStr || requestedScopes.join(' ');
    const grantedScopes = [...new Set(grantedScopeStr.split(/\s+/).filter(Boolean))];
    // A reauthorization for one plugin pack must not replace the shared provider
    // token with a narrower grant that silently disconnects another installed pack.
    const grantedSet = new Set(grantedScopes);
    const droppedExistingScopes = previouslyGrantedScopes.filter(scope =>
      scope !== 'offline_access' && !grantedSet.has(scope)
    );
    if (droppedExistingScopes.length) {
      console.warn('cloudflare_reauthorization_would_drop_existing_scopes', {
        count: droppedExistingScopes.length,
      });
      return settingsRedirect(url, 'error', 'cloudflare_existing_permissions_not_preserved', stored.return_to || '');
    }
    const scopeSource = providerScopeStr ? 'token_response' : 'request_equivalence';
    const capabilitySet = requestedCapabilities.slice();

    // Provider authorization is persisted by the owning AgentSam Cloudflare
    // plugin. The legacy writer remains only for standalone connector hosts.
    const grantInput = {
      userId: ownerId,
      ownerId,
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token || null,
      scopes: grantedScopeStr,
      scopeSource,
      accountId: accountSelection.accountId,
      accountIdVerified: accountSelection.accountIdVerified,
      expiresAt: tokens.expires_in
        ? Math.floor(Date.now() / 1000) + Number(tokens.expires_in)
        : null,
      clientId,
      capabilitySet,
      requestedPacks,
      requestedPluginKeys,
      metadata:{
        display:tokens.account_name || null,
        selected_account_id:accountSelection.accountId || null,
      },
      fetchImpl:fetch,
    };
    const recordOutcome = async (status,stage,error=null) => {
      try { await pluginOAuthStore?.recordCallbackOutcome?.(state,ownerId,status,stage,error); }
      catch { /* A telemetry write cannot affect the authorization result. */ }
    };
    let spine = null;
    try {
      if (pluginOAuthStore) {
        spine = await pluginOAuthStore.saveGrant(grantInput);
      } else {
        spine = await upsertCloudflareUserOauthToken(env,grantInput);
        if (!spine?.ok && spine?.error === 'cloudflare_account_selection_required') {
          const multi = await upsertCloudflareOauthForDiscoveredAccounts(env,{...grantInput,accountId:undefined},spine.accounts||[]);
          if (!multi?.ok) return settingsRedirect(url,'error',multi?.error||'connection_persist_failed',stored.return_to||'');
          return settingsRedirect(url,'account_selection_required','',stored.return_to||'');
        }
        if (spine?.ok) await setPreferredCloudflareAccount(env,ownerId,spine.accountId);
      }
      if (spine?.account_selection_required) {
        await recordOutcome('account_selection_required','installation');
        return settingsRedirect(url,'account_selection_required','',stored.return_to||'');
      }
      if (!spine?.ok) {
        const error = spine?.error || 'connection_persist_failed';
        const stage = error === 'cloudflare_installation_sync_failed' ? 'installation' : 'grant';
        await recordOutcome('error',stage,error);
        console.error('cloudflare_plugin_oauth_callback_failed',stage,error);
        return settingsRedirect(url,'error',error,stored.return_to||'');
      }
    } catch (err) {
      const errors = {
        cloudflare_oauth_client_changed: 'oauth_client_changed',
        cloudflare_existing_permissions_not_preserved: 'cloudflare_existing_permissions_not_preserved',
        cloudflare_refresh_token_missing: 'cloudflare_refresh_token_missing',
        plugin_oauth_grant_changed: 'cloudflare_grant_changed_retry',
      };
      const code = Object.hasOwn(errors,err?.message) ? errors[err.message] : 'connection_persist_failed';
      await recordOutcome('error','grant',code);
      console.error('cloudflare_plugin_oauth_grant_write_failed',String(err?.message||err));
      return settingsRedirect(url,'error',code,stored.return_to||'');
    }

    const connectionId = spine.connectionId || spine.accountId || `uot_${ownerId}`;
    try {
      await seedKnownCloudflareResources(
        env,
        ownerId,
        connectionId,
        spine.accountId || tokens.account_id || null,
      );
    } catch (err) {
      console.error('cloudflare_resource_seed_failed', String(err?.message || err));
    }
    if (requestedScopes.some(scope=>scope!=='offline_access'&&!grantedSet.has(scope))) {
      const error = 'cloudflare_requested_permissions_not_granted';
      await recordOutcome('error','installation',error);
      return settingsRedirect(url, 'error', error, stored.return_to || '');
    }
    await recordOutcome('connected','installation');
    return settingsRedirect(url, 'connected', '', stored.return_to || '');
  }

  if (url.pathname === '/api/connections/cloudflare/accounts' && request.method === 'GET') {
    const accounts = await listCloudflareConnectionRecords(env, ownerId);
    const preferred = accounts.find((account) => account.preferred === true) || null;
    return json({
      ok: true,
      provider: 'cloudflare',
      account_selection_required: !preferred && accounts.length > 1,
      preferred_connection_id: preferred?.connectionId || null,
      accounts: accounts.map((account) => ({
        connection_id: account.connectionId,
        cloudflare_account_id: account.cloudflareAccountId,
        account_label: account.accountLabel,
        preferred: account.preferred === true,
        scopes: account.scopes || [],
        status: account.status,
      })),
    });
  }

  if (url.pathname === '/api/connections/cloudflare/select' && request.method === 'POST') {
    const body = await request.json().catch(() => ({}));
    const accountId = String(
      body.account_id || body.accountId || body.connection_id || body.connectionId || '',
    ).trim();
    const selected = pluginOAuthStore
      ? await pluginOAuthStore.setPreferred(ownerId,accountId)
      : await setPreferredCloudflareAccount(env,ownerId,accountId);
    if (!selected?.ok) {
      return json({
        ok: false,
        error: selected?.error || 'cloudflare_account_selection_failed',
        accounts: (await listCloudflareConnectionRecords(env, ownerId)).map((account) => ({
          connection_id: account.connectionId,
          cloudflare_account_id: account.cloudflareAccountId,
          account_label: account.accountLabel,
          preferred: account.preferred === true,
        })),
      }, selected?.error === 'cloudflare_account_not_found' ? 404 : 400);
    }
    const record = await loadCloudflareConnectionRecord(env, ownerId, { connectionId: accountId });
    return json({
      ok: true,
      provider: 'cloudflare',
      preferred_connection_id: selected.connectionId,
      connection: record
        ? {
            connection_id: record.connectionId,
            cloudflare_account_id: record.cloudflareAccountId,
            account_label: record.accountLabel,
            preferred: true,
            scopes: record.scopes || [],
            status: record.status,
          }
        : null,
      accounts: Array.isArray(record?.accounts) ? record.accounts : undefined,
    });
  }

  if (url.pathname === '/api/connections/cloudflare/disconnect' && request.method === 'POST') {
    let providerRevoked = false;
    const body = await request.json().catch(() => ({}));
    const accountId = String(
      body.account_id || body.accountId || body.connection_id || body.connectionId || '',
    ).trim() || undefined;
    if (env.DB) {
      let cred = null;
      try {
        cred = await loadCloudflareFromUserOauthTokens(env, ownerId, {
          connectionId: accountId,
          accountId,
          allowLatestFallback: !accountId,
        });
      } catch (error) {
        if (error?.code === 'cloudflare_account_selection_required' && !accountId) {
          return json({
            ok: false,
            error: 'cloudflare_account_selection_required',
            message: 'Select which Cloudflare account to disconnect, or omit account_id only after choosing a preferred account.',
            accounts: error.accounts || [],
          }, 409);
        }
        throw error;
      }
      if (cred?.bearerToken) {
        assertConnectionOwner({ ownerId, connectionId: cred.connectionId }, ownerId);
        try {
          const revokeParams = new URLSearchParams({
            token: cred.bearerToken,
            client_id: clientId,
          });
          const revokeResponse = await fetch(CLOUDFLARE_OAUTH_REVOKE_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: revokeParams,
          });
          providerRevoked = revokeResponse.ok;
        } catch (error) {
          console.error('cloudflare_token_revoke_failed', String(error?.message || error));
        }
      }
      if (pluginOAuthStore) {
        const revoked = await pluginOAuthStore.revoke(ownerId,accountId);
        if (!revoked?.ok) return json({ok:false,error:revoked?.error||"cloudflare_disconnect_failed"},409);
      } else {
        await revokeCloudflareUserOauthTokens(env,ownerId,{accountId});
      }
    }
    const remaining = env.DB ? await listCloudflareConnectionRecords(env, ownerId) : [];
    return json({
      ok: true,
      status: remaining.length ? 'connected' : 'not_configured',
      provider_revoked: providerRevoked,
      accounts_remaining: remaining.length,
    });
  }

  if (url.pathname === '/api/connections/cloudflare/resources' && request.method === 'GET') {
    const returnTo = resolveReturnTo(url) || '/settings/integrations';
    const connectUrl = cloudflareMediaConnectUrl({ capabilities: ['cloudflare.images', 'cloudflare.stream', 'cloudflare.r2', 'cloudflare.d1'], returnTo });
    const connectionId = String(
      url.searchParams.get('connection_id') || url.searchParams.get('account_id') || '',
    ).trim() || undefined;
    try {
      const api = await createCloudflareApiClient({
        env,
        ownerId,
        authMode: 'oauth',
        capabilityId: 'cloudflare.r2',
        connectionId,
        cloudflareAccountId: connectionId,
      });
      const discovery = await discoverCloudflareMedia(api, {
        cursor: url.searchParams.get('cursor') || undefined,
        perPage: Number(url.searchParams.get('per_page') || 50) || 50,
        nameContains: url.searchParams.get('name_contains') || undefined,
        returnTo,
      });
      return json({ ok: true, ...discovery });
    } catch (error) {
      const code = error?.code || 'cloudflare_resources_unavailable';
      if (code === 'cloudflare_authorization_required' || code === 'cloudflare_credential_required' || code === 'cloudflare_token_required') {
        return json({
          ok: true,
          status: 'not_connected',
          account: null,
          r2: { status: 'not_connected', available: false, buckets: [], count: 0 },
          images: { status: 'not_connected', available: false, count: 0 },
          stream: { status: 'not_connected', available: false, count: 0 },
          missing_scopes: [],
          connect_url: connectUrl,
          error: code,
          checked_at: new Date().toISOString(),
        });
      }
      return json({
        ok: false,
        status: 'error',
        error: code,
        message: String(error?.message || error).slice(0, 240),
        reconnect_url: connectUrl,
      }, 502);
    }
  }

  const r2ObjectsMatch = /^\/api\/connections\/cloudflare\/r2\/buckets\/([^/]+)\/objects$/.exec(url.pathname);
  if (r2ObjectsMatch && request.method === 'GET') {
    const bucketName = decodeURIComponent(r2ObjectsMatch[1] || '');
    const connectionId = String(
      url.searchParams.get('connection_id') || url.searchParams.get('account_id') || '',
    ).trim() || undefined;
    try {
      const api = await createCloudflareApiClient({
        env,
        ownerId,
        authMode: 'oauth',
        capabilityId: 'cloudflare.r2',
        connectionId,
        cloudflareAccountId: connectionId,
      });
      const page = await listCloudflareR2Objects(api, bucketName, {
        cursor: url.searchParams.get('cursor') || undefined,
        perPage: Number(url.searchParams.get('per_page') || 100) || 100,
        prefix: url.searchParams.get('prefix') || undefined,
        delimiter: url.searchParams.has('delimiter') ? url.searchParams.get('delimiter') : '/',
      });
      return json({ ok: true, ...page });
    } catch (error) {
      const code = error?.code || 'r2_objects_unavailable';
      const status = code === 'r2_bucket_required' ? 400
        : (code === 'cloudflare_permission_denied' ? 403
          : (code === 'cloudflare_authorization_required' || code === 'cloudflare_credential_required' ? 401 : 502));
      return json({
        ok: false,
        error: code,
        message: String(error?.message || error).slice(0, 240),
        bucket: bucketName,
        reconnect_url: cloudflareMediaConnectUrl({
          capabilities: ['cloudflare.r2'],
          returnTo: resolveReturnTo(url) || '/settings/integrations',
        }),
      }, status);
    }
  }

  return json({ ok: false, error: 'not_found' }, 404);
}
