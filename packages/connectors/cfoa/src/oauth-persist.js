/**
 * Standalone-host compatibility writer for Cloudflare OAuth connections.
 *
 * AgentSam Local Studio injects env.pluginOAuthStore.saveGrant and therefore
 * persists provider credentials through account-owned plugin installations
 * and agentsam_plugin_oauth_grants. This user_oauth_tokens path is used only
 * when a standalone host does not inject that AgentSam plugin OAuth store.
 *
 * The compatibility store is keyed by account/provider/provider-account ID
 * (plus oauth_owner/client provenance where available). Persist only the
 * actual scopes granted by the provider response; never union historical or
 * requested-but-denied scopes into the current authorization.
 *
 * Status / account / scopes (legacy agentsam_cloudflare_connections fields):
 * - status            → is_active + revoked_at (connected | revoked | superseded)
 * - cloudflare_account_id → account_identifier + metadata_json.cloudflare_account_id
 * - scopes            → scopes column
 */

import { oauthAad, sealOauthToken, unsealOauthToken } from '../../../agentsam-vault/src/crypto/oauth-envelope.js';
import { getCloudflareCapability } from './capabilities.js';

const PROVIDER = 'cloudflare';

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function splitScopes(value) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  return clean(value).split(/[\s,]+/).filter(Boolean);
}

/** @param {string[]} a @param {string[]} b */
export function unionScopes(a = [], b = []) {
  return [...new Set([...splitScopes(a), ...splitScopes(b)])];
}

function parseMeta(raw) {
  if (!raw) return {};
  if (typeof raw === 'object') return { ...raw };
  try {
    const parsed = JSON.parse(String(raw));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function vaultMaterial(env) {
  return clean(env?.VAULT_MASTER_KEY || env?.VAULT_KEY);
}

async function userOauthTokenColumns(env) {
  const statement = env.DB.prepare("PRAGMA table_info(user_oauth_tokens)");
  let result = null;
  if (typeof statement?.all === "function") {
    result = await statement.all();
  } else if (typeof statement?.bind === "function") {
    const bound = statement.bind();
    if (typeof bound?.all === "function") result = await bound.all();
  }
  return new Set((result?.results || []).map((row) => clean(row?.name)).filter(Boolean));
}

/**
 * List the Cloudflare accounts this exact access token can reach.
 * A 32-character account ID supplied by the caller is not authorization.
 * @param {string} accessToken
 * @param {{ fetchImpl?: typeof fetch }} [opts]
 */
export async function listCloudflareAccounts(accessToken, opts = {}) {
  const token = clean(accessToken);
  if (!token) return { ok: false, error: 'cloudflare_access_token_required', accounts: [] };
  const fetchImpl = opts.fetchImpl || fetch;
  try {
    const accounts = [];
    let totalPages = 1;
    for (let page = 1; page <= totalPages && page <= 20; page += 1) {
      const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts?per_page=50&page=${page}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
      });
      const body = await res.json().catch(() => null);
      if (!res.ok || body?.success === false) {
        return { ok: false, error: 'cloudflare_account_lookup_failed', status: res.status, accounts: [] };
      }
      accounts.push(...(Array.isArray(body?.result) ? body.result : [])
        .map((account) => ({
          id: clean(account?.id).toLowerCase(),
          name: clean(account?.name) || null,
        }))
        .filter((account) => /^[a-f0-9]{32}$/.test(account.id)));
      const reportedPages = Number(body?.result_info?.total_pages);
      totalPages = Number.isInteger(reportedPages) && reportedPages > 0 ? reportedPages : page;
    }
    if (totalPages > 20) {
      return { ok: false, error: 'cloudflare_account_list_incomplete', accounts: [] };
    }
    return { ok: true, accounts: [...new Map(accounts.map((account) => [account.id, account])).values()] };
  } catch {
    return { ok: false, error: 'cloudflare_account_lookup_failed', accounts: [] };
  }
}

/** Resolve a single account, or explicitly return the available choices. */
export async function resolveCloudflareAccountId(accessToken, opts = {}) {
  const listed = await listCloudflareAccounts(accessToken, opts);
  if (!listed.ok) return { id: null, name: null, error: listed.error, accounts: [] };
  if (listed.accounts.length === 1) return listed.accounts[0];
  if (listed.accounts.length > 1) {
    return {
      id: null,
      name: null,
      error: 'cloudflare_account_selection_required',
      accounts: listed.accounts,
    };
  }
  return { id: null, name: null, error: 'cloudflare_account_identifier_required', accounts: [] };
}

