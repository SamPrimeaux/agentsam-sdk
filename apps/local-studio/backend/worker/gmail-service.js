import { createHash, randomBytes } from "node:crypto";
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
  withPluginOAuthGrantRefresh,
} from "./plugin-oauth-store.js";

export const PROVIDER = "google_gmail";
const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo";
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1/users/me";
const GMAIL_SCOPES = [
  "openid",
  "email",
  "profile",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/gmail.send",
];

export function clean(value) {
  return value == null ? "" : String(value).trim();
}

function bytesToHex(bytes) {
  return Array.from(new Uint8Array(bytes), (value) => value.toString(16).padStart(2, "0")).join("");
}

function gmailScopeSet(...values) {
  const scopes = new Set();
  for (const value of values) {
    if (!value) continue;
    let items = [];
    if (Array.isArray(value)) items = value;
    else {
      const raw = clean(value);
      try {
        const parsed = JSON.parse(raw);
        items = Array.isArray(parsed) ? parsed : raw.split(/[\s,]+/);
      } catch {
        items = raw.split(/[\s,]+/);
      }
    }
    for (const item of items) {
      for (const scope of clean(item).split(/[\s,]+/).map(value=>value.toLowerCase()).filter(Boolean)) {
        scopes.add(scope);
      }
    }
  }
  return scopes;
}

function gmailCapabilities(scope, scopes) {
  const granted = gmailScopeSet(scope, scopes);
  const capabilities = [];
  const fullMail = granted.has("https://mail.google.com/");
  if (
    fullMail ||
    granted.has("https://www.googleapis.com/auth/gmail.readonly") ||
    granted.has("https://www.googleapis.com/auth/gmail.modify")
  ) capabilities.push("mail.read");
  if (fullMail || granted.has("https://www.googleapis.com/auth/gmail.send")) capabilities.push("mail.send");
  if (fullMail || granted.has("https://www.googleapis.com/auth/gmail.modify")) capabilities.push("mail.modify");
  return capabilities;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function b64url(bytes) {
  return Buffer.from(bytes).toString("base64").replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

export function vaultMaterial(env) {
  return clean(env?.VAULT_MASTER_KEY || env?.VAULT_KEY);
}

const OAUTH_STATE_TTL_SECONDS = 10 * 60;

async function hashState(state) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(clean(state)));
  return bytesToHex(new Uint8Array(digest));
}

export function safeReturnTo(value) {
  const target = clean(value);
  if (target.startsWith("/") && !target.startsWith("//")) return target;
  try {
    const url = new URL(target);
    if (
      url.protocol === "agentsamstudio:" &&
      url.hostname === "connection" &&
      url.pathname === "/callback"
    ) {
      return url.toString();
    }
  } catch {
    // Fall through to the hosted Mail surface.
  }
  return "/mail";
}

