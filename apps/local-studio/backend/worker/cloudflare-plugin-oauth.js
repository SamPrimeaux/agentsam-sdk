import { reconcileCloudflareRefreshScopes } from "../../../../packages/connectors/cfoa/src/scope-registry.js";
import {
  consumePluginOAuthState,
  ensurePluginOAuthInstallation,
  getPluginOAuthCredentials,
  getPluginOAuthGrantByProviderAccount,
  listPluginOAuthGrants,
  markPluginOAuthGrantRefreshFailure,
  markPluginOAuthGrantRefreshSuccess,
  normalizePluginOAuthScopes,
  revokePluginOAuthGrant,
  savePluginOAuthGrant,
  savePluginOAuthState,
  updatePluginOAuthGrantCredentials,
  withPluginOAuthRefreshLease,
} from "./plugin-oauth-store.js";

const PROVIDER = "cloudflare";
const PLUGIN_KEY = "cloudflare";
const TOKEN_URL = "https://dash.cloudflare.com/oauth2/token";
const ACCOUNTS_URL = "https://api.cloudflare.com/client/v4/accounts";

function clean(value) { return value == null ? "" : String(value).trim(); }
function metadata(row) {
  try { return JSON.parse(row?.metadata_json || "{}") || {}; } catch { return {}; }
}
function accountId(value) {
  const id = clean(value).toLowerCase();
  return /^[a-f0-9]{32}$/.test(id) ? id : "";
}
function parseScopes(row) {
  return normalizePluginOAuthScopes(row?.scopes_json || []);
}
async function hashState(state) {
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(clean(state)));
  return [...new Uint8Array(digest)].map(value=>value.toString(16).padStart(2,"0")).join("");
}
function accountRecord(row) {
  const meta = metadata(row);
  const id = accountId(row.provider_account_id);
  return {
    connectionId:id,
    cloudflareAccountId:id,
    accountLabel:clean(meta.display || meta.account_label || meta.cloudflare_account_name || id),
    scopes:parseScopes(row),
    status:Number(row.installation_enabled ?? 1)!==1 || row.setup_status==="disabled" ? "disabled"
      : row.health_status==="auth_error"?"reconnect_required":"connected",
    preferred:meta.is_preferred===true || meta.is_preferred===1,
    preferredAt:meta.preferred_at || null,
    createdAt:row.connected_at || null,
    updatedAt:row.updated_at || null,
    expiresAt:row.expires_at == null ? null : Number(row.expires_at),
    installationId:row.installation_id,
    grantId:row.id,
    healthStatus:row.health_status || "unknown",
  };
}

// The hosted provider registration is already stored in agentsam_plugins.
// It is public OAuth metadata, not a credential or a second OAuth client.
async function readRegisteredCloudflareClient(env) {
  const row=await env.DB.prepare(
    "SELECT config_json FROM agentsam_plugins WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth' LIMIT 1",
  ).bind(PLUGIN_KEY,PROVIDER).first();
  const config=metadata({metadata_json:row?.config_json});
  const clientId=clean(config.oauth_client_id);
  if (!clientId) return null;
  if (config.oauth_authority!==PROVIDER || config.token_auth_method!=="none_pkce") return null;
  let callback;
  try { callback=new URL(config.callback_url); } catch { return null; }
  if (callback.protocol!=="https:" || callback.pathname!=="/api/connections/cloudflare/callback" || callback.username || callback.password || callback.search || callback.hash) return null;
  return {clientId,redirectUri:callback.href,tokenAuthMethod:"none_pkce"};
}

export async function resolveCloudflareProviderClient(env) {
  return env.pluginOAuthStore?.resolveOAuthClient
    ? env.pluginOAuthStore.resolveOAuthClient()
    : readRegisteredCloudflareClient(env);
}

async function requireClientId(env) {
  const client=await resolveCloudflareProviderClient(env);
  if (!client?.clientId) throw Object.assign(new Error("cloudflare_oauth_client_missing"),{code:"cloudflare_oauth_client_missing"});
  return client.clientId;
}