/**
 * Mark other Cloudflare grants for this user inactive (single-connection model).
 * Mirrors legacy agentsam_cloudflare_connections status='superseded'.
 */

/**
 * Upsert Cloudflare grant into user_oauth_tokens with scope union + client_id provenance.
 * When VAULT_MASTER_KEY is set, stores connector-sealed ciphertext and clears plaintext
 * (encrypted-only at rest for Cloudflare).
 *
 * @param {object} env
 * @param {object} input
 * @param {string} input.userId
 * @param {string} input.accessToken
 * @param {string} [input.refreshToken]
 * @param {string|string[]} [input.scopes]
 * @param {string} [input.accountId]
 * @param {string} [input.accountDisplay]
 * @param {number|null} [input.expiresAt]
 * @param {string} [input.clientId] — real Cloudflare OAuth client_id used for this grant
 * @param {string[]} [input.capabilitySet]
 */
export async function upsertCloudflareUserOauthToken(env, input = {}) {
  if (env?.pluginOAuthStore?.saveGrant) {
    return env.pluginOAuthStore.saveGrant({...input,ownerId:input.userId});
  }
  if (!env?.DB?.prepare) {
    return { ok: false, error: 'db_unavailable' };
  }
  const userId = clean(input.userId);
  const accessToken = clean(input.accessToken);
  if (!userId || !accessToken) {
    return { ok: false, error: 'user_id_and_access_token_required' };
  }

  let accountId = clean(input.accountId).toLowerCase();
  let accountDisplay = clean(input.accountDisplay) || null;
  const fetchImpl = input.fetchImpl || fetch;
  if (!accountId) {
    const resolved = await resolveCloudflareAccountId(accessToken, { fetchImpl });
    if (resolved?.id) {
      accountId = resolved.id;
      accountDisplay = accountDisplay || resolved.name || null;
    } else if (resolved?.error) {
      return {
        ok: false,
        error: resolved.error,
        accounts: Array.isArray(resolved.accounts) ? resolved.accounts : [],
      };
    }
  } else if (input.accountIdVerified !== true) {
    if (!/^[a-f0-9]{32}$/.test(accountId)) {
      return { ok: false, error: 'cloudflare_account_identifier_required' };
    }
    const listed = await listCloudflareAccounts(accessToken, { fetchImpl });
    if (!listed.ok) {
      return { ok: false, error: 'cloudflare_account_access_verification_failed' };
    }
    const authorized = listed.accounts.find((account) => account.id === accountId);
    if (!authorized) {
      return { ok: false, error: 'cloudflare_account_not_authorized' };
    }
    accountDisplay = accountDisplay || authorized.name || null;
  }
  if (!/^[a-f0-9]{32}$/.test(accountId)) {
    return { ok: false, error: 'cloudflare_account_identifier_required' };
  }

  const now = Math.floor(Date.now() / 1000);
  const incomingScopes = splitScopes(input.scopes);
  const tokenColumns = await userOauthTokenColumns(env);
  const hasOwnerColumn = tokenColumns.has('oauth_owner') && tokenColumns.has('oauth_client_id');
  let existing = null;
  try {
    const existingSql = hasOwnerColumn
      ? `SELECT scopes, metadata_json, access_token_encrypted, refresh_token_encrypted, created_at, oauth_owner, oauth_client_id
         FROM user_oauth_tokens
         WHERE account_id = ? AND oauth_owner = 'local-studio' AND LOWER(provider) = ? AND account_identifier = ?
         LIMIT 1`
      : `SELECT scopes, metadata_json, access_token_encrypted, refresh_token_encrypted, created_at
         FROM user_oauth_tokens
         WHERE account_id = ? AND LOWER(provider) = ? AND account_identifier = ?
         LIMIT 1`;
    existing = await env.DB.prepare(existingSql).bind(userId, PROVIDER, accountId).first();
  } catch (err) {
    return { ok: false, error: 'user_oauth_tokens_unavailable', detail: String(err?.message || err) };
  }

  // Granted scopes only — token response (or this write's explicit scopes).
  // Do not union with historical rows; that invents capabilities the user did not grant.
  const grantedScopes = incomingScopes.length
    ? [...new Set(incomingScopes)]
    : splitScopes(existing?.scopes);
  const scopesStr = grantedScopes.join(' ') || null;

  const priorMeta = parseMeta(existing?.metadata_json);
  const clientId = clean(input.clientId) || clean(existing?.oauth_client_id) || clean(priorMeta.oauth_client_id) || clean(priorMeta.connected_via_client_id) || null;
  const existingClientId = clean(existing?.oauth_client_id) || clean(priorMeta.oauth_client_id) || clean(priorMeta.connected_via_client_id);
  const existingOwner = clean(existing?.oauth_owner || priorMeta.oauth_owner);
  const storedClientId = clean(existing?.oauth_client_id || priorMeta.oauth_client_id || priorMeta.connected_via_client_id);
  const legacyLocalStudio = (existingOwner === 'local-studio' && storedClientId === 'legacy-local-studio') ||
    (!existingOwner && priorMeta.product === 'agentsam-work');
  const sameLocalClient = Boolean(existing && clientId && (
    existingClientId === clientId || legacyLocalStudio
  ) && (hasOwnerColumn ? existing.oauth_owner === 'local-studio' : (
    priorMeta.oauth_owner === 'local-studio' || priorMeta.connected_via_client_id === clientId ||
    (!priorMeta.oauth_owner && priorMeta.product === 'agentsam-work')
  )));
  if (existing) {
    if (
      (existingOwner && existingOwner !== 'local-studio') ||
      (existingOwner === 'local-studio' && !sameLocalClient && !legacyLocalStudio) ||
      (!existingOwner && !sameLocalClient && !legacyLocalStudio)
    ) {
      return { ok: false, error: 'oauth_token_owner_conflict' };
    }
  }
  // A capability is recorded as granted only when every scope it needs is in the token's real scopes.
  // Requested-but-denied capabilities (e.g. Images/Stream) must not be advertised as available.
  const grantedSet = new Set(grantedScopes);
  const capabilitySet = (Array.isArray(input.capabilitySet)
    ? input.capabilitySet
    : (Array.isArray(priorMeta.granted_at_capability_set) ? priorMeta.granted_at_capability_set : [])
  ).filter((id) => {
    const capability = getCloudflareCapability(id);
    const needed = capability?.oauthScopes;
    // An unknown or token-only capability cannot become "granted" because
    // its OAuth scope list happened to be absent.
    return Array.isArray(needed) && needed.length > 0
      && needed.every((scope) => grantedSet.has(scope));
  });

  let metadataJson = null;
  try {
    const next = {
      ...priorMeta,
      product: 'local-studio',
      cloudflare_account_id: accountId,
      status: 'connected',
      oauth_owner: 'local-studio',
      ...(clientId ? { oauth_client_id: clientId } : {}),
      last_connected_at: now,
    };
    if (accountDisplay) next.display = accountDisplay;
    if (clientId) next.connected_via_client_id = clientId;
    if (capabilitySet.length) next.granted_at_capability_set = capabilitySet;
    // Record the exact plugin/pack context that initiated this authorization.
    // These are request-provenance fields, not claims that every requested scope
    // was granted; plugin readiness is still computed from the actual token scopes.
    if (Array.isArray(input.requestedPacks)) {
      next.last_requested_permission_packs = [...new Set(input.requestedPacks.map(clean).filter(Boolean))];
    }
    if (Array.isArray(input.requestedPluginKeys)) {
      next.last_requested_plugin_keys = [...new Set(input.requestedPluginKeys.map(clean).filter(Boolean))];
    }
    if (input.scopeSource === 'token_response' || input.scopeSource === 'request_equivalence') {
      next.scope_provenance = input.scopeSource;
    }
    delete next.connected_via_app;
    metadataJson = JSON.stringify(next);
  } catch {
    metadataJson = JSON.stringify({
      cloudflare_account_id: accountId,
      status: 'connected',
      oauth_owner: 'local-studio',
      ...(clientId ? { oauth_client_id: clientId, connected_via_client_id: clientId } : {}),
    });
  }

  const expiresAt = input.expiresAt != null ? Number(input.expiresAt) : null;

  const material = vaultMaterial(env);
  if (!material) return { ok: false, error: 'vault_required' };
  const aad = oauthAad(PROVIDER, userId, accountId);
  let refreshToken = clean(input.refreshToken) || null;
  if (!refreshToken && sameLocalClient && existing?.refresh_token_encrypted) {
    try {
      refreshToken = clean(await unsealOauthToken(material, existing.refresh_token_encrypted, aad)) || null;
    } catch {
      // A refresh token from another vault/client generation is never reused.
    }
  }

  let accessEnc = null;
  let refreshEnc = null;
  try {
    accessEnc = await sealOauthToken(material, accessToken, aad);
    refreshEnc = refreshToken ? await sealOauthToken(material, refreshToken, aad) : null;
  } catch (err) {
    return { ok: false, error: err?.code || 'vault_unavailable', detail: String(err?.message || err) };
  }

  // Keep other Cloudflare account rows active. The owner-scoped composite key
  // allows the same provider account to exist independently for IAM and Local Studio.
  try {
    const insertColumns = [
      'account_id',
      ...(hasOwnerColumn ? ['oauth_owner', 'oauth_client_id'] : []),
      'provider', 'account_identifier',
      'access_token_encrypted', 'refresh_token_encrypted',
      'scopes', 'expires_at', 'metadata_json', 'is_active', 'created_at', 'updated_at',
      'revoked_at', 'refresh_failure_count',
    ];
    const insertValues = [
      userId,
      ...(hasOwnerColumn ? ['local-studio', clientId] : []),
      PROVIDER, accountId, accessEnc, refreshEnc, scopesStr, expiresAt, metadataJson,
      1, existing ? Number(existing.created_at) || now : now, now, null, 0,
    ];
    const conflictTarget = hasOwnerColumn
      ? 'account_id, oauth_owner, provider, account_identifier'
      : 'account_id, provider, account_identifier';
    await env.DB.prepare(
      `INSERT INTO user_oauth_tokens (${insertColumns.join(', ')})
       VALUES (${insertColumns.map(() => '?').join(', ')})
       ON CONFLICT(${conflictTarget}) DO UPDATE SET
         ${hasOwnerColumn ? 'oauth_client_id = excluded.oauth_client_id, ' : ''}
         access_token_encrypted = excluded.access_token_encrypted,
         refresh_token_encrypted = COALESCE(excluded.refresh_token_encrypted, user_oauth_tokens.refresh_token_encrypted),
         scopes = excluded.scopes,
         expires_at = excluded.expires_at,
         metadata_json = excluded.metadata_json,
         is_active = 1,
         revoked_at = NULL,
         last_refresh_error_code = NULL,
         refresh_failure_count = 0,
         last_refresh_at = NULL,
         updated_at = excluded.updated_at`,
    ).bind(...insertValues).run();
  } catch (err) {
    return { ok: false, error: 'upsert_failed', detail: String(err?.message || err) };
  }

  return {
    ok: true,
    accountId,
    scopes: grantedScopes,
    scope_union: false,
    granted_scopes_only: true,
    connectionId: accountId,
    status: 'connected',
    provenance: {
      connected_via_client_id: clientId,
      granted_at_capability_set: capabilitySet,
      scope_provenance: input.scopeSource || null,
    },
  };
}

