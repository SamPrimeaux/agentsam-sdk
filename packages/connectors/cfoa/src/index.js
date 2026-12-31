/**
 * Cloudflare account connector (not an identity provider).
 * Answers: what Cloudflare account has this authenticated AgentSam user authorized?
 */

export const CLOUDFLARE_OAUTH_AUTHORIZE_URL = 'https://dash.cloudflare.com/oauth2/auth';
export const CLOUDFLARE_OAUTH_TOKEN_URL = 'https://dash.cloudflare.com/oauth2/token';
export const CLOUDFLARE_CALLBACK_PATH = '/api/connections/cloudflare/callback';
export const CLOUDFLARE_FIXTURE_CLIENT_ID = 'sillynotreal';

export const CLOUDFLARE_OAUTH_REVOKE_URL = 'https://dash.cloudflare.com/oauth2/revoke';

export {
  CLOUDFLARE_CAPABILITIES,
  CLOUDFLARE_CAPABILITY_SCOPES,
  listCloudflareCapabilities,
  getCloudflareCapability,
  scopesForCapabilities,
  assessCapabilityAuthorization,
  capabilityAuthorizationMatrix,
  cloudflarePermissionRemediation,
} from './capabilities.js';

export {
  CLOUDFLARE_PERMISSION_CATEGORY_LABELS,
  listCloudflarePermissionProducts,
  listCloudflarePermissionOptionsByCategory,
  assertPermissionCatalogCoversAllScopes,
} from './permission-options.js';

export {
  upsertCloudflareUserOauthToken,
  upsertCloudflareOauthForDiscoveredAccounts,
  setPreferredCloudflareAccount,
  revokeCloudflareUserOauthTokens,
  resolveCloudflareAccountId,
  unionScopes,
} from './oauth-persist.js';

export {
  CloudflareApiClient,
  CloudflareApiError,
  bindFetchImpl,
  resolveCloudflareApiAuth,
  createCloudflareApiClient,
  receipt as cloudflareReceipt,
} from './api-client.js';

export {
  resolveCloudflareCredential,
  credentialSafeMeta,
  loadCloudflareFromUserOauthTokens,
  loadCloudflareFromLegacyConnections,
  loadCloudflareConnectionRecord,
  listCloudflareConnectionRecords,
  refreshCloudflareUserOauthToken,
  mapCloudflareOauthRowToConnection,
} from './credential.js';

export * as workflows from './families/workflows.js';
export * as scanner from './families/scanner.js';
export * as tags from './families/tags.js';
export * as tagGateway from './families/tag-gateway.js';
export * as brandProtection from './families/brand-protection.js';
export * as keyless from './families/keyless.js';
export * as tokenValidation from './families/token-validation.js';
export * as pages from './families/pages.js';
export * as snippets from './families/snippets.js';
export * as vectorize from './families/vectorize.js';
export { createCloudflareAnalyticsSqlClient, normalizeAnalyticsSqlCount } from './families/analytics-sql.js';

export {
  normalizeProviderPermissionCatalog,
  loadProviderPermissionCatalog,
  resolvePermissionScopes,
  listProviderScopeOptions,
  reconcileCloudflareRefreshScopes,
} from './scope-registry.js';

/**
 * Compatibility helper for consumers that already loaded a host permission
 * catalog. No provider scopes or pack definitions are embedded in this package.
 */
import { normalizeProviderPermissionCatalog, resolvePermissionScopes } from './scope-registry.js';
export function requestedCloudflareScopes(options = {}) {
  const catalog = normalizeProviderPermissionCatalog(options.permissionCatalog, 'cloudflare');
  const selection = resolvePermissionScopes(catalog, {
    packs: options.packs || [],
    capabilities: options.capabilities || [],
  });
  if (!selection.ok) {
    const error = new Error(selection.error);
    error.code = selection.error;
    throw error;
  }
  return selection.scopes;
}

function clean(value) {
  return value == null ? '' : String(value).trim();
}

export function isFixtureCloudflareCredential(value) {
  const v = clean(value);
  return v === CLOUDFLARE_FIXTURE_CLIENT_ID;
}

export function resolveCloudflareOAuthClient(env = {}, options = {}) {
  const clientId = clean(Object.hasOwn(options, 'clientId') ? options.clientId : env.CLOUDFLARE_OAUTH_CLIENT_ID);
  // AgentSam Local Studio uses Cloudflare's public PKCE client. It must never
  // read a client secret: stale Worker secrets would turn an otherwise valid
  // PKCE exchange into an invalid mixed-auth request. Confidential Cloudflare
  // clients belong to their owning host adapter, not this connector.
  const present = Boolean(clientId);
  const fixture = isFixtureCloudflareCredential(clientId);
  if (!present) {
    return {
      configured: false,
      productionReady: false,
      fixture: false,
      status: 'not_configured',
      clientIdConfigured: Boolean(clientId),
      tokenAuthMethod: 'none_pkce',
    };
  }
  return {
    configured: true,
    productionReady: !fixture,
    fixture,
    status: fixture ? 'fixture' : 'ready',
    clientIdConfigured: true,
    tokenAuthMethod: 'none_pkce',
  };
}