async function listRows(env,ownerId,options={}) {
  const clientId=await requireClientId(env);
  if (options.clientId && clean(options.clientId)!==clientId) return [];
  const rows=await listPluginOAuthGrants(env,ownerId,{providerKey:PROVIDER,pluginKey:PLUGIN_KEY,clientId});
  const matching=rows.filter(row=>row.grant_kind==="provider" && accountId(row.provider_account_id)
    && (!options.installationId || clean(row.installation_id)===clean(options.installationId))
    && (!clientId || clean(row.client_id)===clientId));
  const byAccount=new Map();
  for (const row of matching) {
    const id=accountId(row.provider_account_id);
    if (!byAccount.has(id)) byAccount.set(id,row);
  }
  return [...byAccount.values()];
}

async function listConnections(env,ownerId,options={}) {
  const rows = await listRows(env,ownerId,options);
  return rows.map(accountRecord);
}

async function loadConnection(env,ownerId,options={}) {
  const rows = await listRows(env,ownerId,options);
  if (!rows.length) return null;
  const selection=clean(options.connectionId || options.accountId || options.cloudflareAccountId);
  const requested=accountId(selection);
  if (selection&&!requested) return null;
  let selected = requested ? rows.find(row=>accountId(row.provider_account_id)===requested) : null;
  if (requested && !selected) return null;
  if (!selected) {
    selected = rows.find(row=>accountRecord(row).preferred) || (rows.length===1 ? rows[0] : rows[0]);
  }
  const accounts = rows.map(accountRecord);
  const preferred = rows.find(row=>accountRecord(row).preferred);
  return {
    ...accountRecord(selected),
    ownerId,
    accounts,
    account_selection_required:!requested && !preferred && rows.length>1,
    preferred_connection_id:preferred ? accountId(preferred.provider_account_id) : null,
  };
}

async function listAuthorizedCloudflareAccounts(accessToken,fetchImpl=fetch) {
  const accounts=[];
  let page=1,totalPages=1;
  for (;page<=totalPages && page<=20;page+=1) {
    const response=await fetchImpl(ACCOUNTS_URL+"?per_page=50&page="+page,{
      headers:{authorization:"Bearer "+accessToken,accept:"application/json"},
      redirect:"error",
    });
    const body=await response.json().catch(()=>null);
    if (!response.ok || body?.success===false) {
      return {ok:false,error:"cloudflare_account_lookup_failed",accounts:[]};
    }
    for (const row of Array.isArray(body?.result)?body.result:[]) {
      const id=accountId(row?.id);
      if (id) accounts.push({id,name:clean(row?.name)||id});
    }
    const pages=Number(body?.result_info?.total_pages);
    totalPages=Number.isInteger(pages)&&pages>0?pages:page;
  }
  if (totalPages>20) return {ok:false,error:"cloudflare_account_list_incomplete",accounts:[]};
  return {ok:true,accounts:[...new Map(accounts.map(row=>[row.id,row])).values()]};
}