export function grantMetadata(row) {
  try {
    const value = JSON.parse(row?.metadata_json || "{}");
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

async function anyGmailGrant(env,userId,accountIdentifier="") {
  if (clean(accountIdentifier)) {
    return getPluginOAuthGrantByProviderAccount(
      env,userId,PROVIDER,accountIdentifier,{pluginKey:"google-gmail"},
    );
  }
  const rows = await listPluginOAuthGrants(env,userId,{providerKey:PROVIDER,pluginKey:"google-gmail"});
  return rows.length === 1 ? rows[0] : null;
}

export function isLocalStudioGmailGrant(row, env) {
  return Boolean(row)
    && row.grant_kind === "provider"
    && row.plugin_key === "google-gmail"
    && row.provider_key === PROVIDER
    && Boolean(clean(env?.GOOGLE_CLIENT_ID))
    && clean(row.client_id) === clean(env?.GOOGLE_CLIENT_ID);
}

export function selectReadableGmailConnection(connections, requestedId = "") {
  const usable = (Array.isArray(connections) ? connections : []).filter((connection) =>
    connection?.status === "connected"
      && clean(connection.id)
      && Array.isArray(connection.capabilities)
      && connection.capabilities.includes("mail.read"),
  );
  const requested = clean(requestedId);
  if (requested && usable.some((connection) => connection.id === requested)) return requested;
  return usable.length === 1 ? clean(usable[0].id) : "";
}

async function activeRow(env, userId, accountIdentifier = "") {
  try {
    if (clean(accountIdentifier)) {
      const row = await getPluginOAuthGrantByProviderAccount(env,userId,PROVIDER,accountIdentifier,{pluginKey:"google-gmail",clientId:env.GOOGLE_CLIENT_ID});
      return isLocalStudioGmailGrant(row,env)
        && Number(row.installation_enabled ?? 1)===1
        && row.setup_status!=="disabled" ? row : null;
    }
    const rows = await listPluginOAuthGrants(env,userId,{providerKey:PROVIDER,pluginKey:"google-gmail",clientId:env.GOOGLE_CLIENT_ID});
    const owned = rows.filter((row) => isLocalStudioGmailGrant(row,env)
      && Number(row.installation_enabled ?? 1)===1 && row.setup_status!=="disabled");
    return owned.length === 1 ? owned[0] : null;
  } catch {
    return null;
  }
}

export async function listGmailConnections(env, userId) {
  try {
    const rows = await listPluginOAuthGrants(env,userId,{providerKey:PROVIDER,pluginKey:"google-gmail"});
    const connections = [];
    for (const row of rows) {
      if (row.grant_kind !== "provider" || row.plugin_key !== "google-gmail" || row.provider_key !== PROVIDER) continue;
      const account = clean(row.provider_account_id);
      if (!account) continue;
      const meta = grantMetadata(row);
      const scopes = [...gmailScopeSet(row.scopes_json)];
      const installationDisabled = Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled";
      const clientMatches = isLocalStudioGmailGrant(row,env);
      if (installationDisabled || !clientMatches) {
        connections.push({
          id:PROVIDER+":"+account,
          connection_id:row.installation_id,
          installation_id:row.installation_id,
          grant_id:row.id,
          provider:PROVIDER,
          label:"Gmail",
          kind:"mailbox",
          status:installationDisabled?"disabled":"reconnect_required",
          accountLabel:clean(meta.display || meta.email || account),
          accountIdentifier:account,
          capabilities:[],
          scopes,
        });
        continue;
      }
      const credentials = await getPluginOAuthCredentials(env,row);
      const capabilities = gmailCapabilities(null,scopes);
      connections.push({
        id:PROVIDER+":"+account,
        connection_id:row.installation_id,
        installation_id:row.installation_id,
        grant_id:row.id,
        provider:PROVIDER,
        label:"Gmail",
        kind:"mailbox",
        status:row.health_status==="auth_error" || !credentials.refresh_token ? "reconnect_required"
          : capabilities.includes("mail.read") ? "connected" : "needs_scope",
        accountLabel:clean(credentials.metadata?.display || credentials.metadata?.email || account),
        accountIdentifier:account,
        capabilities,
        scopes,
      });
    }
    return connections;
  } catch {
    return [];
  }
}


async function persistGrant(env, userId, tokens, profile) {
  const account = clean(profile?.email || profile?.identifier).toLowerCase();
  if (!account) throw new Error("gmail_email_required");
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const { plugin, installation } = await ensurePluginOAuthInstallation(env,{
    accountId:userId,
    pluginKey:"google-gmail",
    providerKey:PROVIDER,
    instanceKey:account,
    providerAccountId:account,
  });
  const existing = await getPluginOAuthGrantByProviderAccount(env,userId,PROVIDER,account,{pluginKey:"google-gmail"});
  const existingMetadata = grantMetadata(existing);
  const existingClientId = clean(existing?.client_id || existingMetadata.oauth_client_id || existingMetadata.legacy_oauth_client_id);
  const legacyAdoption = Boolean(existing && isLegacyPluginOAuthGrant(existing));
  if (existing && existingClientId !== clientId && !legacyAdoption) throw new Error("gmail_oauth_client_changed");
  const existingCredentials = existing && !legacyAdoption ? await getPluginOAuthCredentials(env,existing) : {};
  // Refresh tokens are client-bound. A legacy grant can be adopted only with
  // the fresh refresh token returned by this explicit OAuth authorization.
  const refreshToken = clean(tokens.refresh_token) || (legacyAdoption ? "" : clean(existingCredentials.refresh_token));
  if (!refreshToken) throw new Error("gmail_oauth_refresh_token_missing");
  const accessToken = clean(tokens.access_token);
  if (!accessToken) throw new Error("gmail_oauth_access_token_missing");
  const scopes = clean(tokens.scope) || GMAIL_SCOPES.join(" ");
  const now = Math.floor(Date.now()/1000);
  const expiresAt = now + Math.max(60,Number(tokens.expires_in || 3600));
  return savePluginOAuthGrant(env,{
    accountId:userId,
    pluginId:plugin.id,
    installationId:installation.id,
    grantKind:"provider",
    providerKey:PROVIDER,
    providerAccountId:account,
    clientId,
    resourceUrl:"https://www.googleapis.com/",
    issuerUrl:"https://accounts.google.com",
    credentials:{
      access_token:accessToken,
      refresh_token:refreshToken,
      token_type:clean(tokens.token_type) || "Bearer",
      expires_at:expiresAt,
      scopes,
      metadata:{email:account,display:clean(profile?.name || profile?.display || account)},
    },
    scopes,
    expiresAt,
    metadata:{
      oauth_owner:"agentsam-plugin",
      oauth_client_id:clientId,
      email:account,
      display:clean(profile?.name || profile?.display || account),
    },
    resourceScope:{email:account,provider_account_id:account},
  });
}

export async function beginGmailOAuth(request, env, userId) {
  const clientId = clean(env.GOOGLE_CLIENT_ID);
  const clientSecret = clean(env.GOOGLE_CLIENT_SECRET);
  if (!clientId || !clientSecret) return json({ ok:false,error:"google_web_client_not_configured" },503);
  if (!vaultMaterial(env)) return json({ ok:false,error:"vault_required" },503);
  const plugin = await env.DB.prepare(
    "SELECT id, json_extract(config_json,'$.oauth_permissions.default_scopes') AS default_scopes FROM agentsam_plugins WHERE plugin_key='google-gmail' AND provider_key=? AND plugin_kind='oauth' AND auth_type='oauth' LIMIT 1",
  ).bind(PROVIDER).first();
  if (!plugin?.id) return json({ ok:false,error:"gmail_plugin_not_registered" },503);
  // The plugin's DB permission catalog extends the baseline Gmail grant, so an unmigrated
  // registry never narrows what Gmail connect already requested.
  const oauthScopes = [...new Set([...GMAIL_SCOPES, ...gmailScopeSet(plugin.default_scopes)])];
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier).digest());
  const state = "gmail_" + b64url(randomBytes(18));
  const body = request.method === "POST" ? await request.json().catch(() => ({})) : {};
  const returnTo = safeReturnTo(body.return_to || "/admin/mail");
  const redirectUri = new URL(request.url).origin + "/api/oauth/google/callback";
  const stateHash = await hashState(state);
  await savePluginOAuthState(env,{
    stateHash,accountId:userId,pluginId:plugin.id,providerKey:PROVIDER,
    clientId,verifier,scopes:oauthScopes,
    resourceUrl:"https://www.googleapis.com/",redirectUri,
    sourceClient:"web",expiresAt:Math.floor(Date.now()/1000)+OAUTH_STATE_TTL_SECONDS,
    flowKind:"provider",
    payload:{return_to:returnTo,oauth_owner:"agentsam-plugin",oauth_client_id:clientId,provider:PROVIDER},
    metadata:{plugin_key:"google-gmail"},
  });
  const auth = new URL(GOOGLE_AUTH_URL);
  auth.searchParams.set("client_id",clientId);
  auth.searchParams.set("redirect_uri",redirectUri);
  auth.searchParams.set("response_type","code");
  auth.searchParams.set("scope",oauthScopes.join(" "));
  auth.searchParams.set("state",state);
  auth.searchParams.set("code_challenge",challenge);
  auth.searchParams.set("code_challenge_method","S256");
  auth.searchParams.set("access_type","offline");
  auth.searchParams.set("prompt","consent");
  auth.searchParams.set("include_granted_scopes","true");
  return json({ok:true,authorize_url:auth.toString()});
}

