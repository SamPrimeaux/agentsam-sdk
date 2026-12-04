import {
  googleGrantOwnerPredicate,
  isLocalStudioGoogleGrant,
  localStudioGoogleGrantKey,
} from "./oauth-grant-provider.js";
import { createHash, randomBytes } from "node:crypto";
import {
  oauthAad,
  sealOauthToken,
} from "@inneranimalmedia/agentsam-vault/oauth";
import {
  b64url,
  beginGmailOAuth,
  disconnectGmail,
  clean,
  consumeOauthState,
  readStoredOauthToken,
  safeReturnTo,
  saveOauthState,
  vaultMaterial,
} from "./gmail-service.js";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const GITHUB_AUTH_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";

/**
 * Provider table for the non-mail OAuth plugins. Gmail keeps its own service because it also
 * owns the mailbox API; everything here only needs connect / status / disconnect.
 * `provider` is the user_oauth_tokens.provider and the agentsam_plugins.provider_key.
 */
export const CONNECTOR_PROVIDERS = Object.freeze({
  google_drive: {
    provider: "google_drive",
    label: "Google Drive",
    kind: "google",
    statePrefix: "gdrive_",
  },
  google_calendar: {
    provider: "google_calendar",
    label: "Google Calendar",
    kind: "google",
    statePrefix: "gcal_",
  },
  google_cloud: {
    provider: "google_cloud",
    label: "Google Cloud",
    kind: "google",
    statePrefix: "gcp_",
  },
  github: {
    provider: "github",
    label: "GitHub",
    kind: "github",
    statePrefix: "ghub_",
  },
});

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function connectorProvider(key) {
  return CONNECTOR_PROVIDERS[clean(key).toLowerCase()] || null;
}

/**
 * Resolve a provider from the account-wide plugin catalog, not from a Files
 * icon or a hardcoded plugin ID. Connection grants are still stored in
 * user_oauth_tokens; this lookup grants no permissions by itself.
 */
export async function resolveRegisteredOAuthPlugin(env, pluginId) {
  const id = clean(pluginId);
  if (!/^plg_[a-f0-9]{8,}$/i.test(id) || !env?.DB?.prepare) return null;
  try {
    const row = await env.DB.prepare(
      "SELECT id,plugin_key,provider_key,plugin_kind,auth_type,oauth_connect_url,config_json " +
      "FROM agentsam_plugins WHERE id=? AND plugin_kind='oauth' LIMIT 1"
    ).bind(id).first();
    if (!row || row.auth_type !== 'oauth') return null;
    let config = {};
    try { config=JSON.parse(row.config_json || '{}'); } catch { return null; }
    return {
      id:row.id,pluginKey:row.plugin_key,provider:row.provider_key,
      authType:row.auth_type,connectUrl:row.oauth_connect_url || null,
      packId:config.pack===true && typeof config.pack_id==='string' ? config.pack_id : null,
    };
  } catch { return null; }
}

/** Only a registered first-party auth entrypoint may be opened; never forward
 * arbitrary plugin metadata as a browser redirect. */
export function registeredOAuthEntryUrl(plugin, origin, returnTo, requested = {}) {
  const raw=clean(plugin?.connectUrl);
  if (!raw) return null;
  let url;
  try { url=new URL(raw,origin); } catch { return null; }
  const localOrigin = new URL(origin).origin;
  // Registered OAuth URLs are Local Studio entrypoints, never IAM redirects
  // or arbitrary provider URLs. Relative paths are preferred.
  if (url.origin !== localOrigin) return null;
  if (!url.pathname.startsWith('/api/oauth/') && !url.pathname.startsWith('/api/connections/')) return null;
  if (plugin.packId && !url.searchParams.has('packs') && url.pathname.endsWith('/cloudflare/start')) {
    url.searchParams.set('packs',plugin.packId);
  }
  if(plugin.provider==='cloudflare' && /\/cloudflare\/start$/.test(url.pathname)) {
    const capabilities=Array.isArray(requested.capabilities)?requested.capabilities:[];
    const packs=Array.isArray(requested.packs)?requested.packs:[];
    if(capabilities.length && capabilities.length<=20 && capabilities.every(id=>/^cloudflare\.[a-z0-9.-]{2,100}$/.test(id))) {
      url.searchParams.set('capabilities',capabilities.join(','));
    }
    if(packs.length && packs.length<=10 && packs.every(id=>/^[a-z0-9_-]{1,50}$/.test(id))) {
      url.searchParams.set('packs',packs.join(','));
    }
    const selected=connectionIdParts(requested.connection_id||requested.connectionId||'');
    if(selected.provider==='cloudflare' && /^[a-f0-9]{32}$/i.test(selected.accountIdentifier)) {
      url.searchParams.set('connection_id',selected.accountIdentifier);
    }
  }
  if (url.origin===new URL(origin).origin && returnTo) url.searchParams.set('return_to',safeReturnTo(returnTo));
  return url.toString();
}


function stateProvider(def) {
  return "connector_" + def.provider;
}

function callbackPath(def) {
  return def.kind === "github" ? "/api/oauth/github/callback" : "/api/oauth/google/callback";
}

function clientCreds(env, def) {
  return def.kind === "github"
    ? { id: clean(env.GITHUB_CLIENT_ID), secret: clean(env.GITHUB_CLIENT_SECRET), missing: "github_client_not_configured" }
    : { id: clean(env.GOOGLE_CLIENT_ID), secret: clean(env.GOOGLE_CLIENT_SECRET), missing: "google_web_client_not_configured" };
}