async function saveGrant(env,input,account) {
  const ownerId=clean(input.ownerId);
  const id=accountId(account.id);
  const clientId=await requireClientId(env);
  if (input.clientId && clean(input.clientId)!==clientId) throw new Error("cloudflare_oauth_client_changed");
  const {plugin,installation}=await ensurePluginOAuthInstallation(env,{
    accountId:ownerId,pluginKey:PLUGIN_KEY,providerKey:PROVIDER,
    instanceKey:id,providerAccountId:id,
  });
  const existing=await getPluginOAuthGrantByProviderAccount(env,ownerId,PROVIDER,id,{pluginKey:PLUGIN_KEY});
  const existingMetadata=metadata(existing);
  const existingClientId=clean(existing?.client_id||existingMetadata.oauth_client_id||existingMetadata.legacy_oauth_client_id);
  if(existing&&existingClientId!==clientId)throw new Error("cloudflare_oauth_client_changed");
  const scopes=normalizePluginOAuthScopes(input.scopes);
  const granted=new Set(scopes);
  if (existing && parseScopes(existing).some(scope=>scope!=="offline_access"&&!granted.has(scope))) {
    throw new Error("cloudflare_existing_permissions_not_preserved");
  }
  let refreshToken=clean(input.refreshToken);
  if (!refreshToken && existing) {
    refreshToken=clean((await getPluginOAuthCredentials(env,existing)).refresh_token);
  }
  if (!refreshToken) throw new Error("cloudflare_refresh_token_missing");
  const now=Math.floor(Date.now()/1000);
  const expiresAt=input.expiresAt==null?null:Number(input.expiresAt);
  const meta={
    ...metadata(existing),
    ...(input.metadata&&typeof input.metadata==="object"?input.metadata:{}),
    oauth_owner:"agentsam-plugin",
    oauth_client_id:clientId,
    cloudflare_account_id:id,
    display:clean(account.name||input.accountDisplay||id),
    scope_provenance:clean(input.scopeSource)||"token_response",
    granted_at_capability_set:Array.isArray(input.capabilitySet)?input.capabilitySet:[],
    last_requested_permission_packs:Array.isArray(input.requestedPacks)?input.requestedPacks:[],
    last_requested_plugin_keys:Array.isArray(input.requestedPluginKeys)?input.requestedPluginKeys:[],
    is_preferred:input.preferred===true,
    preferred_at:input.preferred===true?now:null,
  };
  return savePluginOAuthGrant(env,{
    accountId:ownerId,pluginId:plugin.id,installationId:installation.id,
    grantKind:"provider",providerKey:PROVIDER,providerAccountId:id,
    clientId,resourceUrl:"https://api.cloudflare.com/client/v4/",
    issuerUrl:"https://dash.cloudflare.com",
    credentials:{
      access_token:clean(input.accessToken),
      refresh_token:refreshToken,
      token_type:"Bearer",
      expires_at:expiresAt,
      scopes,
      metadata:meta,
    },
    scopes,expiresAt,metadata:meta,
    resourceScope:{provider_account_id:id,account_label:meta.display,is_preferred:meta.is_preferred},
  },{previousScopesJson:existing?.scopes_json ?? null});
}

async function refreshGrant(env,ownerId,grant,options={}) {
  const clientId=await requireClientId(env);
  if (!clientId || clean(grant.client_id)!==clientId) return {ok:false,error:"cloudflare_oauth_client_mismatch"};
  if (Number(grant.installation_enabled ?? 1)!==1 || grant.setup_status==="disabled") {
    const error=new Error("cloudflare_connection_disabled");
    error.code="cloudflare_connection_disabled";
    throw error;
  }
  return withPluginOAuthRefreshLease(env,grant,(current)=>
    spendRefreshToken(env,current,clientId,options,current.credentials_ciphertext!==grant.credentials_ciphertext));
}