/**
 * Persist the same OAuth grant under every Cloudflare account the token can access.
 * Used when Cloudflare consent authorizes multiple accounts and no single account_id
 * was returned on the token response. Does not invent a preferred account — caller
 * must call setPreferredCloudflareAccount after the user selects one.
 *
 * @param {object} env
 * @param {object} input — same shape as upsertCloudflareUserOauthToken (without accountId)
 * @param {Array<{ id: string, name?: string|null }>} accounts
 */
export async function upsertCloudflareOauthForDiscoveredAccounts(env, input = {}, accounts = []) {
  if (env?.pluginOAuthStore?.saveGrant) {
    return env.pluginOAuthStore.saveGrant({...input,ownerId:input.userId,accountId:undefined});
  }
  const list = (Array.isArray(accounts) ? accounts : [])
    .map((account) => ({
      id: clean(account?.id || account?.cloudflareAccountId || account?.cloudflare_account_id),
      name: clean(account?.name || account?.accountLabel || account?.account_label) || null,
    }))
    .filter((account) => /^[a-f0-9]{32}$/i.test(account.id));
  if (!list.length) {
    return { ok: false, error: 'cloudflare_accounts_required', accounts: [] };
  }

  const authorized = await listCloudflareAccounts(input.accessToken, { fetchImpl: input.fetchImpl || fetch });
  if (!authorized.ok) {
    return { ok: false, error: 'cloudflare_account_access_verification_failed', accounts: [] };
  }
  const authorizedById = new Map(authorized.accounts.map((account) => [account.id, account]));
  if (list.some((account) => !authorizedById.has(account.id))) {
    return { ok: false, error: 'cloudflare_account_not_authorized', accounts: [] };
  }

  const results = [];
  for (const account of list) {
    const authorizedAccount = authorizedById.get(account.id);
    const spine = await upsertCloudflareUserOauthToken(env, {
      ...input,
      accountId: account.id,
      accountIdVerified: true,
      accountDisplay: account.name || authorizedAccount?.name || input.accountDisplay || null,
    });
    if (!spine?.ok) {
      return {
        ok: false,
        error: spine?.error || 'upsert_failed',
        accounts: list,
        detail: spine?.detail || null,
        persisted: results,
      };
    }
    results.push({
      connectionId: spine.connectionId || account.id,
      cloudflareAccountId: account.id,
      accountLabel: account.name || account.id,
    });
  }

  return {
    ok: true,
    needs_preferred: true,
    accounts: results,
    account_selection_required: true,
  };
}

