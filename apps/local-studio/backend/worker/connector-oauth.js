import { createHash, randomBytes } from "node:crypto";
import {
  beginGmailOAuth,
  disconnectGmail,
  listGmailConnections,
  b64url,
  clean,
  safeReturnTo,
  vaultMaterial,
} from "./gmail-service.js";
import {
  consumePluginOAuthState,
  ensurePluginOAuthInstallation,
  getPluginOAuthCredentials,
  getPluginOAuthGrantByProviderAccount,
  isLegacyPluginOAuthGrant,
  listPluginOAuthGrants,
  markPluginOAuthGrantRefreshFailure,
  markPluginOAuthGrantRefreshSuccess,
  revokePluginOAuthGrant,
  savePluginOAuthGrant,
  savePluginOAuthState,
  updatePluginOAuthGrantCredentials,
  withPluginOAuthRefreshLease,
} from "./plugin-oauth-store.js";
import { getGitHubAppInfo, listGitHubAppRepositories, syncGitHubAppInstallations } from "./github-app-service.js";

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const GITHUB_AUTH_URL = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_URL = "https://github.com/login/oauth/access_token";
const GITHUB_USER_URL = "https://api.github.com/user";

/**
 * Provider table for non-mail OAuth plugins. Gmail has a mail API adapter but
 * shares this same AgentSam plugin installation and grant lifecycle.
 */
export const CONNECTOR_PROVIDERS = Object.freeze({
  google_drive: {
    provider: "google_drive",
    label: "Google Drive",
    kind: "google",
    statePrefix: "gdrive_",
    pluginKey: "google-drive",
    resourceUrl: "https://www.googleapis.com/",
    issuerUrl: "https://accounts.google.com",
  },
  google_calendar: {
    provider: "google_calendar",
    label: "Google Calendar",
    kind: "google",
    statePrefix: "gcal_",
    pluginKey: "google-calendar",
    resourceUrl: "https://www.googleapis.com/",
    issuerUrl: "https://accounts.google.com",
  },
  google_cloud: {
    provider: "google_cloud",
    label: "Google Cloud",
    kind: "google",
    statePrefix: "gcp_",
    pluginKey: "google-cloud",
    resourceUrl: "https://www.googleapis.com/",
    issuerUrl: "https://accounts.google.com",
  },
  github: {
    provider: "github",
    label: "GitHub",
    kind: "github",
    statePrefix: "ghub_",
    pluginKey: "github",
    resourceUrl: "https://api.github.com/",
    issuerUrl: "https://github.com",
  },
});

function connectionIdParts(value) {
  const raw = clean(value);
  const separator = raw.indexOf(':');
  if (separator < 1) return { provider: '', accountIdentifier: raw };
  return {
    provider: raw.slice(0, separator).trim().toLowerCase(),
    accountIdentifier: raw.slice(separator + 1).trim(),
  };
}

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
 * icon or a hardcoded installation ID. The plugin owns the connection grant.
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



function callbackPath(def) {
  return def.kind === "github" ? "/api/oauth/github/callback" : "/api/oauth/google/callback";
}

export function connectorForCallback(request) {
  const url = new URL(request.url);
  const state = clean(url.searchParams.get("state"));
  if (url.pathname === "/api/oauth/github/callback") {
    return state.startsWith(CONNECTOR_PROVIDERS.github.statePrefix) ? CONNECTOR_PROVIDERS.github : null;
  }
  if (url.pathname !== "/api/oauth/google/callback") return null;
  return Object.values(CONNECTOR_PROVIDERS).find(def =>
    def.kind === "google" && state.startsWith(def.statePrefix),
  ) || null;
}

const GITHUB_INSTALL_STATE_PREFIX = "ghub_install_";
const GITHUB_PLUGIN_RETURN = "/admin/settings/customize?view=plugins&plugin=github";

function isUnboundGitHubInstallationReturn(request) {
  const url = new URL(request.url);
  // GitHub's automatic authorization-on-install may return just a code, without
  // our PKCE state. Never redeem it or accept installation_id as authority.
  return request.method === "GET" && url.pathname === callbackPath(CONNECTOR_PROVIDERS.github)
    && !clean(url.searchParams.get("state"))
    && ["installation_id", "setup_action", "code"].some(key => url.searchParams.has(key));
}