/** Runs only while holding the grant's refresh lease. */
async function spendRefreshToken(env,grant,clientId,options,replaced) {
  let credentials;
  try { credentials=await getPluginOAuthCredentials(env,grant); }
  catch { return {ok:false,error:"cloudflare_credential_unavailable"}; }
  const usableUntil=Number(credentials.expires_at||grant.expires_at||0);
  if (replaced && clean(credentials.access_token) && usableUntil>Math.floor(Date.now()/1000)+120) {
    return {ok:true,credentials,grantedScopes:parseScopes(grant),expiresAt:usableUntil};
  }
  const refreshToken=clean(credentials.refresh_token);
  if (!refreshToken) {
    await markPluginOAuthGrantRefreshFailure(env,grant,"CLOUDFLARE_REFRESH_TOKEN_MISSING",{authError:true});
    return {ok:false,error:"cloudflare_reconnect_required"};
  }
  let response;
  try {
    response=await (options.fetchImpl||fetch)(TOKEN_URL,{
      method:"POST",
      headers:{"content-type":"application/x-www-form-urlencoded",accept:"application/json"},
      redirect:"error",
      signal:AbortSignal.timeout(15000),
      body:new URLSearchParams({grant_type:"refresh_token",refresh_token:refreshToken,client_id:clientId}),
    });
  } catch {
    await markPluginOAuthGrantRefreshFailure(env,grant,"CLOUDFLARE_REFRESH_UNAVAILABLE",{authError:false});
    return {ok:false,error:"cloudflare_token_refresh_failed"};
  }
  const tokens=await response.json().catch(()=>({}));
  if (!response.ok || !clean(tokens.access_token)) {
    const invalid=["invalid_grant","bad_refresh_token","expired_token"].includes(tokens.error);
    await markPluginOAuthGrantRefreshFailure(env,grant,invalid?"CLOUDFLARE_REFRESH_REVOKED":"CLOUDFLARE_REFRESH_UNAVAILABLE",{
      authError:invalid,message:tokens.error_description||tokens.error||("http_"+response.status),
    });
    return {ok:false,error:invalid?"cloudflare_reconnect_required":"cloudflare_token_refresh_failed"};
  }
  const nextScopes=reconcileCloudflareRefreshScopes(parseScopes(grant),tokens);
  const now=Math.floor(Date.now()/1000);
  const expiresAt=tokens.expires_in?now+Number(tokens.expires_in):null;
  const updated=await updatePluginOAuthGrantCredentials(env,grant,{
    ...credentials,
    access_token:clean(tokens.access_token),
    refresh_token:clean(tokens.refresh_token)||refreshToken,
    expires_at:expiresAt,
    scopes:nextScopes,
  },{scopes:nextScopes,expiresAt});
  if (!updated || updated.revoked_at || Number(updated.installation_enabled ?? 1)!==1 || updated.setup_status==="disabled" || clean(updated.client_id)!==clientId) {
    return {ok:false,error:"cloudflare_connection_changed"};
  }
  // Return the committed row, not the pre-lease grant or a refresh response
  // superseded by a concurrent authorization.
  const persisted=await getPluginOAuthCredentials(env,updated);
  await markPluginOAuthGrantRefreshSuccess(env,updated);
  return {ok:true,credentials:persisted,grantedScopes:parseScopes(updated),expiresAt:persisted.expires_at??updated.expires_at};
}

async function resolveAccessToken(env,ownerId,options={}) {
  const selection=clean(options.connectionId||options.accountId||options.cloudflareAccountId);
  const requested=accountId(selection);
  if (selection&&!requested) throw Object.assign(new Error("cloudflare_account_identifier_required"),{code:"cloudflare_account_identifier_required"});
  const rows=await listRows(env,ownerId,options);
  if (!rows.length) return null;
  let grant=requested?rows.find(row=>accountId(row.provider_account_id)===requested):null;
  if (requested&&!grant) return null;
  if (!grant) {
    grant=rows.find(row=>accountRecord(row).preferred) || null;
    if (!grant && rows.length===1) grant=rows[0];
    if (!grant && options.allowLatestFallback===true) grant=rows[0];
    if (!grant) {
      const error=new Error("cloudflare_account_selection_required");
      error.code="cloudflare_account_selection_required";
      error.accounts=rows.map(accountRecord);
      throw error;
    }
  }
  if (Number(grant.installation_enabled ?? 1)!==1 || grant.setup_status==="disabled") {
    throw Object.assign(new Error("cloudflare_connection_disabled"),{code:"cloudflare_connection_disabled"});
  }
  let grantedScopes=parseScopes(grant);
  let credentials;
  try { credentials=await getPluginOAuthCredentials(env,grant); }
  catch { return null; }
  const now=Math.floor(Date.now()/1000);
  const expiresAt=Number(credentials.expires_at||grant.expires_at||0);
  if (expiresAt && expiresAt<=now+120) {
    const refreshed=await refreshGrant(env,ownerId,grant,options);
    if (!refreshed.ok) {
      const error=new Error(refreshed.error);
      error.code=refreshed.error;
      throw error;
    }
    credentials=refreshed.credentials;
    grantedScopes=refreshed.grantedScopes;
  }
  return {
    bearerToken:clean(credentials.access_token),
    accountId:accountId(grant.provider_account_id),
    source:"oauth_connection",
    connectionId:accountId(grant.provider_account_id),
    grantedScopes,
    expiresAt:credentials.expires_at==null?null:Number(credentials.expires_at),
    accountLabel:clean(credentials.metadata?.display||metadata(grant).display||grant.provider_account_id),
    provider:PROVIDER,
  };
}