/**
 * Mark one Cloudflare account as the preferred operating context for an owner.
 * Clears is_preferred on sibling Cloudflare rows. Does not change tokens or scopes.
 *
 * @param {object} env
 * @param {string} ownerId
 * @param {string} accountId
 */
export async function setPreferredCloudflareAccount(env, ownerId, accountId) {
  if (env?.pluginOAuthStore?.setPreferred) return env.pluginOAuthStore.setPreferred(ownerId,accountId);
  const userId = clean(ownerId);
  const preferred = clean(accountId);
  if (!env?.DB?.prepare || !userId) return { ok: false, error: 'db_unavailable' };
  if (!/^[a-f0-9]{32}$/i.test(preferred)) {
    return { ok: false, error: 'cloudflare_account_identifier_required' };
  }

  const now = Math.floor(Date.now() / 1000);
  let target = null;
  try {
    target = await env.DB.prepare(
      `SELECT account_identifier, json_extract(metadata_json, '$.display') AS account_display, metadata_json
       FROM user_oauth_tokens
       WHERE account_id = ? AND LOWER(provider) = ?
         AND account_identifier = ?
         AND COALESCE(is_active, 1) = 1
         AND (revoked_at IS NULL OR revoked_at = 0)
       LIMIT 1`,
    ).bind(userId, PROVIDER, preferred).first();
  } catch (err) {
    return { ok: false, error: 'user_oauth_tokens_unavailable', detail: String(err?.message || err) };
  }
  if (!target) return { ok: false, error: 'cloudflare_account_not_found' };

  let rows = [];
  try {
    const listed = await env.DB.prepare(
      `SELECT account_identifier, metadata_json
       FROM user_oauth_tokens
       WHERE account_id = ? AND LOWER(provider) = ?
         AND COALESCE(is_active, 1) = 1
         AND (revoked_at IS NULL OR revoked_at = 0)`,
    ).bind(userId, PROVIDER).all();
    rows = listed?.results || [];
  } catch {
    rows = [{ account_identifier: preferred, metadata_json: target.metadata_json }];
  }

  for (const row of rows) {
    const id = clean(row.account_identifier);
    const meta = parseMeta(row.metadata_json);
    const next = {
      ...meta,
      cloudflare_account_id: id,
      status: meta.status || 'connected',
      is_preferred: id === preferred,
    };
    if (id === preferred) next.preferred_at = now;
    else delete next.preferred_at;
    try {
      await env.DB.prepare(
        `UPDATE user_oauth_tokens
         SET metadata_json = ?, updated_at = ?
         WHERE account_id = ? AND LOWER(provider) = ? AND account_identifier = ?`,
      ).bind(JSON.stringify(next), now, userId, PROVIDER, id).run();
    } catch (err) {
      return { ok: false, error: 'preferred_update_failed', detail: String(err?.message || err) };
    }
  }

  return {
    ok: true,
    connectionId: preferred,
    accountId: preferred,
    accountLabel: clean(target.account_display) || preferred,
    preferred: true,
  };
}