function grantMetadata(row) {
  try {
    const value = JSON.parse(row?.metadata_json || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

async function oauthTokenColumns(env) {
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

// Google resource services share one Local Studio web OAuth identity while
// retaining independent provider keys, scopes and encrypted token rows.
function grantStorageProvider(def) {
  return def.kind === "google" ? localStudioGoogleGrantKey(def.provider) : def.provider;
}

const GRANT_OWNER_SQL = "CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_owner') END";
const GRANT_CLIENT_SQL = "CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_client_id') END";

async function findGoogleGrant(env, userId, def, account, options = {}) {
  const clientId = clientCreds(env, def).id;
  if (!clientId) return null;
  const storageProvider = grantStorageProvider(def);
  const columns = await oauthTokenColumns(env);
  const hasOwnerColumns = columns.has("oauth_owner") && columns.has("oauth_client_id");
  const ownerSelect = hasOwnerColumns ? ", oauth_owner, oauth_client_id " : "";
  const ownerFilter = googleGrantOwnerPredicate(hasOwnerColumns);
  const activeFilter = options.includeInactive ? "" : "AND COALESCE(is_active,1)=1 ";
  return env.DB.prepare(
    "SELECT provider, account_identifier, access_token_encrypted, refresh_token_encrypted, " +
      "scopes, expires_at, metadata_json " + ownerSelect +
      "FROM user_oauth_tokens WHERE account_id=? AND LOWER(provider) IN (?,?) AND account_identifier=? " +
      activeFilter + "AND (revoked_at IS NULL OR revoked_at=0) " +
      "AND " + ownerFilter + " " +
      "ORDER BY LOWER(provider)=? DESC LIMIT 1"
  ).bind(userId, def.provider, storageProvider, account, clientId, storageProvider).first();
}

export function isLocalStudioProviderGrant(row, env, def) {
  const clientId = clientCreds(env, def).id;
  if (def.kind === "google") return isLocalStudioGoogleGrant(row, clientId);
  const metadata = grantMetadata(row);
  const owner = clean(row?.oauth_owner || metadata.oauth_owner);
  const grantClientId = clean(row?.oauth_client_id || metadata.oauth_client_id);
  return Boolean(clientId) && owner === "local-studio" && grantClientId === clientId;
}

/** Resolve which provider a callback belongs to from its one-time state prefix. */
export function connectorForCallback(request) {
  const url = new URL(request.url);
  const state = clean(url.searchParams.get("state"));
  for (const def of Object.values(CONNECTOR_PROVIDERS)) {
    if (url.pathname === callbackPath(def) && state.startsWith(def.statePrefix)) return def;
  }
  return null;
}

export function isConnectorOAuthCallbackRequest(request) {
  return connectorForCallback(request) !== null;
}

export function connectionIdParts(connectionId) {
  const raw = clean(connectionId);
  const index = raw.indexOf(":");
  if (index <= 0) return { provider: "", accountIdentifier: "" };
  return { provider: raw.slice(0, index).toLowerCase(), accountIdentifier: raw.slice(index + 1) };
}

async function loadRegisteredOAuthPermissions(env, providerKey) {
  if (!env?.DB?.prepare) throw new Error("oauth_permission_catalog_unavailable");
  let rows;
  try {
    const result = await env.DB.prepare(
      "SELECT id,plugin_key,config_json FROM agentsam_plugins " +
      "WHERE provider_key=? AND plugin_kind='oauth'"
    ).bind(providerKey).all();
    rows = result?.results || [];
  } catch {
    throw new Error("oauth_permission_catalog_unavailable");
  }
  const authorities = rows.map((row) => {
    try {
      return { row, config: JSON.parse(row.config_json || "{}") };
    } catch {
      return { row, config: {} };
    }
  }).filter(({ config }) => config.oauth_permissions && typeof config.oauth_permissions === "object");
  if (authorities.length !== 1) throw new Error("oauth_permission_catalog_unavailable");
  const permissions = authorities[0].config.oauth_permissions;
  const defaults = Array.isArray(permissions.default_scopes)
    ? permissions.default_scopes.map(clean).filter(Boolean)
    : [];
  const available = Array.isArray(permissions.available_scopes)
    ? permissions.available_scopes.map(clean).filter(Boolean)
    : [];
  const required = Array.isArray(permissions.required_scopes)
    ? permissions.required_scopes.map(clean).filter(Boolean)
    : defaults;
  if (!defaults.length || !available.length) throw new Error("oauth_permission_catalog_unavailable");
  return {
    defaults: [...new Set(defaults)],
    required: [...new Set(required)],
    available: new Set([...defaults, ...available]),
  };
}

async function scopesForSelectedConnector(env,userId,def,connectionId,requestedScopes=[]) {
  const selected=connectionIdParts(connectionId);
  if (selected.provider && (selected.provider !== def.provider || !selected.accountIdentifier))
    throw new Error('oauth_account_provider_mismatch');
  const requested=[...new Set((Array.isArray(requestedScopes)?requestedScopes:[]).map(clean).filter(Boolean))];
  const catalog=await loadRegisteredOAuthPermissions(env,def.provider);
  // GitHub App installation permissions are configured by the plugin; this
  // OAuth identity handshake does not accept user-selected OAuth scopes.
  if (def.kind !== 'google') {
    if (requested.length) throw new Error('oauth_scope_selection_not_supported');
    return catalog.defaults;
  }
  let prior=[];
  if (selected.provider) {
    // Only the exact Local Studio owner/client grant may influence a reconnect.
    // Legacy product labels are not proof of credential ownership.
    const row = await findGoogleGrant(env, userId, def, selected.accountIdentifier);
    if (row?.scopes && isLocalStudioProviderGrant(row, env, def)) {
      prior = clean(row.scopes).split(/[\s,]+/).filter(Boolean);
    }
  }
  if (!requested.length && !prior.length) return catalog.defaults;

  if (requested.some((scope) => !catalog.available.has(scope))) throw new Error('oauth_scope_not_registered');
  const preserved=prior.filter((scope) => catalog.available.has(scope));
  // An explicit capability request for a new connection is the complete
  // least-privilege scope set. Reconnects add it without dropping prior grants.
  const base=requested.length ? preserved : [...catalog.defaults,...preserved];
  return [...new Set([...base,...requested])];
}

export async function beginConnectorOAuth(request, env, userId, key) {
  const def = connectorProvider(key);
  if (!def) return json({ ok: false, error: "connector_provider_unknown" }, 404);
  const creds = clientCreds(env, def);
  if (!creds.id || !creds.secret) return json({ ok: false, error: creds.missing }, 503);
  if (!vaultMaterial(env)) return json({ ok: false, error: "vault_required" }, 503);

  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = def.statePrefix + b64url(randomBytes(18));
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  const returnTo = safeReturnTo(body.return_to || "/admin/settings/customize?view=plugins");
  let requestedScopes;
  try {
    requestedScopes=await scopesForSelectedConnector(env,userId,def,body.connection_id||body.connectionId,body.requested_scopes||body.requestedScopes);
  } catch(error) {
    return json({ok:false,error:error?.message||'oauth_scope_resolution_failed'},503);
  }
  await saveOauthState(env, {
    state, userId, verifier, returnTo,
    provider: stateProvider(def), resource: def.provider,
    metadata:{
      oauth_owner: "local-studio",
      oauth_client_id: creds.id,
      provider: def.provider,
      requested_scopes: requestedScopes,
      ...(def.kind === "github" ? {selected_account:connectionIdParts(body.connection_id||body.connectionId).accountIdentifier} : {}),
    },
  });

  const redirectUri = new URL(request.url).origin + callbackPath(def);
  const auth = new URL(def.kind === "github" ? GITHUB_AUTH_URL : GOOGLE_AUTH_URL);
  auth.searchParams.set("client_id", creds.id);
  auth.searchParams.set("redirect_uri", redirectUri);
  auth.searchParams.set("state", state);
  auth.searchParams.set("code_challenge", challenge);
  auth.searchParams.set("code_challenge_method", "S256");
  // GitHub App user grants are determined by installation permissions, not OAuth App scopes.
  if (def.kind !== "github") {
    auth.searchParams.set("scope", requestedScopes.join(" "));
    auth.searchParams.set("response_type", "code");
    auth.searchParams.set("access_type", "offline");
    auth.searchParams.set("prompt", "consent");
    auth.searchParams.set("include_granted_scopes", "true");
  }
  return json({ ok: true, authorize_url: auth.toString() });
}

async function exchangeCode(env, def, code, verifier, redirectUri) {
  const creds = clientCreds(env, def);
  const form = new URLSearchParams({
    client_id: creds.id,
    client_secret: creds.secret,
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  });
  if (def.kind !== "github") form.set("grant_type", "authorization_code");
  const response = await fetch(def.kind === "github" ? GITHUB_TOKEN_URL : GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form,
  });
  const tokens = await response.json().catch(() => ({}));
  return response.ok && tokens.access_token && !tokens.error ? tokens : null;
}

async function fetchProfile(def, accessToken) {
  if (def.kind === "github") {
    const response = await fetch(GITHUB_USER_URL, {
      headers: {
        authorization: "Bearer " + accessToken,
        accept: "application/vnd.github+json",
        "user-agent": "agentsam-local-studio",
      },
    });
    const profile = await response.json().catch(() => ({}));
    const login = clean(profile.login);
    if (!response.ok || !login) return null;
    return { identifier: login, display: clean(profile.name) || login, email: clean(profile.email).toLowerCase(), githubAccountId:profile.id || null };
  }
  const response = await fetch(GOOGLE_USERINFO_URL, { headers: { authorization: "Bearer " + accessToken } });
  const profile = await response.json().catch(() => ({}));
  const email = clean(profile.email).toLowerCase();
  if (!response.ok || !email) return null;
  return { identifier: email, display: email, email };
}

async function persistConnectorGrant(env, userId, def, tokens, profile, requestedScopes = []) {
  const material = vaultMaterial(env);
  if (!material) throw new Error("vault_required");
  const account = clean(profile?.identifier);
  if (!account) throw new Error("oauth_account_identifier_missing");
  const clientId = clientCreds(env, def).id;
  const aad = oauthAad(def.provider, userId, account);
  const tokenColumns = await oauthTokenColumns(env);
  const hasOwnerColumns = tokenColumns.has("oauth_owner") && tokenColumns.has("oauth_client_id");
  const existing = def.kind === "google"
    ? await findGoogleGrant(env, userId, def, account)
    : await env.DB.prepare(
      "SELECT refresh_token_encrypted,access_token_encrypted,metadata_json" +
        (hasOwnerColumns ? ",oauth_owner,oauth_client_id" : "") +
        " FROM user_oauth_tokens WHERE account_id=? AND LOWER(provider)=? AND account_identifier=? " +
        (hasOwnerColumns ? "AND oauth_owner='local-studio' " : "") + "LIMIT 1"
    ).bind(userId, def.provider, account).first();
  const existingIsLocalStudio = isLocalStudioProviderGrant(existing, env, def);
  if (existing && !existingIsLocalStudio) throw new Error("oauth_token_owner_conflict");
  // Preserve the key of an already verified grant on reconnect. A fresh
  // connection always writes into the Local Studio namespace.
  const storageProvider = clean(existing?.provider) || grantStorageProvider(def);

  // Never adopt an unowned legacy refresh token. A fresh Google consent must
  // return one; only an existing grant for this exact Local Studio client can
  // supply a missing refresh token during a normal reconnect.
  const refreshToken = clean(tokens.refresh_token) ||
    (def.kind !== "github" && existingIsLocalStudio
      ? await readStoredOauthToken(material, existing, "refresh", aad)
      : "");
  if (def.kind !== "github" && !refreshToken) {
    throw new Error("oauth_refresh_token_missing");
  }

  const accessToken = clean(tokens.access_token);
  if (!accessToken) throw new Error("oauth_access_token_missing");
  const accessEnc = await sealOauthToken(material, accessToken, aad);
  const refreshEnc = refreshToken ? await sealOauthToken(material, refreshToken, aad) : null;
  const tokenScopes = clean(tokens.scope).replace(/,/g, " ");
  const catalogDefaults = requestedScopes.length
    ? requestedScopes
    : (await loadRegisteredOAuthPermissions(env, def.provider)).defaults;
  const scopes = def.kind === "github" ? "" : (tokenScopes || catalogDefaults.join(" "));
  const now = Math.floor(Date.now() / 1000);
  const expiresAt = tokens.expires_in ? now + Math.max(60, Number(tokens.expires_in)) : null;
  const metadata = JSON.stringify({
    status: "connected", product: "local-studio", provider: def.provider,
    oauth_owner: "local-studio", oauth_client_id: clientId,
    email: profile.email || null, display: profile.display,
    ...(def.kind === "github" ? { github_account_id: profile.githubAccountId || null } : {}),
    scope_provenance: def.kind === "github" ? "github_installation_permissions"
      : (tokenScopes ? "token_response" : "request_equivalence"),
  });

  const insertColumns = [
    "account_id",
    ...(hasOwnerColumns ? ["oauth_owner", "oauth_client_id"] : []),
    "provider", "account_identifier", "access_token_encrypted", "refresh_token_encrypted",
    "scopes", "expires_at", "metadata_json", "is_active", "created_at", "updated_at",
    "revoked_at", "refresh_failure_count",
  ];
  const insertValues = [
    userId,
    ...(hasOwnerColumns ? ["local-studio", clientId] : []),
    storageProvider, account, accessEnc, refreshEnc, scopes, expiresAt, metadata, 1, now, now, null, 0,
  ];
  const conflictTarget = hasOwnerColumns
    ? "account_id, oauth_owner, provider, account_identifier"
    : "account_id, provider, account_identifier";
  const stored = await env.DB.prepare(
    "INSERT INTO user_oauth_tokens (" + insertColumns.join(", ") + ") " +
    "VALUES (" + insertColumns.map(() => "?").join(", ") + ") " +
    "ON CONFLICT(" + conflictTarget + ") DO UPDATE SET " +
      (hasOwnerColumns ? "oauth_client_id = excluded.oauth_client_id, " : "") +
      "access_token_encrypted = excluded.access_token_encrypted, " +
      "refresh_token_encrypted = excluded.refresh_token_encrypted, " +
      "scopes = excluded.scopes, expires_at = excluded.expires_at, " +
      "metadata_json = excluded.metadata_json, is_active = 1, " +
      "revoked_at = NULL, refresh_failure_count = 0, last_refresh_error_code = NULL, updated_at = excluded.updated_at " +
      "WHERE " + GRANT_OWNER_SQL + "='local-studio' AND " + GRANT_CLIENT_SQL + " = ?"
  ).bind(...insertValues, clientId).run();
  if (stored?.meta?.changes === 0) throw new Error("oauth_token_owner_conflict");

  // Installation row is a non-fatal projection: connection state is also derived from the token row.
  try {
    const plugin = await env.DB.prepare(
      "SELECT id FROM agentsam_plugins WHERE provider_key = ? AND plugin_kind = 'oauth' LIMIT 1"
    ).bind(def.provider).first();
    if (plugin?.id) {
      await env.DB.prepare(
        "INSERT INTO agentsam_plugin_installations (account_id, plugin_id, instance_key, enabled, setup_status, secret_ref, " +
          "health_status, last_health_at, last_healthy_at, consecutive_failures, last_error_code, created_at, updated_at) " +
        "VALUES (?, ?, ?, 1, 'connected', ?, 'unknown', NULL, NULL, 0, NULL, ?, ?) " +
        "ON CONFLICT(account_id, plugin_id, instance_key) DO UPDATE SET " +
          (def.kind === "github" ? "enabled = 1, " : "") +
          "setup_status = 'connected', secret_ref = excluded.secret_ref, health_status = 'unknown', " +
          "last_health_at = NULL, last_healthy_at = NULL, " +
          "consecutive_failures = 0, last_error_code = NULL, updated_at = excluded.updated_at"
      ).bind(
        userId, plugin.id, account, "oauth:" + def.provider + ":" + account, now, now
      ).run();
    }
  } catch {
    // Non-fatal: the plugin list falls back to token-row state.
  }
}

async function completedConnectorReturn(env, state, def, origin) {
  const hash = createHash("sha256").update(state).digest("hex");
  const row = await env.DB.prepare(
    "SELECT user_id, redirect_after, consumed_at, expires_at FROM oauth_state_nonces " +
    "WHERE state_hash = ? AND provider = ? LIMIT 1"
  ).bind(hash, stateProvider(def)).first();
  const now = Math.floor(Date.now() / 1000);
  if (!row?.user_id || !row.consumed_at || Number(row.expires_at) <= now ||
      now - Number(row.consumed_at) > 600) return null;
  const grant = await env.DB.prepare(
    "SELECT 1 AS granted FROM user_oauth_tokens " +
    "WHERE account_id = ? AND LOWER(provider) IN (?,?) AND is_active = 1 " +
    "AND (revoked_at IS NULL OR revoked_at = 0) AND updated_at >= ? " +
    "AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_owner') END = 'local-studio' " +
    "AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_client_id') END = ? LIMIT 1"
  ).bind(row.user_id, def.provider, grantStorageProvider(def), row.consumed_at, clientCreds(env, def).id).first();
  if (!grant?.granted) return null;
  const target = new URL(safeReturnTo(row.redirect_after), origin);
  if (target.origin !== origin) return null;
  target.searchParams.set("provider", def.provider);
  target.searchParams.set("result", "connected");
  return Response.redirect(target.toString(), 302);
}

export async function completeConnectorOAuth(request, env) {
  const def = connectorForCallback(request);
  if (!def) return new Response("Unknown connector callback.", { status: 400 });
  const url = new URL(request.url);
  const state = clean(url.searchParams.get("state"));
  const code = clean(url.searchParams.get("code"));
  if (!state || !code || clean(url.searchParams.get("error"))) {
    return new Response(def.label + " authorization failed.", { status: 400 });
  }
  const pending = await consumeOauthState(env, state, stateProvider(def));
  if (!pending) {
    const completed = await completedConnectorReturn(env, state, def, url.origin).catch(() => null);
    if (completed) return completed;
    return new Response(def.label + " authorization expired. Return to AgentSam and retry.", { status: 400 });
  }
  if (pending.metadata?.oauth_owner !== "local-studio" ||
      pending.metadata?.oauth_client_id !== clientCreds(env, def).id) {
    return new Response(def.label + " OAuth client configuration changed. Reconnect from AgentSam.", { status: 409 });
  }
  const tokens = await exchangeCode(env, def, code, pending.code_verifier, url.origin + callbackPath(def));
  if (!tokens) return new Response(def.label + " token exchange failed.", { status: 502 });
  const profile = await fetchProfile(def, tokens.access_token);
  if (!profile) return new Response(def.label + " account unavailable.", { status: 502 });
  if (def.kind === "github" && pending.metadata?.selected_account && pending.metadata.selected_account.toLowerCase() !== profile.identifier.toLowerCase()) return new Response("GitHub account does not match the selected connection. Reconnect using the correct account.", {status:409});

  const requestedScopes = Array.isArray(pending.metadata?.requested_scopes)
    ? pending.metadata.requested_scopes
    : (await loadRegisteredOAuthPermissions(env, def.provider)).defaults;
  try {
    await persistConnectorGrant(env, clean(pending.user_id), def, tokens, profile, requestedScopes);
  } catch (error) {
    if (error?.message === "oauth_token_owner_conflict") {
      return new Response("This provider account is already owned by a different OAuth application. The existing connection was not overwritten.", { status: 409 });
    }
    if (error?.message === "oauth_refresh_token_missing") {
      return new Response("Google did not return a refresh token for Local Studio. Retry the connection and approve offline access; existing credentials were not reused.", { status: 409 });
    }
    throw error;
  }
  const target = new URL(safeReturnTo(pending.return_to), url.origin);
  target.searchParams.set("provider", def.provider);
  target.searchParams.set("result", "connected");
  return Response.redirect(target.toString(), 302);
}

export async function disconnectConnector(env, userId, connectionId) {
  const { provider, accountIdentifier } = connectionIdParts(connectionId);
  const def = connectorProvider(provider);
  if (!def || !accountIdentifier) throw new Error("connection_required");
  const clientId = clientCreds(env, def).id;
  if (!clientId) throw new Error("oauth_connection_owner_mismatch");
  const tokenColumns = await oauthTokenColumns(env);
  const hasOwnerColumns = tokenColumns.has("oauth_owner") && tokenColumns.has("oauth_client_id");
  const now = Math.floor(Date.now() / 1000);
  const result = await env.DB.prepare(
    "UPDATE user_oauth_tokens SET is_active = 0, revoked_at = ?, " +
      "access_token_encrypted = NULL, refresh_token_encrypted = NULL, updated_at = ? " +
      "WHERE account_id=? AND LOWER(provider) IN (?,?) AND account_identifier=? " +
      "AND " + GRANT_OWNER_SQL + "='local-studio' AND " + GRANT_CLIENT_SQL + " = ?"
  ).bind(now, now, userId, def.provider, grantStorageProvider(def), accountIdentifier, clientId).run();
  if (result?.meta?.changes === 0) throw new Error("oauth_connection_owner_mismatch");
  try {
    await env.DB.prepare(
      "UPDATE agentsam_plugin_installations SET setup_status = 'unconfigured', health_status = 'unknown', updated_at = ? " +
        "WHERE account_id = ? AND secret_ref = ?"
    ).bind(now, userId, "oauth:" + def.provider + ":" + accountIdentifier).run();
  } catch {
    // Non-fatal projection.
  }
  return { ok: true, provider: def.provider };
}

async function markGoogleGrantReconnectRequired(env, userId, def, accountIdentifier, row, code) {
  const columns = await oauthTokenColumns(env);
  const hasOwnerColumns = columns.has("oauth_owner") && columns.has("oauth_client_id");
  const ownerFilter = googleGrantOwnerPredicate(hasOwnerColumns);
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    "UPDATE user_oauth_tokens SET is_active=0, last_refresh_error_code=?, " +
      "refresh_failure_count=COALESCE(refresh_failure_count,0)+1, updated_at=? " +
      "WHERE account_id=? AND LOWER(provider)=? AND account_identifier=? AND " + ownerFilter
  ).bind(code, now, userId, clean(row?.provider || grantStorageProvider(def)), accountIdentifier,
    clientCreds(env, def).id).run();
}

/**
 * Server-only, account-scoped Google OAuth access for IDE providers.
 * Consumes the existing encrypted user_oauth_tokens SSOT. Never sends a token
 * to the browser, falls back to another Google grant, or guesses an account.
 */
export async function resolveConnectorAccess(env, userId, provider, accountIdentifier, options = {}) {
  const def = connectorProvider(provider);
  if (!def || def.kind !== "google" || !clean(userId) || !clean(accountIdentifier)) {
    return { ok: false, code: "oauth_account_selection_required" };
  }
  let row;
  try {
    row = await findGoogleGrant(env, userId, def, accountIdentifier);
  } catch {
    return { ok: false, code: "oauth_storage_unavailable" };
  }
  if (!row) {
    const inactive = await findGoogleGrant(env, userId, def, accountIdentifier, { includeInactive: true }).catch(() => null);
    return { ok: false, code: inactive ? "oauth_reconnect_required" : "oauth_not_connected" };
  }
  if (!isLocalStudioProviderGrant(row, env, def)) return { ok: false, code: "oauth_reconnect_required" };
  const granted = clean(row.scopes).split(/[,\s]+/).filter(Boolean);
  const catalog = await loadRegisteredOAuthPermissions(env, def.provider);
  const allowed = Array.isArray(options.requiredScopes) && options.requiredScopes.length
    ? options.requiredScopes
    : catalog.required;
  if (!allowed.some(scope => granted.includes(scope))) {
    return { ok: false, code: "oauth_insufficient_scope", grantedScopes: granted };
  }
  const vault = vaultMaterial(env);
  if (!vault) return { ok: false, code: "oauth_vault_unavailable" };
  const aad = oauthAad(def.provider, userId, accountIdentifier);
  const expires = Number(row.expires_at || 0);
  const now = Math.floor(Date.now() / 1000);
  if (!expires || expires > now + 90) {
    const access = await readStoredOauthToken(vault, row, "access", aad);
    if (access) return { ok: true, accessToken: access, grantedScopes: granted };
  }
  const refreshToken = await readStoredOauthToken(vault, row, "refresh", aad);
  if (!refreshToken) {
    await markGoogleGrantReconnectRequired(env, userId, def, accountIdentifier, row, "GOOGLE_REFRESH_TOKEN_MISSING");
    return { ok: false, code: "oauth_reconnect_required" };
  }
  if (!clean(env.GOOGLE_CLIENT_ID) || !clean(env.GOOGLE_CLIENT_SECRET)) {
    return { ok: false, code: "oauth_client_not_configured" };
  }
  let result;
  try {
    const res = await (options.fetchImpl || fetch)(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: clean(env.GOOGLE_CLIENT_ID),
        client_secret: clean(env.GOOGLE_CLIENT_SECRET),
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.access_token) {
      if (data.error === "invalid_grant" || data.error === "unauthorized_client") {
        await markGoogleGrantReconnectRequired(env, userId, def, accountIdentifier, row, "GOOGLE_REFRESH_TOKEN_REVOKED");
        return { ok: false, code: "oauth_reconnect_required" };
      }
      return { ok: false, code: "oauth_refresh_unavailable" };
    }
    result = data;
  } catch {
    return { ok: false, code: "oauth_refresh_unavailable" };
  }
  const accessEncrypted = await sealOauthToken(vault, clean(result.access_token), aad);
  const nextExpiry = now + Math.max(60, Number(result.expires_in || 3600));
  const tokenColumns = await oauthTokenColumns(env);
  const ownerFilter = googleGrantOwnerPredicate(tokenColumns.has("oauth_owner") && tokenColumns.has("oauth_client_id"));
  await env.DB.prepare(
    "UPDATE user_oauth_tokens SET access_token_encrypted=?, expires_at=?, updated_at=?, " +
    "last_refresh_at=?, last_refresh_error_code=NULL, refresh_failure_count=0 " +
    "WHERE account_id=? AND LOWER(provider)=? AND account_identifier=? AND COALESCE(is_active,1)=1 AND " + ownerFilter
  ).bind(accessEncrypted, nextExpiry, now, now, userId, row.provider || def.provider, accountIdentifier, clientCreds(env, def).id).run();
  return { ok: true, accessToken: clean(result.access_token), grantedScopes: granted };
}

/**
 * GitHub App user access tokens are permission-scoped by installation/account,
 * not OAuth repo scopes. Refresh encrypted expiring grants on demand.
 */
export function isStudioGithubGrant(row, clientId) {
  let meta;
  try { meta=JSON.parse(row?.metadata_json||"{}"); } catch { return false; }
  return meta.scope_provenance==="github_installation_permissions" &&
    meta.oauth_owner==="local-studio" &&
    Boolean(clientId) && (meta.oauth_client_id===clientId || meta.oauth_client_id==="legacy-local-studio");
}

export async function resolveGithubConnectorAccess(env, userId, account, options={}) {
  if(!clean(userId)||!clean(account))return {ok:false,code:"github_account_selection_required"};
  const creds=clientCreds(env,connectorProvider("github"));
  const read=()=>env.DB.prepare(
    "SELECT access_token_encrypted, refresh_token_encrypted, expires_at, scopes, metadata_json, last_refresh_at " +
    "FROM user_oauth_tokens WHERE account_id=? AND LOWER(provider)='github' AND account_identifier=? " +
    "AND COALESCE(is_active,1)=1 AND (revoked_at IS NULL OR revoked_at=0) " +
    "AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_owner') END='local-studio' " +
    "AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_client_id') END = ? LIMIT 1"
  ).bind(userId,account,creds.id).first();
  let row;
  try { row=await read(); } catch {return {ok:false,code:"github_oauth_storage_unavailable"};}
  if(!row)return {ok:false,code:"github_oauth_required"};
  if(!isStudioGithubGrant(row,creds.id))return {ok:false,code:"github_oauth_reconnect_required"};
  const material=vaultMaterial(env);
  if(!material)return {ok:false,code:"github_oauth_vault_unavailable"};
  const aad=oauthAad("github",userId,account);
  const now=Math.floor(Date.now()/1000);
  const expires=Number(row.expires_at||0);
  const current=async value=>{
    if(!value||!isStudioGithubGrant(value,creds.id))return null;
    const exp=Number(value.expires_at||0);
    if(exp&&exp<=Math.floor(Date.now()/1000)+90)return null;
    return await readStoredOauthToken(material,value,"access",aad);
  };
  if(!expires||expires>now+90){
    const token=await current(row);
    return token?{ok:true,accessToken:token}:{ok:false,code:"github_oauth_reconnect_required"};
  }
  const refresh=await readStoredOauthToken(material,row,"refresh",aad);
  if(!refresh||!creds.id||!creds.secret)return {ok:false,code:"github_oauth_reconnect_required"};
  // GitHub rotates refresh tokens. Acquire an atomic short lease in the existing
  // refresh timestamp column before any provider request; competing readers must
  // not submit the same refresh token. Compare the old sealed value on every write.
  const where=" WHERE account_id=? AND LOWER(provider)='github' AND account_identifier=? AND refresh_token_encrypted=? AND expires_at=? AND COALESCE(is_active,1)=1 AND (revoked_at IS NULL OR revoked_at=0) AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_owner') END='local-studio' AND CASE WHEN json_valid(metadata_json) THEN json_extract(metadata_json, '$.oauth_client_id') END = ?";
  const key=[userId,account,row.refresh_token_encrypted,row.expires_at,creds.id];
  try {
    const lock=await env.DB.prepare("UPDATE user_oauth_tokens SET last_refresh_at=?"+where+" AND (last_refresh_at IS NULL OR last_refresh_at<=?)").bind(now,...key,now-45).run();
    if(lock?.meta?.changes!==1){
      const token=await current(await read());
      return token?{ok:true,accessToken:token}:{ok:false,code:"github_oauth_refresh_concurrent_retry"};
    }
  } catch {return {ok:false,code:"github_oauth_refresh_storage_failed"};}
  const fail=async(code,inactive=false)=>{
    try {
      const updated=await env.DB.prepare("UPDATE user_oauth_tokens SET last_refresh_error_code=?,refresh_failure_count=COALESCE(refresh_failure_count,0)+1,updated_at=?"+(inactive?",is_active=0":"")+where+" AND last_refresh_at=?").bind(code,now,...key,now).run();
      if(updated?.meta?.changes===0){const token=await current(await read());if(token)return {ok:true,accessToken:token};}
    }catch{}
    return {ok:false,code};
  };
  let data;
  try {
    const response=await (options.fetchImpl||fetch)(GITHUB_TOKEN_URL,{
      method:"POST",headers:{"content-type":"application/x-www-form-urlencoded",accept:"application/json"},
      redirect:"error",signal:AbortSignal.timeout(12000),
      body:new URLSearchParams({client_id:creds.id,client_secret:creds.secret,grant_type:"refresh_token",refresh_token:refresh}),
    });
    data=await response.json().catch(()=>({}));
    if(["bad_refresh_token","expired_token","invalid_grant"].includes(data.error))return fail("github_oauth_reconnect_required",true);
    if(!response.ok||!clean(data.access_token)||!clean(data.refresh_token)||data.error)return fail("github_oauth_refresh_unavailable");
  }catch{return fail("github_oauth_refresh_unavailable");}
  try {
    const accessEnc=await sealOauthToken(material,clean(data.access_token),aad);
    const refreshEnc=await sealOauthToken(material,clean(data.refresh_token),aad);
    const lifetime=Number(data.expires_in);
    if(!Number.isFinite(lifetime)||lifetime<=90)return fail("github_oauth_refresh_unavailable");
    const newExpiry=now+Math.floor(lifetime);
    const updated=await env.DB.prepare(
      "UPDATE user_oauth_tokens SET access_token_encrypted=?,refresh_token_encrypted=?,expires_at=?,updated_at=?,last_refresh_error_code=NULL,refresh_failure_count=0"+where+" AND last_refresh_at=?"
    ).bind(accessEnc,refreshEnc,newExpiry,now,...key,now).run();
    if(updated?.meta?.changes!==1){const token=await current(await read());return token?{ok:true,accessToken:token}:{ok:false,code:"github_oauth_refresh_concurrent_retry"};}
  }catch{return {ok:false,code:"github_oauth_refresh_storage_failed"};}
  return {ok:true,accessToken:clean(data.access_token)};
}

/** Only the Studio OAuth owner performs a provider refresh. This internal
 * operation returns status, never the GitHub token or any OAuth client secret. */
export async function refreshStudioGithubGrant(request,env) {
  if(request.method!=="POST")return json({ok:false,error:"method_not_allowed"},405);
  const body=await request.json().catch(()=>null);
  const userId=clean(body?.account_id),account=clean(body?.account_identifier);
  if(!/^au_[a-zA-Z0-9_-]+$/.test(userId)||!/^[a-zA-Z0-9-]{1,39}$/.test(account))return json({ok:false,error:"github_connection_required"},400);
  const result=await resolveGithubConnectorAccess(env,userId,account);
  return result.ok?json({ok:true}):json({ok:false,error:result.code},result.code==="github_oauth_refresh_concurrent_retry"?409:503);
}

export async function connectorStatus(env, userId, key) {
  const def = connectorProvider(key);
  if (!def) return [];
  try {
    const storageProvider = grantStorageProvider(def);
    const result = await env.DB.prepare(
      "SELECT account_identifier, json_extract(metadata_json, '$.display') AS account_display, scopes, metadata_json " +
        "FROM user_oauth_tokens WHERE account_id=? AND LOWER(provider) IN (?,?) " +
        "AND COALESCE(is_active,1)=1 AND (revoked_at IS NULL OR revoked_at=0) " +
        "AND " + GRANT_OWNER_SQL + "='local-studio' AND " + GRANT_CLIENT_SQL + " = ? " +
        "ORDER BY account_identifier COLLATE NOCASE, LOWER(provider)=? DESC"
    ).bind(userId, def.provider, storageProvider, clientCreds(env, def).id, storageProvider).all();
    const connections = new Map();
    for (const row of result?.results || []) {
      if (!isLocalStudioProviderGrant(row, env, def)) continue;
      if (def.kind === "github" && !isStudioGithubGrant(row, clientCreds(env, def).id)) continue;
      const account = clean(row.account_identifier);
      if (!account || connections.has(account)) continue;
      connections.set(account, {
        id: def.provider + ":" + account,
        provider: def.provider,
        label: def.label,
        status: "connected",
        accountLabel: clean(row.account_display || account),
        accountIdentifier: account,
      });
    }
    return [...connections.values()];
  } catch {
    return [];
  }
}

/**
 * A GitHub connection becomes useful only when its stored, account-bound grant
 * can perform a real GitHub read. Tokens stay on the Worker; never return them
 * to Desktop, browser JavaScript or the plugin registry response.
 */
export async function listGitHubConnectionRepositories(request, env, userId, fetcher = fetch) {
  if (request.method !== "GET") return json({ ok:false, error:"method_not_allowed" }, 405);
  const connectionId = new URL(request.url).searchParams.get("connection_id") || "";
  const { provider, accountIdentifier } = connectionIdParts(connectionId);
  if (provider !== "github" || !/^[a-zA-Z0-9-]{1,39}$/.test(accountIdentifier)) {
    return json({ ok:false, error:"github_connection_required" }, 400);
  }
  if (!env.DB?.prepare) return json({ ok:false, error:"database_unavailable" }, 503);
  const material = vaultMaterial(env);
  if (!material) return json({ ok:false, error:"vault_required" }, 503);

  // Use the same actor/account-bound resolver as other GitHub operations.
  // It refreshes an expiring GitHub App user token rather than serving stale
  // credentials, and keeps all secret material on the Worker.
  const grant = await resolveGithubConnectorAccess(env,userId,accountIdentifier,{fetchImpl:fetcher});
  if(!grant.ok) {
    const code=grant.code;
    const status=code==="github_oauth_required"?404
      :code==="github_oauth_vault_unavailable"||code==="github_oauth_storage_unavailable"?503
      :code==="github_oauth_refresh_unavailable"||code==="github_oauth_refresh_storage_failed"?502
      :code==="github_oauth_refresh_concurrent_retry"?409
      :401;
    return json({ok:false,error:code},status);
  }
  const token=grant.accessToken;
  let response;
  try {
    response = await fetcher(
      "https://api.github.com/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member", {
        headers:{
          authorization:"Bearer " + token,
          accept:"application/vnd.github+json",
          "x-github-api-version":"2022-11-28",
          "user-agent":"agentsam-local-studio",
        },
        redirect:"error",
        signal:AbortSignal.timeout(12000),
      });
  } catch (error) {
    // Never forward fetch exception messages: they may include credentials or
    // upstream URLs. A bounded failure kind is sufficient for diagnostics.
    const name=typeof error?.name==="string"?error.name:"";
    const reason=name==="TimeoutError"||name==="AbortError"?"timeout":"transport";
    return json({ ok:false, error:"github_repositories_unreachable", reason }, 502);
  }
  if (response.status === 401 || response.status === 403) {
    return json({ ok:false, error:"github_repository_access_denied", providerStatus:response.status }, 403);
  }
  if (!response.ok) return json({ ok:false, error:"github_repository_list_failed", providerStatus:response.status }, 502);
  const data = await response.json().catch(()=>null);
  if (!Array.isArray(data)) return json({ ok:false, error:"github_repository_response_invalid" }, 502);
  const repositories = data.slice(0,100).filter(repo=>
    repo && typeof repo.full_name==="string" && /^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo.full_name)
  ).map(repo=>({
    id:String(repo.id || repo.full_name),
    fullName:repo.full_name,
    description:typeof repo.description==="string" ? repo.description.slice(0,280) : "",
    private:repo.private===true,
    defaultBranch:typeof repo.default_branch==="string" ? repo.default_branch : "",
    updatedAt:typeof repo.updated_at==="string" ? repo.updated_at : "",
    htmlUrl:"https://github.com/"+repo.full_name,
    permissions:{
      pull:repo.permissions?.pull===true,
      push:repo.permissions?.push===true,
      admin:repo.permissions?.admin===true,
    },
  }));
  return json({ ok:true, account:accountIdentifier, repositories, limitedTo:100, hasMore:data.length===100 });
}

export function isConnectorWorkRequest(pathname) {
  return pathname === "/api/work/github/repos" ||
    /^\/api\/work\/connect\/(google_drive|google_calendar|google_cloud|github)\/(start|status|disconnect)$/.test(pathname) ||
    /^\/api\/work\/connect\/plugins\/plg_[a-f0-9]{8,}\/(start|status|disconnect)$/i.test(pathname);
}

export async function handleConnectorWorkRequest(request, env, userId) {
  const url = new URL(request.url);
  if (url.pathname === "/api/work/github/repos") return listGitHubConnectionRepositories(request,env,userId);
  const pluginRoute = /^\/api\/work\/connect\/plugins\/(plg_[a-f0-9]{8,})\/(start|status|disconnect)$/i.exec(url.pathname);
  if (pluginRoute) {
    const [,pluginId,action] = pluginRoute;
    const plugin=await resolveRegisteredOAuthPlugin(env,pluginId);
    if (!plugin) return json({ok:false,error:'oauth_plugin_unavailable'},404);
    if (action==='start' && request.method==='POST') {
      // Native Google/GitHub flows reuse the proven PKCE/token persistence path,
      // even if the plugin record's legacy URL targets another host.
      if (connectorProvider(plugin.provider)) {
        return beginConnectorOAuth(request,env,userId,plugin.provider);
      }
      if (plugin.provider==='google_gmail') return beginGmailOAuth(request,env,userId);
      const body=await request.json().catch(()=>({}));
      const connectUrl=registeredOAuthEntryUrl(plugin,url.origin,body.return_to || body.returnTo,body);
      if (!connectUrl) return json({ok:false,error:'oauth_plugin_connection_handler_missing'},409);
      return json({ok:true,plugin_id:plugin.id,provider:plugin.provider,authorize_url:connectUrl});
    }
    if (action==='status' && request.method==='GET') {
      if (connectorProvider(plugin.provider)) {
        return json({ok:true,plugin_id:plugin.id,provider:plugin.provider,connections:await connectorStatus(env,userId,plugin.provider)});
      }
      const {results}=await env.DB.prepare(
        "SELECT account_identifier,scopes FROM user_oauth_tokens WHERE account_id=? AND provider=? " +
        "AND is_active=1 AND revoked_at IS NULL ORDER BY updated_at DESC"
      ).bind(userId,plugin.provider).all();
      return json({ok:true,plugin_id:plugin.id,provider:plugin.provider,
        connections:(results||[]).map(row=>({accountIdentifier:row.account_identifier,
          grantedScopes:clean(row.scopes).split(/\s+/).filter(Boolean)}))});
    }
    if (action==='disconnect' && request.method==='POST') {
      const body=await request.json().catch(()=>({}));
      const requested=connectionIdParts(body.connection_id || body.connectionId || '');
      if(requested.provider !== plugin.provider || !requested.accountIdentifier)
        return json({ok:false,error:'oauth_plugin_connection_mismatch'},400);
      // Each provider owns token revocation; the broker only checks plugin
      // identity and forwards the user's selected account.
      if (plugin.provider==='google_gmail') {
        return json(await disconnectGmail(env,userId,requested.accountIdentifier));
      }
      if (!connectorProvider(plugin.provider)) {
        return json({ok:false,error:'use_provider_owned_disconnect',provider:plugin.provider},409);
      }
      return json(await disconnectConnector(env,userId,body.connection_id || body.connectionId));
    }
    return json({ok:false,error:'method_not_allowed'},405);
  }
  const match = url.pathname.match(/^\/api\/work\/connect\/([a-z_]+)\/(start|status|disconnect)$/);
  if (!match) return json({ ok: false, error: "not_found" }, 404);
  const [, key, action] = match;
  if (action === "start" && request.method === "POST") return beginConnectorOAuth(request, env, userId, key);
  if (action === "status" && request.method === "GET") {
    return json({ ok: true, connections: await connectorStatus(env, userId, key) });
  }
  if (action === "disconnect" && request.method === "POST") {
    const body = await request.json().catch(() => ({}));
    try {
      return json(await disconnectConnector(env, userId, body.connection_id || body.connectionId));
    } catch (error) {
      return json({ ok: false, error: String(error?.message || error) }, 400);
    }
  }
  return json({ ok: false, error: "method_not_allowed" }, 405);
}
