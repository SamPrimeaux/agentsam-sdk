import { oauthAad, sealOauthToken, unsealOauthToken } from '../crypto/oauth-envelope.js';

const clean = (value) => String(value ?? '').trim();

function metadataOf(value) {
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value || '{}') : value || {};
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function splitScopes(value) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  return clean(value).split(/[\s,]+/).filter(Boolean);
}

function connectionAccountIdentifier(connectionId, provider) {
  const raw = clean(connectionId);
  const prefix = `${clean(provider).toLowerCase()}:`;
  return raw.toLowerCase().startsWith(prefix) ? raw.slice(prefix.length) : raw;
}

function oauthError(code, message = code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

/**
 * Legacy compatibility resolver for provider OAuth grants in user_oauth_tokens.
 * store. OAuth client ownership is supplied by the host; this package does
 * not assume Local Studio or any other product owns the grant.
 *
 * `refresh` is an optional provider adapter. Vault owns selection, AAD,
 * decryption, scope validation and encrypted persistence; the provider owns
 * only the token endpoint exchange.
 */
export async function resolveAccountOAuthCredential({
  env,
  db = env?.DB,
  accountId,
  provider,
  accountIdentifier = null,
  connectionId = null,
  scope = null,
  oauthOwner = null,
  oauthClientId = null,
  refresh = null,
  refreshSkewSeconds = 90,
  now = Math.floor(Date.now() / 1000),
  actor = 'agentsam:oauth-runtime',
} = {}) {
  const owner = clean(accountId);
  const service = clean(provider).toLowerCase();
  if (!owner || !service || !db?.prepare || !env) return null;
  const selectedAccount = clean(accountIdentifier)
    || connectionAccountIdentifier(connectionId, service);
  const rowsResult = await db.prepare(`
    SELECT provider, oauth_owner, oauth_client_id, account_identifier, access_token_encrypted,
           refresh_token_encrypted, scopes, expires_at, metadata_json
      FROM user_oauth_tokens
     WHERE account_id = ?
       AND LOWER(provider) IN (?, ?)
       AND COALESCE(is_active, 1) = 1
       AND revoked_at IS NULL
     ORDER BY updated_at DESC
     LIMIT 25
  `).bind(owner, service, `local-studio:${service}`).all();
  let rows = rowsResult?.results || [];
  rows = rows.filter((row) => {
    const metadata = metadataOf(row.metadata_json);
    const metadataProvider = clean(metadata.oauth_provider).toLowerCase();
    const storedProvider = clean(row.provider).toLowerCase().replace(/^local-studio:/, '');
    if (metadataProvider && metadataProvider !== service) return false;
    if (storedProvider !== service) return false;
    if (oauthOwner && clean(row.oauth_owner || metadata.oauth_owner) !== clean(oauthOwner)) return false;
    if (oauthClientId && clean(row.oauth_client_id || metadata.oauth_client_id) !== clean(oauthClientId)) return false;
    if (selectedAccount && clean(row.account_identifier) !== selectedAccount) return false;
    return Boolean(clean(row.account_identifier) && clean(row.access_token_encrypted));
  });

  if (!rows.length) return null;
  if (rows.length > 1) {
    throw oauthError('oauth_connection_selection_required', 'select one account-owned OAuth connection');
  }
  const row = rows[0];
  let grantedScopes = splitScopes(row.scopes);
  if (scope && !grantedScopes.includes(clean(scope))) {
    throw oauthError('oauth_scope_not_granted', 'the selected OAuth connection does not grant the required scope');
  }
  const metadata = metadataOf(row.metadata_json);
  const aadProvider = clean(metadata.oauth_provider).toLowerCase()
    || clean(row.provider).toLowerCase().replace(/^local-studio:/, '');
  const aad = oauthAad(aadProvider, owner, row.account_identifier);
  const material = clean(env.VAULT_MASTER_KEY || env.VAULT_KEY);
  if (!material) throw oauthError('vault_required', 'VAULT_MASTER_KEY is required to resolve OAuth credentials');

  let accessToken = await unsealOauthToken(material, row.access_token_encrypted, aad);
  const expiresAt = Number(row.expires_at || 0);
  let currentExpiry = Number.isFinite(expiresAt) && expiresAt > 0 ? expiresAt : null;
  if (currentExpiry && currentExpiry <= Number(now) + Math.max(0, Number(refreshSkewSeconds) || 0)) {
    if (typeof refresh !== 'function' || !clean(row.refresh_token_encrypted)) {
      throw oauthError('oauth_reconnect_required', 'the selected OAuth connection needs to be reconnected');
    }
    const refreshToken = await unsealOauthToken(material, row.refresh_token_encrypted, aad);
    let refreshed;
    try {
      refreshed = await refresh({
        provider: service,
        accountId: owner,
        accountIdentifier: row.account_identifier,
        refreshToken,
        grantedScopes,
        metadata,
      });
    } catch {
      throw oauthError('oauth_refresh_unavailable', 'the selected OAuth connection could not be refreshed');
    }
    const nextAccessToken = clean(refreshed?.access_token);
    const nextRefreshToken = clean(refreshed?.refresh_token) || refreshToken;
    const lifetime = Number(refreshed?.expires_in);
    if (!nextAccessToken || !Number.isFinite(lifetime) || lifetime <= 0) {
      throw oauthError('oauth_refresh_unavailable', 'the provider returned an invalid OAuth refresh response');
    }
    const nextScopes = splitScopes(refreshed.scope || grantedScopes);
    if (scope && !nextScopes.includes(clean(scope))) {
      throw oauthError('oauth_scope_not_granted', 'the refreshed OAuth grant no longer includes the required scope');
    }
    const accessEncrypted = await sealOauthToken(material, nextAccessToken, aad);
    const refreshEncrypted = await sealOauthToken(material, nextRefreshToken, aad);
    const updatedAt = Number(now);
    const nextExpiry = updatedAt + Math.floor(lifetime);
    const update = await db.prepare(`
      UPDATE user_oauth_tokens
         SET access_token_encrypted = ?, refresh_token_encrypted = ?, scopes = ?,
             expires_at = ?, updated_at = ?
       WHERE account_id = ? AND oauth_owner = ? AND oauth_client_id = ?
         AND LOWER(provider) = ? AND account_identifier = ?
         AND COALESCE(is_active, 1) = 1 AND revoked_at IS NULL
    `).bind(
      accessEncrypted, refreshEncrypted, nextScopes.join(' '), nextExpiry, updatedAt,
      owner, clean(row.oauth_owner), clean(row.oauth_client_id), clean(row.provider).toLowerCase(), row.account_identifier,
    ).run();
    if (update?.meta?.changes === 0) throw oauthError('oauth_refresh_persist_failed', 'refreshed OAuth credentials could not be saved');
    accessToken = nextAccessToken;
    grantedScopes = nextScopes;
    currentExpiry = nextExpiry;
  }

  return Object.freeze({
    source: 'oauth',
    value: accessToken,
    provider: service,
    accountId: owner,
    accountIdentifier: clean(row.account_identifier),
    connectionId: `${service}:${clean(row.account_identifier)}`,
    scopes: grantedScopes,
    expiresAt: currentExpiry,
    actor: clean(actor) || 'agentsam:oauth-runtime',
  });
}