function githubInstallationReturn(request) {
  const target = new URL(GITHUB_PLUGIN_RETURN, request.url);
  target.searchParams.set("github_app_status", "installation_return");
  return new Response(null, { status: 302, headers: {
    location: target.href, "cache-control": "no-store", "referrer-policy": "no-referrer",
  } });
}

export function isConnectorOAuthCallbackRequest(request) {
  return Boolean(connectorForCallback(request)) || isUnboundGitHubInstallationReturn(request);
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

async function findGoogleGrant(env, userId, def, account, options = {}) {
  const row = await getPluginOAuthGrantByProviderAccount(
    env,userId,def.provider,account,{
      includeRevoked:options.includeInactive===true,
      pluginKey:def.pluginKey,
      clientId:clientCreds(env,def).id,
    },
  );
  return isLocalStudioProviderGrant(row,env,def) ? row : null;
}

export function isLocalStudioProviderGrant(row, env, def) {
  const metadata = grantMetadata(row);
  return Boolean(row)
    && row.grant_kind === "provider"
    && row.plugin_key === def.pluginKey
    && row.provider_key === def.provider
    && Boolean(clean(clientCreds(env,def).id))
    && clean(row.client_id) === clean(clientCreds(env,def).id);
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
  // GitHub App installation permissions are configured and accepted on
  // GitHub. This separate user-identity handshake does not request or infer
  // those repository permissions from OAuth scopes.
  if (def.kind !== 'google') {
    if (requested.length) throw new Error('oauth_scope_selection_not_supported');
    return catalog.defaults;
  }
  let prior=[];
  if (selected.provider) {
    // A current-client grant or the explicitly marked legacy Local Studio grant
    // may preserve requested scopes. Grants owned by another real OAuth client
    // never influence a reconnect.
    const row = await getPluginOAuthGrantByProviderAccount(
      env,userId,def.provider,selected.accountIdentifier,{pluginKey:def.pluginKey},
    );
    if (row?.scopes_json && (isLocalStudioProviderGrant(row, env, def) || isLegacyPluginOAuthGrant(row))) {
      prior = grantScopes(row);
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
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  const installingApp = def.kind === "github" && body.github_app_install === true;
  const state = (installingApp ? GITHUB_INSTALL_STATE_PREFIX : def.statePrefix) + b64url(randomBytes(18));
  const returnTo = safeReturnTo(body.return_to || (def.kind === "github" ? GITHUB_PLUGIN_RETURN : "/admin/settings/customize?view=plugins"));
  let installUrl = null;
  if (installingApp) {
    // Resolve the slug using the configured App's authenticated identity, not
    // a client-supplied slug or a platform-owner hardcode.
    try {
      const app = await getGitHubAppInfo(env);
      if (!/^[a-z0-9-]+$/.test(clean(app.slug))) throw new Error("github_app_slug_invalid");
      installUrl = new URL("https://github.com/apps/" + app.slug + "/installations/new");
    } catch (error) {
      return json({ok:false,error:error?.code || "github_app_installation_start_unavailable"},503);
    }
  }
  let requestedScopes;
  try {
    requestedScopes=await scopesForSelectedConnector(env,userId,def,body.connection_id||body.connectionId,body.requested_scopes||body.requestedScopes);
  } catch(error) {
    return json({ok:false,error:error?.message||'oauth_scope_resolution_failed'},503);
  }
  const plugin = await env.DB.prepare(
    "SELECT id FROM agentsam_plugins WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth' AND auth_type='oauth' LIMIT 1",
  ).bind(def.pluginKey,def.provider).first();
  if (!plugin?.id) return json({ok:false,error:"oauth_plugin_not_registered"},503);
  const redirectUri = new URL(request.url).origin + callbackPath(def);
  const stateHash = createHash("sha256").update(state).digest("hex");
  await savePluginOAuthState(env,{
    stateHash,accountId:userId,pluginId:plugin.id,providerKey:def.provider,
    clientId:creds.id,verifier,scopes:requestedScopes,
    resourceUrl:def.resourceUrl,redirectUri,sourceClient:"web",
    expiresAt:Math.floor(Date.now()/1000)+600,flowKind:"provider",
    payload:{
      return_to:returnTo,
      oauth_owner:"agentsam-plugin",
      oauth_client_id:creds.id,
      provider:def.provider,
      requested_scopes:requestedScopes,
      ...(def.kind === "github" ? {
        selected_account:connectionIdParts(body.connection_id||body.connectionId).accountIdentifier,
        ...(installingApp ? {github_app_install:true} : {}),
      } : {}),
    },
    metadata:{plugin_key:def.pluginKey},
  });

  if (installUrl) {
    installUrl.searchParams.set("state", state);
    return json({ok:true,authorize_url:installUrl.href});
  }

  const auth = new URL(def.kind === "github" ? GITHUB_AUTH_URL : GOOGLE_AUTH_URL);
  auth.searchParams.set("client_id", creds.id);
  auth.searchParams.set("redirect_uri", redirectUri);
  auth.searchParams.set("state", state);
  auth.searchParams.set("code_challenge", challenge);
  auth.searchParams.set("code_challenge_method", "S256");
  // GitHub bounces straight back for an already-authorized app; show the account chooser.
  if (def.kind === "github") auth.searchParams.set("prompt", "select_account");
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
  if (response.ok && tokens.access_token && !tokens.error) return tokens;
  // Keep only the provider's short error code; never its body, the code or the secret.
  const reason = /^[a-z_]{1,64}$/.test(tokens.error || "") ? tokens.error : "http_" + response.status;
  console.warn("oauth_token_exchange_failed", def.kind, reason);
  return { exchangeError: reason };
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
  const account = clean(profile?.identifier);
  if (!account) throw new Error("oauth_account_identifier_missing");
  const clientId = clientCreds(env,def).id;
  const instanceKey = account.toLowerCase();
  const {plugin,installation} = await ensurePluginOAuthInstallation(env,{
    accountId:userId,pluginKey:def.pluginKey,providerKey:def.provider,
    instanceKey,providerAccountId:account,
  });
  const existing = await getPluginOAuthGrantByProviderAccount(env,userId,def.provider,account,{pluginKey:def.pluginKey});
  const existingMetadata = grantMetadata(existing);
  const existingClientId = clean(existing?.client_id || existingMetadata.oauth_client_id || existingMetadata.legacy_oauth_client_id);
  const legacyAdoption = Boolean(existing && isLegacyPluginOAuthGrant(existing));
  if (existing && existingClientId !== clientId && !legacyAdoption) throw new Error("oauth_client_changed");
  const existingCredentials = existing && !legacyAdoption ? await getPluginOAuthCredentials(env,existing) : {};
  // A refresh token issued to the legacy client cannot be reused with the
  // configured web client. Require a fresh token before replacing that grant.
  const refreshToken = clean(tokens.refresh_token) || (legacyAdoption ? "" : clean(existingCredentials.refresh_token));
  if (def.kind !== "github" && !refreshToken) throw new Error("oauth_refresh_token_missing");
  const accessToken = clean(tokens.access_token);
  if (!accessToken) throw new Error("oauth_access_token_missing");
  const now = Math.floor(Date.now()/1000);
  const expiresAt = tokens.expires_in ? now + Math.max(60,Number(tokens.expires_in)) : null;
  const tokenScopes = clean(tokens.scope).replace(/,/g," ");
  const scopes = def.kind === "github"
    ? (requestedScopes.length ? requestedScopes : ["offline_access"])
    : (tokenScopes || requestedScopes.join(" "));
  const metadata = {
    oauth_owner:"agentsam-plugin",
    oauth_client_id:clientId,
    provider:def.provider,
    email:profile.email || null,
    display:profile.display || account,
    ...(def.kind === "github" ? {
      github_account_id:profile.githubAccountId || null,
      identity_source:"github_user_oauth",
      scope_provenance:"identity_only",
      oauth_scopes_authoritative:false,
      app_permissions_source:"github_app_installation_api",
    } : {
      scope_provenance:tokenScopes ? "token_response" : "request_equivalence",
    }),
  };
  return savePluginOAuthGrant(env,{
    accountId:userId,pluginId:plugin.id,installationId:installation.id,
    grantKind:"provider",providerKey:def.provider,providerAccountId:account,
    clientId,resourceUrl:def.resourceUrl,issuerUrl:def.issuerUrl,
    credentials:{
      access_token:accessToken,
      refresh_token:refreshToken || null,
      token_type:clean(tokens.token_type) || "Bearer",
      expires_at:expiresAt,
      scopes,
      metadata,
    },
    scopes,expiresAt,metadata,
    resourceScope:{provider_account_id:account},
  });
}


export async function completeConnectorOAuth(request, env) {
  if (isUnboundGitHubInstallationReturn(request)) return githubInstallationReturn(request);
  const def = connectorForCallback(request);
  if (!def) return new Response("Unknown connector callback.", { status: 400 });
  const url = new URL(request.url);
  const state = clean(url.searchParams.get("state"));
  const code = clean(url.searchParams.get("code"));
  const installingApp = def.kind === "github" && state.startsWith(GITHUB_INSTALL_STATE_PREFIX);
  if (!state || (!code && !installingApp) || clean(url.searchParams.get("error"))) {
    return new Response(def.label + " authorization failed.", { status: 400 });
  }
  const stateHash = createHash("sha256").update(state).digest("hex");
  const consumed = await consumePluginOAuthState(env,stateHash);
  if (!consumed || consumed.row.flow_kind !== "provider" || consumed.row.provider_key !== def.provider) {
    return new Response(def.label + " authorization expired. Return to AgentSam and retry.", { status: 400 });
  }
  const pending = consumed.row;
  const statePayload = consumed.payload || {};
  if (statePayload.oauth_owner !== "agentsam-plugin" ||
      statePayload.oauth_client_id !== clientCreds(env, def).id) {
    return new Response(def.label + " OAuth client configuration changed. Reconnect from AgentSam.", { status: 409 });
  }
  if (installingApp || statePayload.github_app_install === true) {
    if (!installingApp || statePayload.github_app_install !== true) {
      return new Response("GitHub installation state mismatch.", {status:400});
    }
    // The install redirect itself doesn't guarantee our PKCE challenge or the
    // installation's ownership. Redeem this installation-purpose state once,
    // then use the existing authenticated user OAuth flow with fresh PKCE.
    // Its user token is what authorizes installation enumeration and repository
    // synchronization. Never forward the hinted installation ID or returned code.
    const restart = await beginConnectorOAuth(new Request(url.origin + "/api/work/connect/github/start", {
      method:"POST", headers:{"content-type":"application/json"},
      body:JSON.stringify({
        return_to:safeReturnTo(statePayload.return_to || GITHUB_PLUGIN_RETURN),
        connection_id:statePayload.selected_account ? "github:" + statePayload.selected_account : undefined,
      }),
    }), env, clean(pending.account_id), "github");
    if (!restart.ok) return restart;
    const next = await restart.json();
    return new Response(null,{status:302,headers:{
      location:next.authorize_url,"cache-control":"no-store","referrer-policy":"no-referrer",
    }});
  }
  const tokens = await exchangeCode(env, def, code, statePayload.verifier, url.origin + callbackPath(def));
  if (tokens.exchangeError) return new Response(def.label + " token exchange failed (" + tokens.exchangeError + "). Reconnect from AgentSam.", { status: 502 });
  const profile = await fetchProfile(def, tokens.access_token);
  if (!profile) return new Response(def.label + " account unavailable.", { status: 502 });
  if (def.kind === "github" && statePayload.selected_account && statePayload.selected_account.toLowerCase() !== profile.identifier.toLowerCase()) return new Response("GitHub account does not match the selected connection. Reconnect using the correct account.", {status:409});

  const requestedScopes = Array.isArray(statePayload.requested_scopes)
    ? statePayload.requested_scopes
    : (await loadRegisteredOAuthPermissions(env, def.provider)).defaults;
  let savedGrant = null;
  try {
    savedGrant = await persistConnectorGrant(env, clean(pending.account_id), def, tokens, profile, requestedScopes);
  } catch (error) {
    if (error?.message === "oauth_client_changed") {
      return new Response("This provider account uses a different OAuth client. Reconnect with the configured AgentSam client; existing credentials were not overwritten.", { status: 409 });
    }
    if (error?.message === "oauth_refresh_token_missing") {
      return new Response("Google did not return a refresh token for Local Studio. Retry the connection and approve offline access; existing credentials were not reused.", { status: 409 });
    }
    throw error;
  }

  // OAuth establishes the connected GitHub user identity. The App's own JWT
  // and installation tokens are the authority for accepted App permissions
  // and repository selection; never infer those permissions from user OAuth.
  let githubAppStatus = null;
  if (def.kind === "github" && savedGrant?.installation_id) {
    const sync = await syncGitHubAppInstallations({
      env,
      accountId: clean(pending.account_id),
      pluginInstallationId: savedGrant.installation_id,
      userAccessToken: tokens.access_token,
    }).catch(error => ({ ok: false, code: error?.code || "github_app_installation_sync_failed" }));
    githubAppStatus = sync.ok ? sync.installationStatus : "verification_failed";
    if (!sync.ok) {
      console.warn("github_app_installation_sync_failed", {
        accountId: clean(pending.account_id),
        pluginInstallationId: savedGrant.installation_id,
        code: sync.code || "github_app_installation_sync_failed",
      });
    }
  }

  const target = new URL(safeReturnTo(statePayload.return_to), url.origin);
  target.searchParams.set("provider", def.provider);
  target.searchParams.set("result", def.kind === "github" && githubAppStatus !== "verified" ? "verification_required" : "connected");
  if (def.kind === "github") target.searchParams.set("github_app_status", githubAppStatus || "verification_failed");
  return Response.redirect(target.toString(), 302);
}

export async function disconnectConnector(env, userId, connectionId) {
  const {provider,accountIdentifier} = connectionIdParts(connectionId);
  const def = connectorProvider(provider);
  if (!def || !accountIdentifier) throw new Error("connection_required");
  const grant = await getPluginOAuthGrantByProviderAccount(
    env,userId,def.provider,accountIdentifier,{pluginKey:def.pluginKey},
  );
  if (!grant || grant.grant_kind!=="provider" || grant.provider_key!==def.provider || grant.plugin_key!==def.pluginKey) {
    throw new Error("oauth_connection_owner_mismatch");
  }
  return revokePluginOAuthGrant(env,userId,grant.installation_id);
}

function grantScopes(row) {
  let values = [];
  try {
    const parsed = JSON.parse(row?.scopes_json || "[]");
    values = Array.isArray(parsed) ? parsed : [row?.scopes_json];
  } catch {
    values = [row?.scopes_json];
  }
  return [...new Set(values.flatMap(value=>clean(value).split(/[\s,]+/)).filter(Boolean))];
}

/**
 * Broader Google scopes satisfy the narrower ones they contain, so a grant
 * upgraded to full cloud-platform is not rejected for lacking the read-only
 * variant it supersedes. Implication is one-way: read-only never satisfies
 * the full scope.
 */
const SCOPE_IMPLICATIONS = Object.freeze({
  "https://www.googleapis.com/auth/cloud-platform": [
    "https://www.googleapis.com/auth/cloud-platform.read-only",
    "https://www.googleapis.com/auth/compute",
    "https://www.googleapis.com/auth/compute.readonly",
  ],
  "https://www.googleapis.com/auth/compute": [
    "https://www.googleapis.com/auth/compute.readonly",
  ],
  "https://www.googleapis.com/auth/drive": [
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/drive.file",
    "https://www.googleapis.com/auth/drive.metadata.readonly",
  ],
});

export function scopeSatisfied(grantedScopes, requiredScope) {
  const granted = new Set(grantedScopes || []);
  if (granted.has(requiredScope)) return true;
  return Object.entries(SCOPE_IMPLICATIONS)
    .some(([broader, narrower]) => granted.has(broader) && narrower.includes(requiredScope));
}

/**
 * Scope gate semantics: every required scope must be granted, and at least
 * one any-of scope (alternatives such as read-only vs full) must be
 * granted. The previous any-of reading of requiredScopes let a grant with
 * only one of several required scopes pass.
 */
export function connectorScopeGate(grantedScopes, { requiredScopes = [], anyOfScopes = [] } = {}) {
  const required = [...new Set((requiredScopes || []).map(clean).filter(Boolean))];
  const anyOf = [...new Set((anyOfScopes || []).map(clean).filter(Boolean))];
  const missingScopes = required.filter((scope) => !scopeSatisfied(grantedScopes, scope));
  const anyOfSatisfied = !anyOf.length || anyOf.some((scope) => scopeSatisfied(grantedScopes, scope));
  return {
    ok: missingScopes.length === 0 && anyOfSatisfied,
    missingScopes,
    ...(anyOfSatisfied ? {} : { missingAnyOfScopes: anyOf }),
  };
}

async function refreshProviderGrant(env,userId,def,row,options={},leased=false) {
  const credentials = await getPluginOAuthCredentials(env,row);
  const now = Math.floor(Date.now()/1000);
  const expires = Number(credentials.expires_at || row.expires_at || 0);
  if ((!expires || expires > now+90) && clean(credentials.access_token)) {
    return {ok:true,accessToken:clean(credentials.access_token),grantedScopes:grantScopes(row)};
  }
  if (!leased) return withPluginOAuthRefreshLease(env,row,(current)=>refreshProviderGrant(env,userId,def,current,options,true));
  const refresh = clean(credentials.refresh_token);
  if (!refresh) {
    await markPluginOAuthGrantRefreshFailure(env,row,def.kind==="github"?"GITHUB_REFRESH_TOKEN_MISSING":"GOOGLE_REFRESH_TOKEN_MISSING",{authError:true});
    return {ok:false,code:def.kind==="github"?"github_oauth_reconnect_required":"oauth_reconnect_required"};
  }
  const creds = clientCreds(env,def);
  if (!creds.id || !creds.secret) return {ok:false,code:"oauth_client_not_configured"};
  let payload;
  try {
    const response = await (options.fetchImpl || fetch)(def.kind==="github"?GITHUB_TOKEN_URL:GOOGLE_TOKEN_URL,{
      method:"POST",
      headers:{"content-type":"application/x-www-form-urlencoded",accept:"application/json"},
      redirect:"error",
      signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({
        grant_type:"refresh_token",refresh_token:refresh,client_id:creds.id,client_secret:creds.secret,
      }),
    });
    payload = await response.json().catch(() => ({}));
    if (!response.ok || !clean(payload.access_token)) {
      const invalid = ["invalid_grant","bad_refresh_token","expired_token"].includes(payload.error);
      await markPluginOAuthGrantRefreshFailure(env,row,invalid?"OAUTH_REFRESH_REVOKED":"OAUTH_REFRESH_UNAVAILABLE",{
        authError:invalid,message:payload.error_description||payload.error,
      });
      return {ok:false,code:invalid?(def.kind==="github"?"github_oauth_reconnect_required":"oauth_reconnect_required"):"oauth_refresh_unavailable"};
    }
  } catch(error) {
    await markPluginOAuthGrantRefreshFailure(env,row,"OAUTH_REFRESH_UNAVAILABLE",{authError:false,message:error?.message});
    return {ok:false,code:"oauth_refresh_unavailable"};
  }
  const expiresAt = now + Math.max(60,Number(payload.expires_in || 3600));
  const nextCredentials = {
    ...credentials,
    access_token:clean(payload.access_token),
    refresh_token:clean(payload.refresh_token) || refresh,
    expires_at:expiresAt,
  };
  const updated = await updatePluginOAuthGrantCredentials(env,row,nextCredentials,{
    scopes:grantScopes(row),expiresAt,
  });
  await markPluginOAuthGrantRefreshSuccess(env,updated || row);
  return {ok:true,accessToken:clean(payload.access_token),grantedScopes:grantScopes(updated || row)};
}

/**
 * Server-only, account-scoped Google OAuth access. Credentials are resolved
 * exclusively from the selected AgentSam plugin installation and grant.
 */
export async function resolveConnectorAccess(env,userId,provider,accountIdentifier,options={}) {
  const def = connectorProvider(provider);
  if (!def || def.kind!=="google" || !clean(userId) || !clean(accountIdentifier)) {
    return {ok:false,code:"oauth_account_selection_required"};
  }
  let row;
  try { row = await findGoogleGrant(env,userId,def,accountIdentifier); }
  catch { return {ok:false,code:"oauth_storage_unavailable"}; }
  if (!row) {
    const legacy = await getPluginOAuthGrantByProviderAccount(
      env,userId,def.provider,accountIdentifier,{pluginKey:def.pluginKey},
    ).catch(()=>null);
    return {ok:false,code:!legacy?"oauth_not_connected"
      : Number(legacy.installation_enabled ?? 1)!==1 || legacy.setup_status==="disabled"
        ? "oauth_connection_disabled" : "oauth_reconnect_required"};
  }
  if (Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled") {
    return {ok:false,code:"oauth_connection_disabled"};
  }
  const granted = grantScopes(row);
  const catalog = await loadRegisteredOAuthPermissions(env,def.provider);
  // Explicit scope options replace the catalog gate: requiredScopes are all
  // required (every), anyOfScopes are alternatives (at least one). With no
  // explicit options the plugin catalog's required scopes are all required.
  const explicitRequired = Array.isArray(options.requiredScopes) ? options.requiredScopes : [];
  const explicitAnyOf = Array.isArray(options.anyOfScopes) ? options.anyOfScopes : [];
  const gate = connectorScopeGate(granted, {
    requiredScopes: explicitRequired.length || explicitAnyOf.length ? explicitRequired : catalog.required,
    anyOfScopes: explicitAnyOf,
  });
  if (!gate.ok) {
    return {
      ok:false,code:"oauth_insufficient_scope",grantedScopes:granted,
      missingScopes:gate.missingScopes,
      ...(gate.missingAnyOfScopes ? {missingAnyOfScopes:gate.missingAnyOfScopes} : {}),
    };
  }
  try {
    const result = await refreshProviderGrant(env,userId,def,row,options);
    return result.ok ? {...result,grantedScopes:result.grantedScopes || granted} : result;
  } catch {
    return {ok:false,code:"oauth_credential_unavailable"};
  }
}

export function isStudioGithubGrant(row, clientId) {
  const metadata = grantMetadata(row);
  return row?.grant_kind === "provider"
    && row?.plugin_key === "github"
    && row?.provider_key === "github"
    && clean(row?.client_id) === clean(clientId);
}

export async function resolveGithubConnectorAccess(env,userId,account,options={}) {
  if (!clean(userId) || !clean(account)) return {ok:false,code:"github_account_selection_required"};
  const def = connectorProvider("github");
  let row;
  try { row = await getPluginOAuthGrantByProviderAccount(env,userId,"github",account,{pluginKey:"github",clientId:clientCreds(env,def).id}); }
  catch { return {ok:false,code:"github_oauth_storage_unavailable"}; }
  if (!row) return {ok:false,code:"github_oauth_required"};
  if (options.allowDisabled !== true && (Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled")) {
    return {ok:false,code:"github_oauth_connection_disabled"};
  }
  if (!isStudioGithubGrant(row,clientCreds(env,def).id)) {
    return {ok:false,code:"github_oauth_reconnect_required"};
  }
  try {
    const result = await refreshProviderGrant(env,userId,def,row,options);
    return result.ok
      ? {...result,installationId:row.installation_id,grantedScopes:result.grantedScopes || grantScopes(row)}
      : result;
  } catch {
    return {ok:false,code:"github_oauth_credential_unavailable"};
  }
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

export async function connectorStatus(env,userId,key,{strict=false}={}) {
  const def = connectorProvider(key);
  if (!def) return [];
  try {
    const rows = await listPluginOAuthGrants(env,userId,{providerKey:def.provider,pluginKey:def.pluginKey});
    return await Promise.all(rows.filter(row=>row.grant_kind==="provider" && row.plugin_key===def.pluginKey && row.provider_key===def.provider)
      .map(async row=>{
        const clientMatches=isLocalStudioProviderGrant(row,env,def);
        const metadata=grantMetadata(row);
        let snapshots;
        try { snapshots=JSON.parse(row.resource_scope_json || '{}').github_app_installations; } catch { /* unverified */ }
        const appVerified=Array.isArray(snapshots) && snapshots.some(item=>item?.status==='active')
          && snapshots.every(item=>item?.repositories_complete===true) && row.health_status==='healthy';
        let status = "verification_required";
        if (Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled") status="disabled";
        else if (!clientMatches || row.health_status==="auth_error") status="reconnect_required";
        else {
          try {
            // Status uses the same refresh lease and persisted grant as actual
            // provider reads. An expired access token is not an unconfigured
            // or revoked connection if its refresh credential remains valid.
            const access=await refreshProviderGrant(env,userId,def,row);
            if (!access.ok && /reconnect_required$/.test(access.code || "")) status="reconnect_required";
            const profile=access.ok && access.accessToken ? await fetchProfile(def,access.accessToken) : null;
            const matches=profile && clean(profile.identifier).toLowerCase()===clean(row.provider_account_id).toLowerCase()
              && (!metadata.github_account_id || String(metadata.github_account_id)===String(profile.githubAccountId));
            if (matches && (def.kind!=="github" || appVerified)) status="connected";
          } catch { /* A transient provider failure must not revoke the grant. */ }
        }
        return {
          id:def.provider+":"+clean(row.provider_account_id),
          connection_id:row.installation_id,
          installation_id:row.installation_id,
          grant_id:row.id,
          provider:def.provider,
          label:def.label,
          status,
          accountLabel:clean(metadata.display || metadata.email || row.provider_account_id),
          accountIdentifier:clean(row.provider_account_id),
          scopes:grantScopes(row),
        };
      }));
  } catch (error) {
    if (strict) throw error;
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

  // Prefer the App installation token for repository access. It is independent
  // of an interactive user session and is scoped to repositories granted to
  // this account's GitHub App installation. User OAuth remains a fallback for
  // repositories the App has not been granted.
  const grant = await resolveGithubConnectorAccess(env,userId,accountIdentifier,{fetchImpl:fetcher});
  if(!grant.ok) {
    const code=grant.code;
    const status=code==="github_oauth_required"?404
      :code==="github_oauth_vault_unavailable"||code==="github_oauth_storage_unavailable"?503
      :code==="github_oauth_refresh_unavailable"||code==="github_oauth_refresh_storage_failed"?502
      :code==="github_oauth_refresh_concurrent_retry"?409
      :401;
    return json({ok:false,error:code,oauthError:code},status);
  }

  let appFailure = null;
  try {
    const appResult = await listGitHubAppRepositories(env, userId, accountIdentifier, fetcher, { userAccessToken: grant.accessToken });
    return json({ ...appResult, account: accountIdentifier });
  } catch (error) {
    appFailure = error;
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
    const name=typeof error?.name==="string"?error.name:"";
    const reason=name==="TimeoutError"||name==="AbortError"?"timeout":"transport";
    return json({ ok:false, error:"github_repositories_unreachable", reason, appError:appFailure?.code || null }, 502);
  }
  if (response.status === 401 || response.status === 403) {
    return json({ ok:false, error:"github_repository_access_denied", providerStatus:response.status, appError:appFailure?.code || null }, 403);
  }
  if (!response.ok) return json({ ok:false, error:"github_repository_list_failed", providerStatus:response.status, appError:appFailure?.code || null }, 502);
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
    permissions:{ pull:repo.permissions?.pull===true, push:repo.permissions?.push===true, admin:repo.permissions?.admin===true },
  }));
  return json({ ok:true, account:accountIdentifier, repositories, limitedTo:100, hasMore:data.length===100, authSource:"github_user_oauth", appError:appFailure?.code || null });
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
        try {
          return json({ok:true,plugin_id:plugin.id,provider:plugin.provider,connections:await connectorStatus(env,userId,plugin.provider,{strict:true})});
        } catch {
          return json({ok:false,error:"oauth_connection_status_unavailable",provider:plugin.provider},503);
        }
      }
      if (plugin.provider === "google_gmail" && plugin.pluginKey === "google-gmail") {
        return json({ok:true,plugin_id:plugin.id,provider:plugin.provider,connections:await listGmailConnections(env,userId)});
      }
      const grants = await listPluginOAuthGrants(env,userId,{providerKey:plugin.provider,pluginKey:plugin.pluginKey});
      return json({ok:true,plugin_id:plugin.id,provider:plugin.provider,
        connections:grants.map(row=>({
          id:plugin.provider+":"+clean(row.provider_account_id),
          connection_id:row.installation_id,
          installation_id:row.installation_id,
          accountIdentifier:clean(row.provider_account_id),
          grantedScopes:grantScopes(row),
          status:Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled" ? "disabled"
            : row.health_status==="auth_error"?"reconnect_required":"connected",
        }))});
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
      if (connectorProvider(plugin.provider)) {
        return json(await disconnectConnector(env,userId,body.connection_id || body.connectionId));
      }
      const grant = await getPluginOAuthGrantByProviderAccount(
        env,userId,plugin.provider,requested.accountIdentifier,{pluginKey:plugin.pluginKey},
      );
      if (!grant) return json({ok:false,error:'oauth_connection_not_found'},404);
      return json(await revokePluginOAuthGrant(env,userId,grant.installation_id));
    }
    return json({ok:false,error:'method_not_allowed'},405);
  }
  const match = url.pathname.match(/^\/api\/work\/connect\/([a-z_]+)\/(start|status|disconnect)$/);
  if (!match) return json({ ok: false, error: "not_found" }, 404);
  const [, key, action] = match;
  if (action === "start" && request.method === "POST") return beginConnectorOAuth(request, env, userId, key);
  if (action === "status" && request.method === "GET") {
    try {
      return json({ ok: true, connections: await connectorStatus(env, userId, key, {strict:true}) });
    } catch {
      return json({ ok:false,error:"oauth_connection_status_unavailable",provider:key },503);
    }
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