export function isGmailOAuthCallbackRequest(request) {
  const url = new URL(request.url);
  return url.pathname === "/api/oauth/google/callback" && clean(url.searchParams.get("state")).startsWith("gmail_");
}

export async function completeGmailOAuth(request, env) {
  const url = new URL(request.url);
  const state = clean(url.searchParams.get("state"));
  const code = clean(url.searchParams.get("code"));
  if (!state || !code || clean(url.searchParams.get("error"))) return new Response("Gmail authorization failed.",{status:400});
  const stateHash = await hashState(state);
  const consumed = await consumePluginOAuthState(env,stateHash);
  if (!consumed || consumed.row.flow_kind !== "provider" || consumed.row.provider_key !== PROVIDER) {
    return new Response("Gmail authorization expired. Return to AgentSam and retry.",{status:400});
  }
  const pending = consumed.row;
  const payload = consumed.payload || {};
  if (payload.oauth_owner !== "agentsam-plugin" || payload.oauth_client_id !== clean(env.GOOGLE_CLIENT_ID)) {
    return new Response("Google provider authorization belongs to a different OAuth client. Reconnect from AgentSam.",{status:409});
  }
  const redirectUri = url.origin + "/api/oauth/google/callback";
  const tokenResponse = await fetch(GOOGLE_TOKEN_URL,{
    method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
    body:new URLSearchParams({grant_type:"authorization_code",code,code_verifier:payload.verifier,
      client_id:clean(env.GOOGLE_CLIENT_ID),client_secret:clean(env.GOOGLE_CLIENT_SECRET),redirect_uri:redirectUri}),
  });
  const tokens = await tokenResponse.json().catch(() => ({}));
  if (!tokenResponse.ok || !tokens.access_token) return new Response("Google token exchange failed.",{status:502});
  const profileResponse = await fetch(GOOGLE_USERINFO_URL,{headers:{authorization:"Bearer "+tokens.access_token}});
  const profile = await profileResponse.json().catch(() => ({}));
  const email = clean(profile.email).toLowerCase();
  if (!profileResponse.ok || !email) return new Response("Google account email unavailable.",{status:502});
  try {
    await persistGrant(env,clean(pending.account_id),tokens,{...profile,email,identifier:email});
  } catch (error) {
    if (error?.message === "gmail_oauth_client_changed") {
      return new Response("This Gmail account is still bound to a different OAuth client. Reconnect with the configured AgentSam client; existing credentials were not overwritten.",{status:409});
    }
    if (error?.message === "gmail_oauth_refresh_token_missing") {
      return new Response("Google did not return a refresh token for this connection. Reconnect and approve offline access; existing credentials were not overwritten.",{status:409});
    }
    throw error;
  }
  // Refresh Google's provider-managed tool catalog for the newly connected mailbox. A sync
  // failure (for example a plugin registry not yet migrated) never blocks the connection.
  try {
    const { syncGoogleGmailMcpTools } = await import("./google-gmail-mcp.js");
    await syncGoogleGmailMcpTools(env,clean(pending.account_id),email);
  } catch (error) {
    console.warn("google_gmail_mcp_sync_skipped",clean(error?.code || error?.message).slice(0,120));
  }
  const target = new URL(safeReturnTo(payload.return_to),url.origin);
  target.searchParams.set("gmail","connected");
  return Response.redirect(target.toString(),302);
}