/**
 * Revoke Cloudflare grant(s) in user_oauth_tokens for an owner.
 * Pass accountId / connectionId to revoke a single account; omit to revoke all.
 * @returns {{ ok: boolean, row?: object, error?: string }}
 */
export async function revokeCloudflareUserOauthTokens(env, ownerId, options = {}) {
  if (env?.pluginOAuthStore?.revoke) {
    return env.pluginOAuthStore.revoke(ownerId,options.accountId || options.connectionId || options.cloudflareAccountId || "");
  }
  const userId = clean(ownerId);
  if (!env?.DB?.prepare || !userId) return { ok: false, error: 'db_unavailable' };
  const accountId = clean(options.accountId || options.connectionId || options.cloudflareAccountId);
  const now = Math.floor(Date.now() / 1000);
  let row = null;
  try {
    if (accountId) {
      row = await env.DB.prepare(
        `SELECT account_id, account_identifier, access_token_encrypted,
                scopes, expires_at, metadata_json
         FROM user_oauth_tokens
         WHERE account_id = ? AND LOWER(provider) = ?
           AND account_identifier = ?
           AND COALESCE(is_active, 1) = 1
           AND (revoked_at IS NULL OR revoked_at = 0)
         LIMIT 1`,
      ).bind(userId, PROVIDER, accountId).first();
    } else {
      row = await env.DB.prepare(
        `SELECT account_id, account_identifier, access_token_encrypted,
                scopes, expires_at, metadata_json
         FROM user_oauth_tokens
         WHERE account_id = ? AND LOWER(provider) = ?
           AND COALESCE(is_active, 1) = 1
           AND (revoked_at IS NULL OR revoked_at = 0)
         ORDER BY updated_at DESC LIMIT 1`,
      ).bind(userId, PROVIDER).first();
    }
  } catch (err) {
    return { ok: false, error: 'user_oauth_tokens_unavailable', detail: String(err?.message || err) };
  }
  try {
    if (accountId) {
      await env.DB.prepare(
        `UPDATE user_oauth_tokens
         SET is_active = 0,
             revoked_at = ?,
             access_token_encrypted = NULL,
             refresh_token_encrypted = NULL,
             updated_at = ?,
             metadata_json = json_set(
               COALESCE(NULLIF(TRIM(metadata_json), ''), '{}'),
               '$.status', 'revoked',
               '$.is_preferred', json('false')
             )
         WHERE account_id = ? AND LOWER(provider) = ?
           AND account_identifier = ?
           AND COALESCE(is_active, 1) = 1`,
      ).bind(now, now, userId, PROVIDER, accountId).run();
    } else {
      await env.DB.prepare(
        `UPDATE user_oauth_tokens
         SET is_active = 0,
             revoked_at = ?,
             access_token_encrypted = NULL,
             refresh_token_encrypted = NULL,
             updated_at = ?,
             metadata_json = json_set(
               COALESCE(NULLIF(TRIM(metadata_json), ''), '{}'),
               '$.status', 'revoked',
               '$.is_preferred', json('false')
             )
         WHERE account_id = ? AND LOWER(provider) = ?
           AND COALESCE(is_active, 1) = 1`,
      ).bind(now, now, userId, PROVIDER).run();
    }
  } catch {
    if (accountId) {
      await env.DB.prepare(
        `UPDATE user_oauth_tokens
         SET is_active = 0, revoked_at = ?, updated_at = ?,
             access_token_encrypted = NULL, refresh_token_encrypted = NULL
         WHERE account_id = ? AND LOWER(provider) = ? AND account_identifier = ?`,
      ).bind(now, now, userId, PROVIDER, accountId).run();
    } else {
      await env.DB.prepare(
        `UPDATE user_oauth_tokens
         SET is_active = 0, revoked_at = ?, updated_at = ?,
             access_token_encrypted = NULL, refresh_token_encrypted = NULL
         WHERE account_id = ? AND LOWER(provider) = ?`,
      ).bind(now, now, userId, PROVIDER).run();
    }
  }
  return { ok: true, row, accountId: accountId || null };
}