async function saveState(env,input) {
  const registration=await resolveCloudflareProviderClient(env);
  if (!registration || registration.clientId!==clean(input.clientId) || registration.redirectUri!==input.redirectUri) throw new Error("cloudflare_oauth_registration_mismatch");
  const plugin=await env.DB.prepare(
    "SELECT id FROM agentsam_plugins WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth' LIMIT 1",
  ).bind(PLUGIN_KEY,PROVIDER).first();
  if (!plugin?.id) throw new Error("cloudflare_oauth_plugin_not_registered");
  const stateHash=await hashState(input.state);
  return savePluginOAuthState(env,{
    stateHash,accountId:input.ownerId,pluginId:plugin.id,providerKey:PROVIDER,
    clientId:registration.clientId,
    verifier:input.verifier,
    scopes:input.metadata?.requested_scopes||[],
    resourceUrl:"https://api.cloudflare.com/client/v4/",
    redirectUri:input.redirectUri,
    sourceClient:"web",
    expiresAt:Math.floor(Date.now()/1000)+600,
    flowKind:"provider",
    payload:{return_to:input.returnTo,metadata:input.metadata||{},oauth_owner:"agentsam-plugin",oauth_client_id:registration.clientId},
    metadata:{plugin_key:PLUGIN_KEY},
  });
}

async function consumeState(env,state) {
  const stateHash=await hashState(state);
  const consumed=await consumePluginOAuthState(env,stateHash);
  if (!consumed || consumed.row.flow_kind!=="provider" || consumed.row.provider_key!==PROVIDER) return null;
  return {
    owner_id:consumed.row.account_id,
    account_id:consumed.row.account_id,
    code_verifier:consumed.payload?.verifier,
    return_to:consumed.payload?.return_to||"",
    metadata:consumed.payload?.metadata||{},
    created_at:consumed.row.created_at,
    plugin_id:consumed.row.plugin_id,
    client_id:consumed.row.client_id,
    redirect_uri:consumed.row.redirect_uri,
  };
}

async function setPreferred(env,ownerId,requestedAccountId) {
  const id=accountId(requestedAccountId);
  if (!id) return {ok:false,error:"cloudflare_account_identifier_required"};
  const rows=await listRows(env,ownerId);
  const selected=rows.find(row=>accountId(row.provider_account_id)===id);
  if (!selected) return {ok:false,error:"cloudflare_account_not_found"};
  const timestamp=Math.floor(Date.now()/1000);
  for (const row of rows) {
    const preferred=accountId(row.provider_account_id)===id;
    // Set only these keys: rewriting the whole column would drop a live refresh lease.
    await env.DB.prepare(
      "UPDATE agentsam_plugin_oauth_grants SET metadata_json=json_set(COALESCE(metadata_json,'{}'),'$.is_preferred',json(?),'$.preferred_at',?),updated_at=? WHERE id=? AND account_id=?",
    ).bind(preferred?"true":"false",preferred?timestamp:null,timestamp,row.id,ownerId).run();
  }
  return {ok:true,connectionId:id};
}

async function revoke(env,ownerId,requestedAccountId) {
  const rows=await listRows(env,ownerId);
  let selected=accountId(requestedAccountId)?rows.find(row=>accountId(row.provider_account_id)===accountId(requestedAccountId)):null;
  if (!requestedAccountId) {
    selected=rows.find(row=>accountRecord(row).preferred)||(rows.length===1?rows[0]:null);
    if (!selected && rows.length>1) return {ok:false,error:"cloudflare_account_selection_required"};
  }
  if (!selected) return {ok:false,error:"cloudflare_account_not_found"};
  return revokePluginOAuthGrant(env,ownerId,selected.installation_id);
}