async function accessToken(env, userId, accountIdentifier = "") {
  const row = await activeRow(env,userId,accountIdentifier);
  if (!row) {
    const legacy = await anyGmailGrant(env,userId,accountIdentifier).catch(()=>null);
    return {row:legacy,token:"",code:!legacy?"gmail_connection_required"
      : Number(legacy.installation_enabled ?? 1)!==1 || legacy.setup_status==="disabled"
        ? "gmail_connection_disabled" : "gmail_reconnect_required"};
  }
  try { return await withPluginOAuthGrantRefresh(env,row,(current,credentials)=>refreshGmailGrant(env,current,credentials)); }
  catch(error) { return {row,token:"",code:error?.code==='plugin_oauth_refresh_in_progress'?'gmail_refresh_unavailable':'gmail_credential_unavailable'}; }
}
async function refreshGmailGrant(env,row,credentials) {
  const now = Math.floor(Date.now()/1000);
  const expiresAt = Number(credentials.expires_at || row.expires_at || 0);
  if ((!expiresAt || expiresAt > now+90) && clean(credentials.access_token)) {
    return {row,token:clean(credentials.access_token)};
  }
  const refresh = clean(credentials.refresh_token);
  if (!refresh) {
    await markPluginOAuthGrantRefreshFailure(env,row,"GOOGLE_REFRESH_TOKEN_MISSING",{authError:true});
    return {row,token:"",code:"gmail_reconnect_required"};
  }
  let response,payload;
  try {
    response=await fetch(GOOGLE_TOKEN_URL,{
      method:"POST",headers:{"content-type":"application/x-www-form-urlencoded"},
      redirect:"error",signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({grant_type:"refresh_token",refresh_token:refresh,
        client_id:clean(env.GOOGLE_CLIENT_ID),client_secret:clean(env.GOOGLE_CLIENT_SECRET)}),
    });
    payload=await response.json().catch(()=>({}));
  } catch {
    await markPluginOAuthGrantRefreshFailure(env,row,"GOOGLE_REFRESH_UNAVAILABLE",{authError:false});
    return {row,token:"",code:"gmail_refresh_unavailable"};
  }
  if (!response.ok || !payload.access_token) {
    const revoked = payload.error === "invalid_grant";
    await markPluginOAuthGrantRefreshFailure(env,row,revoked?"GOOGLE_REFRESH_TOKEN_REVOKED":"GOOGLE_REFRESH_UNAVAILABLE",{authError:revoked,message:payload.error_description||payload.error});
    return {row,token:"",code:revoked?"gmail_reconnect_required":"gmail_refresh_unavailable"};
  }
  const nextExpiry = now + Math.max(60,Number(payload.expires_in || 3600));
  const nextCredentials = {
    ...credentials,
    access_token:clean(payload.access_token),
    refresh_token:clean(payload.refresh_token) || refresh,
    expires_at:nextExpiry,
  };
  const updated = await updatePluginOAuthGrantCredentials(env,row,nextCredentials,{scopes:row.scopes_json,expiresAt:nextExpiry});
  const winning=await getPluginOAuthCredentials(env,updated);
  await markPluginOAuthGrantRefreshSuccess(env,updated);
  return {row:updated,token:clean(winning.access_token)};
}