export function cloudflareConnectionSafeStatus(env = {}, connection = null, ownerId = '', options = {}) {
  const client = resolveCloudflareOAuthClient(env, options);
  const oauthValid = Boolean(
    connection &&
      connection.ownerId === ownerId &&
      (connection.status === 'connected' || connection.status === 'account_selection_required'),
  );
  const record = oauthValid ? connection : null;
  return {
    provider: 'cloudflare',
    // A valid account-owned plugin OAuth grant ⇒ connected for Settings/MCP.
    status: record ? 'connected' : client.status === 'ready' ? 'ready' : client.status,
    configured: client.configured && client.productionReady,
    fixture: client.fixture,
    clientId: client.clientIdConfigured ? 'configured' : 'missing',
    token_auth_method: client.tokenAuthMethod,
    callbackPath: CLOUDFLARE_CALLBACK_PATH,
    account_selection_required: Boolean(record?.account_selection_required),
    preferred_connection_id: record?.preferred_connection_id || (record?.preferred ? record.connectionId : null) || null,
    accounts: Array.isArray(record?.accounts) ? record.accounts : undefined,
    connection: record
      ? {
          connection_id: record.connectionId,
          owner: record.ownerId,
          cloudflare_account_id: record.cloudflareAccountId || null,
          account_label: record.accountLabel || null,
          preferred: record.preferred === true,
          scopes: record.scopes || [],
          status: 'connected',
          created_at: record.createdAt,
          updated_at: record.updatedAt,
          expires_at: record.expiresAt || null,
        }
      : null,
  };
}

export function assertConnectionOwner(connection, ownerId) {
  if (!ownerId) {
    const err = new Error('unauthenticated');
    err.code = 'unauthenticated';
    throw err;
  }
  if (!connection || connection.ownerId !== ownerId) {
    const err = new Error('cloudflare_connection_forbidden');
    err.code = 'cloudflare_connection_forbidden';
    throw err;
  }
  return connection;
}

/**
 * Compatibility wrapper: AgentSam injects the plugin OAuth store; standalone hosts retain the legacy fallback.
 * Prefer resolveCloudflareCredential / createCloudflareApiClient.
 */
export async function loadCloudflareAccessToken(env, ownerId, options = {}) {
  const { resolveCloudflareCredential } = await import('./credential.js');
  const cred = await resolveCloudflareCredential({
    env,
    ownerId,
    authMode: 'oauth',
    decryptUserOauthToken: options.decryptUserOauthToken,
    ...options,
  });
  if (!cred?.bearerToken) return null;
  return {
    accessToken: cred.bearerToken,
    connectionId: cred.connectionId,
    accountId: cred.accountId,
    scopes: cred.grantedScopes || [],
    expiresAt: cred.expiresAt,
    source: cred.source,
  };
}

export async function probeCloudflareConnection(env, ownerId, options = {}) {
  const startedAt = Date.now();
  const checkedAt = Math.floor(startedAt / 1000);
  try {
    const connection = await loadCloudflareAccessToken(env, ownerId, options);
    if (!connection) return { status: 'auth_error', healthy: false, checked_at: checkedAt, error_code: 'cloudflare_connection_missing' };
    const response = await (options.fetchImpl || fetch)('https://dash.cloudflare.com/oauth2/userinfo', {
      headers: { authorization: `Bearer ${connection.accessToken}`, accept: 'application/json' },
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(5000) : undefined,
    });
    const body = await response.json().catch(() => null);
    const healthy = response.ok && body?.error == null;
    return {
      status: healthy ? 'healthy' : response.status === 401 || response.status === 403 ? 'auth_error' : 'unhealthy',
      healthy,
      checked_at: checkedAt,
      latency_ms: Date.now() - startedAt,
      http_status: response.status,
      provider_request_id: response.headers.get('cf-ray') || null,
      account_id: connection.accountId,
      scopes: connection.scopes,
      error_code: healthy
        ? null
        : body?.error || (body?.errors?.[0]?.code ? String(body.errors[0].code) : `cloudflare_http_${response.status}`),
      error_message: healthy ? null : body?.error_description || body?.errors?.[0]?.message || 'Cloudflare OAuth probe failed',
    };
  } catch (error) {
    return {
      status: 'unreachable', healthy: false, checked_at: checkedAt, latency_ms: Date.now() - startedAt,
      error_code: 'cloudflare_probe_failed', error_message: String(error?.message || error).slice(0, 240),
    };
  }
}

export function buildAuthorizeUrl({ clientId, redirectUri, state, codeChallenge, scopes }) {
  if (!Array.isArray(scopes) || scopes.length === 0) {
    throw new TypeError('cloudflare_oauth_scopes_required');
  }
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: redirectUri,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
    scope: scopes.join(' '),
  });
  return `${CLOUDFLARE_OAUTH_AUTHORIZE_URL}?${params}`;
}

export { discoverBasinResources, createBasinSqlExecutor } from './families/basin.js';
export {
  cloudflareMediaConnectUrl,
  normalizeCloudflareReturnTo,
  discoverCloudflareMedia,
  listCloudflareR2Buckets,
  listCloudflareR2Objects,
  listCloudflareImages,
  listCloudflareStream,
  uploadCloudflareImage,
  getCloudflareImage,
  updateCloudflareImage,
  deleteCloudflareImage,
  createCloudflareStreamDirectUpload,
  getCloudflareStream,
  deleteCloudflareStream,
  getCloudflareR2Object,
  uploadCloudflareR2Object,
  deleteCloudflareR2Object,
} from './families/media.js';