export function createCloudflarePluginOAuthStore(env, options = {}) {
  let registration;
  const store={
    resolveOAuthClient:()=>registration??=(readRegisteredCloudflareClient(env)),
    listConnections:(ownerId,options)=>listConnections(env,ownerId,options),
    loadConnection:(ownerId,options)=>loadConnection(env,ownerId,options),
    getActiveGrantedScopes:async({ownerId,providerKey,accountIdentifier,oauthClientId}={})=>{
      if (providerKey!==PROVIDER) return [];
      const clientId=(await resolveCloudflareProviderClient(env))?.clientId;
      if (!clientId || (oauthClientId && clean(oauthClientId)!==clientId)) return null;
      const grant=await getPluginOAuthGrantByProviderAccount(
        env,ownerId,PROVIDER,accountIdentifier,{pluginKey:PLUGIN_KEY,clientId},
      );
      if (!grant) return [];
      return parseScopes(grant);
    },
    saveState:(input)=>saveState(env,input),
    consumeState:(state)=>consumeState(env,state),
    recordCallbackOutcome:async(state,ownerId,status,stage,code=null)=>{
      await env.DB.prepare(`UPDATE agentsam_plugin_oauth_states
        SET metadata_json=json_set(metadata_json,
          '$.callback_status',?,'$.callback_stage',?,'$.callback_error_code',?)
        WHERE state_hash=? AND account_id=? AND provider_key=? AND consumed_at IS NOT NULL`)
        .bind(status,stage,code,await hashState(state),ownerId,PROVIDER).run();
    },
    saveGrant:async(input)=>{
      const selected=accountId(input.accountId);
      let authorized=[];
      if (selected && input.accountIdVerified === true) {
        authorized=[{id:selected,name:clean(input.accountDisplay||input.metadata?.display)||selected}];
      } else {
        const listed=await listAuthorizedCloudflareAccounts(input.accessToken,input.fetchImpl||fetch);
        if (!listed.ok) return {ok:false,error:listed.error};
        authorized=selected?listed.accounts.filter(row=>row.id===selected):listed.accounts;
        if (selected&&!authorized.length) return {ok:false,error:"cloudflare_account_not_authorized"};
      }
      if (!authorized.length) return {ok:false,error:"cloudflare_account_identifier_required"};
      const grants=[];
      for (const account of authorized) {
        const grant=await saveGrant(env,input,account);
        grants.push(grant);
      }
      const needsSelection=!selected&&grants.length>1;
      const selectedGrant=grants[0];
      if (!needsSelection) {
        const preference=await setPreferred(env,input.ownerId,selectedGrant.provider_account_id);
        if (!preference.ok) return preference;
      }
      try {
        const { materializeCloudflarePlugin }=await import("./plugin-registry.js");
        await materializeCloudflarePlugin(env,input.ownerId,{...options,explicitAuthorization:true});
      } catch {
        return {ok:false,error:"cloudflare_installation_sync_failed"};
      }
      if (needsSelection) {
        return {ok:true,account_selection_required:true,accounts:grants.map(row=>accountRecord(row))};
      }
      return {
        ok:true,accountId:selectedGrant.provider_account_id,
        connectionId:selectedGrant.provider_account_id,
        scopes:parseScopes(selectedGrant),
        status:"connected",
      };
    },
    reconcileExistingGrant:async ownerId=>{
      const { materializeCloudflarePlugin }=await import("./plugin-registry.js");
      return materializeCloudflarePlugin(env,ownerId,{...options,force:true});
    },
    setPreferred:(ownerId,id)=>setPreferred(env,ownerId,id),
    revoke:(ownerId,id)=>revoke(env,ownerId,id),
    resolveAccessToken:(ownerId,options)=>resolveAccessToken(env,ownerId,options),
    refreshGrant:(ownerId,grant,options)=>refreshGrant(env,ownerId,grant,options),
  };
  env={...env,pluginOAuthStore:store};
  return store;
}

export function withCloudflarePluginOAuthStore(env) {
  return Object.assign({},env || {},{
    pluginOAuthStore:createCloudflarePluginOAuthStore(env),
  });
}