export async function getGmailAccessToken(env, userId, accountIdentifier = "") {
  const auth = await accessToken(env,userId,accountIdentifier);
  if (!auth.token) {
    const code = auth.code || "gmail_not_connected";
    throw Object.assign(new Error(code), {
      code,
      retryable: code === "gmail_refresh_unavailable" || code === "gmail_credential_unavailable",
    });
  }
  return auth.token;
}

/** Required OAuth scopes come from the plugin's DB-registered permission catalog. */
async function requiredGmailScopes(env) {
  try {
    const row = await env.DB.prepare(
      "SELECT json_extract(config_json,'$.oauth_permissions.required_scopes') AS scopes FROM agentsam_plugins WHERE plugin_key='google-gmail' AND provider_key=? LIMIT 1"
    ).bind(PROVIDER).first();
    return [...gmailScopeSet(row?.scopes)];
  } catch {
    return [];
  }
}

/** Access token for Google's provider-managed Gmail MCP. A scope the grant lacks is a
 * grant failure (reconnect/grant), never an approval request. */
export async function getGmailMcpAccessToken(env, accountId, accountEmail = "") {
  const auth = await accessToken(env, accountId, accountEmail);
  if (!auth.token) {
    const code = auth.code || "gmail_not_connected";
    throw Object.assign(new Error(code), {
      code,
      failureOrigin: "grant",
      retryable: code === "gmail_refresh_unavailable" || code === "gmail_credential_unavailable",
    });
  }
  const granted = gmailScopeSet(auth.row?.scopes_json);
  const missing = (await requiredGmailScopes(env)).filter((scope) => !granted.has(scope)
    && !(granted.has("https://mail.google.com/") && scope.startsWith("https://www.googleapis.com/auth/gmail.")));
  if (missing.length) {
    throw Object.assign(new Error("gmail_scope_missing"), {
      code: "gmail_scope_missing",
      failureOrigin: "grant",
      missing_scopes: missing,
      retryable: false,
    });
  }
  return auth.token;
}

export async function gmailConnectionStatus(env, userId, accountIdentifier = "") {
  const row = await anyGmailGrant(env,userId,accountIdentifier).catch(()=>null);
  if (!row) return null;
  const account = clean(row.provider_account_id);
  const meta = grantMetadata(row);
  if (!isLocalStudioGmailGrant(row,env) || Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled") {
    return {
      id:PROVIDER+":"+account,
      connection_id:row.installation_id,
      installation_id:row.installation_id,
      provider:PROVIDER,
      label:"Gmail",
      kind:"mailbox",
      status:Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled" ? "disabled" : "reconnect_required",
      accountLabel:clean(meta.display || meta.email || account),
      accountIdentifier:account,
      capabilities:[],
      scopes:[...gmailScopeSet(row.scopes_json)],
    };
  }
  let credentials = {};
  try { credentials = await getPluginOAuthCredentials(env,row); } catch {}
  const capabilities = gmailCapabilities(null,row.scopes_json || credentials.scopes || []);
  return {
    id:PROVIDER+":"+account,
    connection_id:row.installation_id,
    installation_id:row.installation_id,
    provider:PROVIDER,
    label:"Gmail",
    kind:"mailbox",
    status:row.health_status==="auth_error" || !credentials.refresh_token?"reconnect_required":capabilities.includes("mail.read")?"connected":"needs_scope",
    accountLabel:clean(credentials.metadata?.display || credentials.metadata?.email || account),
    accountIdentifier:account,
    capabilities,
    scopes:[...gmailScopeSet(row.scopes_json || credentials.scopes || [])],
  };
}

function header(message, name) {
  const headers = message?.payload?.headers || [];
  return clean(headers.find((item) => String(item?.name || "").toLowerCase() === name.toLowerCase())?.value);
}

function receivedLabel(internalDate) {
  const ts = Number(internalDate || 0);
  if (!ts) return "";
  const diff = Date.now() - ts;
  if (diff < 60_000) return "Just now";
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + "m";
  if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + "h";
  if (diff < 7 * 86_400_000) return Math.floor(diff / 86_400_000) + "d";
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

export async function loadGmailMessages(env, userId, accountIdentifier = "") {
  const auth = await accessToken(env, userId, accountIdentifier);
  if (!auth.token) return [];
  const listUrl = new URL(GMAIL_API + "/messages");
  listUrl.searchParams.set("maxResults", "24");
  listUrl.searchParams.append("labelIds", "INBOX");
  const listResponse = await fetch(listUrl, { headers: { authorization: "Bearer " + auth.token } });
  const list = await listResponse.json().catch(() => ({}));
  if (!listResponse.ok) return [];
  const ids = Array.isArray(list.messages) ? list.messages.slice(0, 24) : [];
  const messages = await Promise.all(ids.map(async ({ id }) => {
    const messageUrl = new URL(GMAIL_API + "/messages/" + encodeURIComponent(id));
    messageUrl.searchParams.set("format", "metadata");
    for (const name of ["From", "To", "Subject", "Date"]) messageUrl.searchParams.append("metadataHeaders", name);
    const response = await fetch(messageUrl, { headers: { authorization: "Bearer " + auth.token } });
    const message = await response.json().catch(() => ({}));
    if (!response.ok) return null;
    const labels = Array.isArray(message.labelIds) ? message.labelIds : [];
    return {
      id: clean(message.id),
      from: header(message, "From") || "Unknown sender",
      to: header(message, "To"),
      subject: header(message, "Subject") || "(no subject)",
      preview: clean(message.snippet),
      receivedLabel: receivedLabel(message.internalDate),
      unread: labels.includes("UNREAD"),
      starred: labels.includes("STARRED"),
    };
  }));
  return messages.filter(Boolean);
}

export async function mutateGmailMessage(env, userId, messageId, patch = {}, accountIdentifier = "") {
  const auth = await accessToken(env, userId, accountIdentifier);
  if (!auth.token) throw new Error(auth.code || "gmail_not_connected");
  const addLabelIds = [];
  const removeLabelIds = [];
  if (patch.is_archived === 1 || patch.is_archived === true) removeLabelIds.push("INBOX");
  if (patch.is_starred === 1 || patch.is_starred === true) addLabelIds.push("STARRED");
  if (patch.is_starred === 0 || patch.is_starred === false) removeLabelIds.push("STARRED");
  if (!addLabelIds.length && !removeLabelIds.length) return { ok: true };

  const response = await fetch(
    GMAIL_API + "/messages/" + encodeURIComponent(messageId) + "/modify",
    {
      method: "POST",
      headers: {
        authorization: "Bearer " + auth.token,
        "content-type": "application/json",
      },
      body: JSON.stringify({ addLabelIds, removeLabelIds }),
    },
  );
  if (!response.ok) throw new Error("gmail_message_update_failed");
  return { ok: true };
}

function gmailRecipients(value) {
  const values=Array.isArray(value)?value:value?[value]:[];
  return values.map(item=>clean(item)).filter(Boolean);
}
function gmailHeader(value,name) {
  const text=String(value||"").trim();
  if (!text || /[\r\n]/.test(text)) throw new Error("gmail_invalid_" + name);
  return text;
}
function wrapBase64(value) {
  let encoded=typeof value==="string"?value:Buffer.from(value).toString("base64");
  return encoded.replace(/.{1,76}/g,chunk=>chunk+"\r\n");
}
function encodeMimeHeader(value) {
  const text=String(value||"");
  if (/[^\x20-\x7e]/.test(text)) return "=?UTF-8?B?"+Buffer.from(text,"utf8").toString("base64")+"?=";
  return text.replace(/[\r\n]/g," ");
}
function buildGmailMime(input) {
  const to=gmailRecipients(input.to);
  const cc=gmailRecipients(input.cc);
  const bcc=gmailRecipients(input.bcc);
  if (!to.length && !cc.length && !bcc.length) throw new Error("mail_recipient_required");
  const subject=gmailHeader(input.subject,"subject");
  const customHeaders=input.headers&&typeof input.headers==="object"?input.headers:{};
  const headerLines=[
    ...(to.length?["To: "+to.join(", ")]:[]),
    ...(cc.length?["Cc: "+cc.join(", ")]:[]),
    ...(bcc.length?["Bcc: "+bcc.join(", ")]:[]),
    "Subject: "+encodeMimeHeader(subject),
    "MIME-Version: 1.0",
  ];
  if (input.replyTo) headerLines.push("Reply-To: "+gmailHeader(input.replyTo,"reply_to"));
  for (const [name,value] of Object.entries(customHeaders)) {
    const safeName=String(name).trim();
    const safeValue=gmailHeader(value,"header");
    if (!/^[!#$%&'*+.^_\u0060|~0-9A-Za-z-]{1,100}$/.test(safeName) ||
        ["from","to","cc","bcc","subject","content-type","content-length","mime-version"].includes(safeName.toLowerCase())) {
      throw new Error("gmail_invalid_header_name");
    }
    headerLines.push(safeName+": "+safeValue);
  }

  const text=typeof input.text==="string"?input.text:(typeof input.body==="string"?input.body:"");
  const html=typeof input.html==="string"?input.html:"";
  if (!text && !html) throw new Error("gmail_message_body_required");
  const attachments=Array.isArray(input.attachments)?input.attachments:[];
  const alternativeBoundary="=_AgentSamAlt_"+crypto.randomUUID().replace(/-/g,"");
  const mixedBoundary="=_AgentSamMix_"+crypto.randomUUID().replace(/-/g,"");
  let body;
  if (text && html) {
    body=[
      "--"+alternativeBoundary,
      "Content-Type: text/plain; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      text,
      "--"+alternativeBoundary,
      "Content-Type: text/html; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      html,
      "--"+alternativeBoundary+"--",
    ].join("\r\n");
    body=["Content-Type: multipart/alternative; boundary=\""+alternativeBoundary+"\"","",body].join("\r\n");
  } else {
    body=[
      "Content-Type: "+(html?"text/html":"text/plain")+"; charset=UTF-8",
      "Content-Transfer-Encoding: 8bit",
      "",
      html||text,
    ].join("\r\n");
  }
  if (attachments.length) {
    const parts=["--"+mixedBoundary,body];
    for (const attachment of attachments) {
      const filename=gmailHeader(attachment.filename,"attachment_filename").replace(/["\\]/g,"_");
      const contentType=String(attachment.contentType||attachment.type||"application/octet-stream");
      if (!/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType)) throw new Error("gmail_invalid_attachment_content_type");
      const disposition=attachment.disposition==="inline"?"inline":"attachment";
      parts.push(
        "--"+mixedBoundary,
        "Content-Type: "+contentType+"; name=\""+filename+"\"",
        "Content-Transfer-Encoding: base64",
        "Content-Disposition: "+disposition+"; filename=\""+filename+"\"",
        ...(attachment.contentId||attachment.cid?["Content-ID: <"+gmailHeader(attachment.contentId||attachment.cid,"content_id")+">"]:[]),
        "",
        wrapBase64(attachment.content),
      );
    }
    parts.push("--"+mixedBoundary+"--");
    headerLines.push("Content-Type: multipart/mixed; boundary=\""+mixedBoundary+"\"");
    body=parts.join("\r\n");
  } else if (text && html) {
    headerLines.push("Content-Type: multipart/alternative; boundary=\""+alternativeBoundary+"\"");
  } else {
    headerLines.push("Content-Type: "+(html?"text/html":"text/plain")+"; charset=UTF-8");
  }
  return headerLines.join("\r\n")+"\r\n\r\n"+body;
}

export async function sendGmailMessage(env, userId, input = {}, accountIdentifier = "") {
  const auth = await accessToken(env, userId, accountIdentifier);
  if (!auth.token) throw new Error(auth.code || "gmail_not_connected");
  const mime = buildGmailMime(input);
  const raw = Buffer.from(mime, "utf8").toString("base64url");
  const response = await fetch(GMAIL_API + "/messages/send", {
    method: "POST",
    headers: {
      authorization: "Bearer " + auth.token,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      raw,
      ...(input.threadId ? { threadId: input.threadId } : {}),
    }),
  });
  if (!response.ok) {
    throw Object.assign(new Error("gmail_send_failed"), {
      code: response.status === 408 || response.status >= 500 ? "gmail_delivery_outcome_unknown" : "gmail_send_failed",
      status: response.status,
      // Gmail send has no provider idempotency key. A server error may have
      // followed acceptance, so do not blindly retry and risk a duplicate.
      retryable: response.status === 429,
    });
  }
  const result=await response.json().catch(()=>null);
  if (!result?.id) throw Object.assign(new Error("gmail_send_unconfirmed"),{code:"gmail_send_unconfirmed",retryable:false});
  return { ok: true, id: result.id, threadId: result.threadId || input.threadId || null };
}

export async function disconnectGmail(env, userId, accountIdentifier = "") {
  const account = clean(accountIdentifier);
  if (!account) throw new Error("mail_connection_required");
  const grant = await getPluginOAuthGrantByProviderAccount(env,userId,PROVIDER,account,{pluginKey:"google-gmail"});
  if (!grant || grant.grant_kind!=="provider" || grant.provider_key!==PROVIDER || grant.plugin_key!=="google-gmail") {
    throw new Error("oauth_connection_owner_mismatch");
  }
  return revokePluginOAuthGrant(env,userId,grant.installation_id);
}
