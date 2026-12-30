/** Studio-owned public MCP OAuth 2.1 PKCE broker. No OAuth credentials enter the WebView. */
import {
  consumePluginOAuthState,
  getPluginOAuthCredentials,
  getPluginOAuthGrant,
  markPluginOAuthGrantRefreshFailure,
  markPluginOAuthGrantRefreshSuccess,
  revokePluginOAuthGrant,
  savePluginOAuthGrant,
  savePluginOAuthState,
  updatePluginOAuthGrantCredentials,
  withPluginOAuthRefreshLease,
} from './plugin-oauth-store.js';
import { fetchPluginResource } from './plugin-discovery.js';
import { entryFromDefinition, genericToolPermission } from './plugin-entry.js';
import { discoverMcpAuth } from './mcp-discovery.js';
import { listRemoteMcpTools, callRemoteMcpTool } from './plugin-mcp-client.js';
import { cloudflareMcpConsentCeiling, validateStateBoundOAuthScopes } from './plugin-oauth-state-bound.js';
import { invalidatePendingPluginOAuthStatesStatement } from './plugin-oauth-state-lifecycle.js';

const MAX_JSON=48_000;
const now=()=>Math.floor(Date.now()/1000);
const bytes=()=>crypto.getRandomValues(new Uint8Array(32));
const base64url=bytes=>btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
async function digest(value){
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))));
}
function fail(code){const error=new Error(code);error.code=code;throw error}
const boundFetch=(env,fetcher)=>(url,options={})=>fetchPluginResource(env,url,options,fetcher);
async function httpJson(url,options={},fetcher=fetch){
  // Cloudflare Workers does not support redirect:'error'; fail closed on manual redirects.
  const response=await fetcher(url,{...options,redirect:'manual',signal:AbortSignal.timeout(10000)});
  if((response.status>=300&&response.status<400)||response.type==='opaqueredirect')fail('plugin_oauth_redirect_rejected');
  if(Number(response.headers.get('content-length')||0)>MAX_JSON)fail('plugin_oauth_response_too_large');
  const body=await response.text();
  if(body.length>MAX_JSON)fail('plugin_oauth_response_too_large');
  let parsed;try{parsed=JSON.parse(body)}catch{fail('plugin_oauth_invalid_json')}
  if(!response.ok){
    const code='plugin_oauth_upstream_'+response.status;
    const oauthError=['invalid_grant','bad_refresh_token','expired_token'].includes(parsed?.error)?parsed.error:undefined;
    throw Object.assign(new Error(code),{code,oauthError});
  }
  return parsed;
}
/** Trust the first-party plugin resource's own advertised OAuth issuer. */
async function oauthServer(resource,fetcher=fetch,{
  allowMissingUserinfo=false,standard=false,resourceMetadataUrl,authorizationServerMetadataUrl,expectedIssuer,
}={}){
  if(standard){
    const found=await discoverMcpAuth(resource,fetcher,{
      resourceMetadataUrl,authorizationServerMetadataUrl,expectedIssuer,
    });
    if(found.resource!==resource)fail('plugin_oauth_issuer_untrusted');
    if(!found.server.userinfo&&!allowMissingUserinfo)fail('plugin_oauth_userinfo_missing');
    return {...found.server,resourceScopes:found.scopes,resourceDefaultScopes:found.defaultScopes};
  }
  let origin;
  try{
    const parsed=new URL(resource);
    if(parsed.protocol!=='https:'||parsed.username||parsed.password||parsed.hash||parsed.search)fail('plugin_oauth_resource_invalid');
    origin=parsed.origin;
  }catch{fail('plugin_oauth_resource_invalid')}
  const resourceMeta=await httpJson(origin+'/.well-known/oauth-protected-resource',{
    headers:{accept:'application/json'},
  },fetcher);
  if(resourceMeta.resource!==resource||!Array.isArray(resourceMeta.authorization_servers)
    ||resourceMeta.authorization_servers.length!==1
    ||resourceMeta.authorization_servers[0]!==origin)fail('plugin_oauth_issuer_untrusted');
  const metadata=await httpJson(origin+'/.well-known/oauth-authorization-server',{
    headers:{accept:'application/json'},
  },fetcher);
  if(metadata.issuer!==origin||!metadata.code_challenge_methods_supported?.includes('S256')
    ||!metadata.grant_types_supported?.includes('authorization_code'))fail('plugin_oauth_metadata_invalid');
  for(const key of ['authorization_endpoint','token_endpoint','registration_endpoint']){
    const endpoint=metadata[key];
    try{if(new URL(endpoint).origin!==origin||new URL(endpoint).protocol!=='https:')fail('plugin_oauth_metadata_invalid')}
    catch{fail('plugin_oauth_metadata_invalid')}
  }
  const userinfo=metadata.userinfo_endpoint||null;
  if(userinfo){
    try{if(new URL(userinfo).origin!==origin||new URL(userinfo).protocol!=='https:')fail('plugin_oauth_metadata_invalid')}
    catch{fail('plugin_oauth_metadata_invalid')}
  }else if(!allowMissingUserinfo){
    fail('plugin_oauth_userinfo_missing');
  }
  const tokenEndpointAuthMethodsSupported=Array.isArray(metadata.token_endpoint_auth_methods_supported)
    ? metadata.token_endpoint_auth_methods_supported.map(String) : ['none'];
  return {issuer:origin,authorization:metadata.authorization_endpoint,
    token:metadata.token_endpoint,registration:metadata.registration_endpoint,userinfo,
    tokenEndpointAuthMethodsSupported,resourceScopes:Array.isArray(resourceMeta.scopes_supported)?resourceMeta.scopes_supported:[]};
}
/** The entry is derived from the installed plugin's own definition row. */
function catalogEntry(installed){return entryFromDefinition(installed)}
export async function getOwnedCatalogPlugin(db,accountId,pluginId){
  if(!/^plg_[a-z0-9]+$/i.test(pluginId))fail('plugin_id_invalid');
  const row=await db.prepare(
    `SELECT p.*, i.id AS installation_id, i.account_id, i.instance_key AS installation_key, i.enabled AS is_enabled, i.setup_status, i.secret_ref
     FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id
     WHERE p.id = ? AND i.account_id = ? AND i.instance_key = 'catalog-v1' LIMIT 1`
  ).bind(pluginId,accountId).first();
  if(!row)fail('plugin_installation_not_found');
  return row;
}
export async function getOwnedCatalogPluginByKey(db,accountId,pluginKey){
  if(typeof pluginKey!=='string'||! /^[a-z0-9][a-z0-9._-]{1,127}$/i.test(pluginKey))fail('plugin_key_invalid');
  const row=await db.prepare(
    `SELECT p.*, i.id AS installation_id, i.account_id, i.instance_key AS installation_key, i.enabled AS is_enabled, i.setup_status, i.secret_ref
     FROM agentsam_plugin_installations i JOIN agentsam_plugins p ON p.id = i.plugin_id
     WHERE p.plugin_key = ? AND i.account_id = ? AND i.instance_key = 'catalog-v1' LIMIT 1`
  ).bind(pluginKey,accountId).first();
  if(!row)fail('plugin_installation_not_found');
  return row;
}
function scopesFor(entry,allowWrites,advertisedScopes=[],defaultScopes=[]){
  if(entry.generic){
    if(entry.oauthScopes.length)return entry.oauthScopes;
    if(['agentsam_capabilities','agentsam_tool_capabilities'].includes(entry.scopeSource)){
      const supported=[...new Set(advertisedScopes)];
      const defaults=[...new Set(defaultScopes)];
      if(!supported.length)fail('plugin_oauth_capabilities_unavailable');
      if(!defaults.length||defaults.some(scope=>!supported.includes(scope)))fail('plugin_oauth_default_scopes_unavailable');
      // Request the complete account-authorized capability set. The issuer's
      // consent UI preselects read scopes and leaves mutating scopes unchecked,
      // so the user makes one permission decision in the canonical consent flow.
      return supported;
    }
    // First-party MCP servers without a dynamic capability scope source must
    // request the scopes they explicitly advertise for their protected resource.
    if(entry.firstParty&&!entry.scopeSource&&Array.isArray(advertisedScopes))return [...new Set(advertisedScopes)];
    return [];
  }
  return allowWrites ? entry.oauthScopes : entry.readOnlyScopes;
}
function codeVerifier(){return base64url(bytes())}
async function registerOAuthClient(server,redirectUri,scope,logoUri,fetcher=fetch){
  const response=await httpJson(server.registration,{
    method:'POST',
    headers:{'content-type':'application/json',accept:'application/json'},
    body:JSON.stringify({
      client_name:'AgentSam',
      ...(logoUri ? {logo_uri:logoUri} : {}),
      redirect_uris:[redirectUri],
      application_type:'web',
      token_endpoint_auth_method:'none',
      grant_types:['authorization_code','refresh_token'],
      response_types:['code'],
      ...(scope.length?{scope:scope.join(' ')}:{}),
    }),
  },fetcher);
  if(typeof response.client_id!=='string'||!/^[-A-Za-z0-9._:]{6,250}$/.test(response.client_id))fail('plugin_oauth_registration_invalid');
  const tokenEndpointAuthMethod=typeof response.token_endpoint_auth_method==='string'
    ? response.token_endpoint_auth_method
    : (typeof response.client_secret==='string' ? 'client_secret_post' : 'none');
  if(!server.tokenEndpointAuthMethodsSupported.includes(tokenEndpointAuthMethod)
    ||!['none','client_secret_post'].includes(tokenEndpointAuthMethod))fail('plugin_oauth_client_auth_method_unsupported');
  const clientSecret=typeof response.client_secret==='string'&&response.client_secret.length<=1024
    ? response.client_secret : null;
  if(tokenEndpointAuthMethod==='client_secret_post'&&!clientSecret)fail('plugin_oauth_registration_secret_missing');
  return {clientId:response.client_id,clientSecret,tokenEndpointAuthMethod};
}
export async function beginPluginOAuth(env,accountId,pluginId,options={},fetcher=fetch){
  const installed=await getOwnedCatalogPlugin(env.DB,accountId,pluginId);
  const entry=catalogEntry(installed);
  if(entry.authType==='none')fail('plugin_oauth_not_required');
  const pluginFetch=boundFetch(env,fetcher);
  const stateBound=entry.identityMode==='oauth_state_bound';
  const server=await oauthServer(entry.oauthResource,pluginFetch,{
    allowMissingUserinfo:stateBound,standard:entry.standard,
    resourceMetadataUrl:entry.resourceMetadataUrl,
    authorizationServerMetadataUrl:entry.authorizationServerMetadataUrl,
    expectedIssuer:entry.oauthIssuer,
  });
  const scopes=scopesFor(entry,options.allowWrites===true,server.resourceScopes,server.resourceDefaultScopes);
  const providerSelectedScopeCeiling=cloudflareMcpConsentCeiling(entry,server,scopes);
  const redirectUri=options.callbackUrl;
  if(typeof redirectUri!=='string'||!redirectUri.startsWith('https://')
    ||new URL(redirectUri).pathname!=='/api/plugins/oauth/callback')fail('plugin_oauth_callback_untrusted');
  const client=await registerOAuthClient(server,redirectUri,scopes,entry.publisherIconUrl,pluginFetch);
  const state=codeVerifier();
  const hash=await digest(state);
  const verifier=codeVerifier();
  const challenge=await digest(verifier);
  await savePluginOAuthState(env,{
    stateHash:hash,accountId,pluginId,installationId:installed.installation_id,
    providerKey:installed.provider_key,clientId:client.clientId,verifier,
    payload:{
      clientSecret:client.clientSecret,
      tokenEndpointAuthMethod:client.tokenEndpointAuthMethod,
      identityMode:entry.identityMode,
      standard:entry.standard,
      resourceMetadataUrl:entry.resourceMetadataUrl,
      authorizationServerMetadataUrl:entry.authorizationServerMetadataUrl,
      oauthIssuer:entry.oauthIssuer,
      ...(providerSelectedScopeCeiling ? {providerSelectedScopeCeiling} : {}),
    },
    scopes,resourceUrl:entry.oauthResource,redirectUri,
    sourceClient:options.desktop===true?'desktop':'web',
    expiresAt:now()+600,flowKind:'remote_plugin',
    metadata:{plugin_key:installed.plugin_key,identity_mode:entry.identityMode},
  });

  const url=new URL(server.authorization);
  for(const [key,value] of Object.entries({
    client_id:client.clientId,response_type:'code',redirect_uri:redirectUri,
    ...(scopes.length?{scope:scopes.join(' ')}:{}),
    resource:entry.oauthResource,state,code_challenge:challenge,code_challenge_method:'S256',
  }))url.searchParams.set(key,value);

  if(!stateBound){
    // First-party plugins use the verified Studio handoff. External OAuth
    // providers instead bind the grant to this account through the one-time
    // state + PKCE transaction; they do not receive AgentSam identity data.
    if(!env.STUDIO_HANDOFF_SECRET || env.STUDIO_HANDOFF_SECRET.length<48)
      fail('plugin_studio_sso_unavailable');
    const identity=await env.DB.prepare(
      'SELECT id,email,display_name FROM accounts WHERE id=? LIMIT 1'
    ).bind(accountId).first();
    if(!identity||identity.id!==accountId)fail('plugin_studio_identity_missing');
    const handoff=await httpJson(server.issuer+'/oauth/studio/handoff',{
      method:'POST',headers:{
        'content-type':'application/json',
        'x-agentsam-studio-handoff-secret':env.STUDIO_HANDOFF_SECRET,
      },
      body:JSON.stringify({
        user_id:accountId,
        display_name:identity.display_name||'AgentSam account',
        email:identity.email||undefined,
        client_id:client.clientId,redirect_uri:redirectUri,
        resource:entry.oauthResource,scope:scopes.join(' '),
        code_challenge:challenge,state,
      }),
    },pluginFetch);
    if(typeof handoff.login_hint!=='string'||! /^[A-Za-z0-9_-]{40,80}$/.test(handoff.login_hint))
      fail('plugin_studio_handoff_invalid');
    url.searchParams.set('login_hint',handoff.login_hint);
  }
  return {authorize_url:url.toString(),status:'authorization_required',plugin_key:installed.plugin_key};
}
// Every plugin, including AgentSam Remote Control, resolves its token endpoint
// from the protected-resource and authorization-server metadata it registered.
// The host may route same-origin requests internally, but OAuth semantics remain
// identical for first-party, third-party and user-created MCP integrations.
async function exchangeCode(pending,oauthState,code,fetcher,entry){
  const server=await oauthServer(pending.resource_url,fetcher,{
    allowMissingUserinfo:oauthState.identityMode==='oauth_state_bound',standard:oauthState.standard===true,
    resourceMetadataUrl:oauthState.resourceMetadataUrl,
    authorizationServerMetadataUrl:oauthState.authorizationServerMetadataUrl,
    expectedIssuer:oauthState.oauthIssuer,
  });
  if(oauthState.providerSelectedScopeCeiling){
    const advertised=cloudflareMcpConsentCeiling(entry,server,JSON.parse(pending.scopes_json||'[]'));
    if(!advertised||oauthState.providerSelectedScopeCeiling.some(scope=>!advertised.includes(scope)))
      fail('plugin_oauth_scope_ceiling_changed');
  }
  const body=new URLSearchParams({
    grant_type:'authorization_code',client_id:pending.client_id,code,
    code_verifier:oauthState.verifier,redirect_uri:pending.redirect_uri,resource:pending.resource_url,
  });
  if(oauthState.tokenEndpointAuthMethod==='client_secret_post'){
    if(!oauthState.clientSecret)fail('plugin_oauth_client_secret_missing');
    body.set('client_secret',oauthState.clientSecret);
  }
  return httpJson(server.token,{
    method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body.toString(),
  },fetcher);
}
async function identityFor(payload,pending,entry,fetcher,env,consentCeiling=null){
  const requested=JSON.parse(pending.scopes_json||'[]');
  if(entry.standard){
    // Standard servers may legitimately grant fewer scopes than requested (RFC 6749 3.3).
    const tokenScopes=validateStateBoundOAuthScopes(payload,requested,consentCeiling);
    if(entry.firstParty){
      const server=await oauthServer(entry.oauthResource,fetcher,{
        allowMissingUserinfo:true,standard:true,
        resourceMetadataUrl:entry.resourceMetadataUrl,
        authorizationServerMetadataUrl:entry.authorizationServerMetadataUrl,
        expectedIssuer:entry.oauthIssuer,
      });
      if(entry.pluginKey==='agentsam-rc'){
        const {verifyHostedRcGrant}=await import('./rc-product-host.js');
        const verified=await verifyHostedRcGrant(env,server.issuer,payload.access_token,pending,tokenScopes);
        if(verified!==undefined)return verified;
      }
      if(server.userinfo){
        const info=await httpJson(server.userinfo,{headers:{authorization:`Bearer ${payload.access_token}`,accept:'application/json'}},fetcher);
        if(info.sub!==pending.account_id||info.audience!==pending.resource_url)fail('plugin_oauth_identity_mismatch');
        const userScopes=Array.isArray(info.scopes)?[...new Set(info.scopes.filter(scope=>typeof scope==='string'))]:tokenScopes;
        if(tokenScopes.length&&userScopes.some(scope=>!tokenScopes.includes(scope)))fail('plugin_oauth_scope_mismatch');
        return userScopes.length?userScopes:tokenScopes;
      }
    }
    return tokenScopes;
  }
  if(entry.identityMode==='oauth_state_bound'){
    // The OAuth callback state and PKCE verifier are bound to the authenticated
    // AgentSam account. A provider userinfo endpoint is not required; the
    // provider's token response scopes are checked against the exact request.
    return validateStateBoundOAuthScopes(payload,requested);
  }
  const server=await oauthServer(pending.resource_url,fetcher);
  if(!server.userinfo)fail('plugin_oauth_userinfo_missing');
  const info=await httpJson(server.userinfo,{
    headers:{authorization:'Bearer '+payload.access_token,accept:'application/json'},
  },fetcher);
  if(info.sub!==pending.account_id||info.audience!==pending.resource_url)fail('plugin_oauth_identity_mismatch');
  const granted=Array.isArray(info.scopes)?info.scopes:[];
  if(!requested.every(scope=>granted.includes(scope)))fail('plugin_oauth_scope_missing');
  return granted;
}
// These first-party GitHub operation names belong to the GitHub connector,
// not the legacy account-scoped InnerAnimalMedia MCP projection. Keep the
// account's independent IAM MCP grant and all unrelated remote tools intact.
export function isLegacyGithubProjection(pluginKey,toolKey){
  return pluginKey==='inneranimalmedia-mcp-server' && typeof toolKey==='string'
    && toolKey.startsWith('agentsam_github_');
}
function checkedTools(tools,entry,granted){
  tools=tools.filter(tool=>!isLegacyGithubProjection(entry.pluginKey,tool.name));
  if(entry.generic){
    // No curated allow-list: register what the server advertises; MCP annotations
    // decide approval (readOnlyHint true => read, anything else => write + approval).
    return tools.filter(tool=>tool.inputSchema&&typeof tool.inputSchema==='object')
      .map(tool=>({...tool,permission:{...genericToolPermission(tool),requiredScopes:[]}}));
  }
  const allow=new Map(entry.toolPermissions.map(permission=>[permission.id,permission]));
  const result=[];
  for(const tool of tools){
    const permission=allow.get(tool.name);
    if(!permission)continue; // shared public MCP tools are never registered unless published for this plugin
    const remote=tool?._meta?.securitySchemes?.find(s=>s.type==='oauth2');
    if(!remote||!Array.isArray(remote.scopes)||remote.scopes.length===0
      ||remote.scopes.some(scope=>!permission.scopes.includes(scope))
      ||tool.annotations?.readOnlyHint!==permission.readOnly)fail('plugin_oauth_tool_permissions_changed');
    if(!remote.scopes.every(scope=>granted.includes(scope)))continue;
    if(!tool.inputSchema||typeof tool.inputSchema!=='object')fail('plugin_oauth_tool_schema_missing');
    result.push({...tool,permission:{...permission,requiredScopes:[...remote.scopes]}});
  }
  if(result.length===0)fail('plugin_oauth_no_authorized_tools');
  return result;
}
function toolStatements(db,entry,installed,accountId,tools,authorization=null){
  const statements=[];
  for(const tool of tools){
    const name='remote_'+installed.id+'_'+tool.name.replace(/[^a-z0-9_]/gi,'_');
    const id='ast_'+crypto.randomUUID().replaceAll('-','').slice(0,16);
    const isWrite=!tool.permission.readOnly;
    const columns=`id,account_id,plugin_key,plugin_id,tool_key,tool_name,display_name,tool_category,
      description,input_schema,output_schema,handler_config,intent_tags,
      risk_level,is_active,connector_visible,
      connector_access_class,dispatch_target,handler_key,created_at,updated_at`;
    const values=[
      id,accountId,installed.plugin_key,installed.id,tool.name,name,
      String(tool.title||tool.permission.title||tool.name).slice(0,140),'integrations',
      String(tool.description||'').slice(0,700),JSON.stringify(tool.inputSchema),
      tool.outputSchema?JSON.stringify(tool.outputSchema):null,
      JSON.stringify({remote_tool:tool.name,server_url:entry.endpointUrl,required_scopes:tool.permission.requiredScopes||tool.permission.scopes,...(entry.generic?{generic:true}:{})}),
      JSON.stringify([installed.plugin_key]),isWrite?'high':'low',
      1,1,isWrite?'write':'read','mcp',tool.name,
    ];
    if(authorization){
      statements.push(db.prepare(`INSERT INTO agentsam_tools (${columns})
        SELECT ${values.map(()=>'?').join(',')},unixepoch(),unixepoch()
        WHERE ${authorization.sql}`).bind(...values,...authorization.args));
    }else{
      statements.push(db.prepare(`INSERT INTO agentsam_tools (${columns})
        VALUES (${values.map(()=>'?').join(',')},unixepoch(),unixepoch())`).bind(...values));
    }
  }
  return statements;
}
async function finishAuthorizedConnection(env,pending,payload,oauthState,stateHash,fetcher=fetch){
  const healthStartedAtMs=Date.now();
  if(typeof payload.access_token!=='string'||payload.access_token.length<20)fail('plugin_oauth_access_missing');
  const installed=await getOwnedCatalogPlugin(env.DB,pending.account_id,pending.plugin_id);
  const entry=catalogEntry(installed);
  if(entry.oauthResource!==pending.resource_url
    ||entry.identityMode!==(oauthState.identityMode||'studio_handoff'))fail('plugin_oauth_resource_changed');
  if(pending.installation_id && pending.installation_id!==installed.installation_id)fail('plugin_oauth_installation_changed');
  // The ceiling was sealed when the user started consent and verified against
  // the pinned issuer before code exchange. It is never passed to refresh.
  const consentCeiling=oauthState.providerSelectedScopeCeiling||null;
  const scopes=await identityFor(payload,pending,entry,boundFetch(env,fetcher),env,consentCeiling);
  const listed=await listRemoteMcpTools(entry.endpointUrl,entry.oauthResource,payload.access_token,
    (url,options)=>fetchPluginResource(env,url,options,fetcher));
  const canonicalRegistryPlugin=installed.plugin_key==='agentsam-rc';
  if(canonicalRegistryPlugin && !listed.length)fail('plugin_oauth_no_canonical_tools');
  // AgentSamRC exposes tools already defined in the canonical global registry.
  // Discover them to verify the connection, but never copy them into per-account rows.
  const tools=canonicalRegistryPlugin?[]:checkedTools(listed,entry,scopes);
  const until=now()+Math.min(86400,Math.max(60,Number(payload.expires_in||3600)));
  const oauth=await oauthServer(pending.resource_url,boundFetch(env,fetcher),{
    allowMissingUserinfo:entry.identityMode==='oauth_state_bound',standard:entry.standard,
    resourceMetadataUrl:entry.resourceMetadataUrl,
    authorizationServerMetadataUrl:entry.authorizationServerMetadataUrl,
    expectedIssuer:entry.oauthIssuer,
  });
  await savePluginOAuthGrant(env,{
    accountId:pending.account_id,
    pluginId:pending.plugin_id,
    installationId:installed.installation_id,
    grantKind:'remote_plugin',
    providerKey:installed.provider_key,
    clientId:pending.client_id,
    resourceUrl:pending.resource_url,
    issuerUrl:oauth.issuer,
    credentials:{
      access_token:payload.access_token,
      refresh_token:payload.refresh_token||null,
      client_secret:oauthState.clientSecret||null,
      token_endpoint_auth_method:oauthState.tokenEndpointAuthMethod||'none',
      identity_mode:entry.identityMode,
      expires_at:until,
    },
    scopes,
    expiresAt:until,
    metadata:{identity_mode:entry.identityMode,standard:entry.standard===true},
  },{
    stateHash,
    project(authorization) {
      const statements=[];
      if(!canonicalRegistryPlugin){
        statements.push(
          env.DB.prepare(`DELETE FROM agentsam_tools
            WHERE account_id=? AND plugin_key=? AND ${authorization.sql}`).bind(
            pending.account_id,installed.plugin_key,...authorization.args
          ),
          ...toolStatements(env.DB,entry,installed,pending.account_id,tools,authorization),
        );
      }
      statements.push(env.DB.prepare(`UPDATE agentsam_plugin_installations SET
          config_json=json_remove(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.user_disabled'),
          enabled=1,setup_status='connected',
          composer_visible=COALESCE((SELECT composer_visible FROM agentsam_plugins WHERE id=?),1),
          health_status=?,last_health_at=unixepoch()
          WHERE id=? AND account_id=? AND plugin_id=? AND ${authorization.sql}`).bind(
          pending.plugin_id,listed.length?'unknown':'degraded',
          installed.installation_id,pending.account_id,pending.plugin_id,...authorization.args
        ));
      return statements;
    },
  });
  try { await env.DB.prepare(`INSERT INTO agentsam_plugin_health_checks (
      plugin_id,plugin_key,account_id,environment,check_kind,check_source,status,
      started_at,completed_at,latency_ms,details_json
    ) SELECT p.id,p.plugin_key,?,'production','mcp_ping','manual',?,?,?,?,?
    FROM agentsam_plugins p WHERE p.id=?`).bind(
      pending.account_id,listed.length?'healthy':'degraded',Math.floor(healthStartedAtMs/1000),now(),
      Math.max(0,Date.now()-healthStartedAtMs),
      JSON.stringify({tool_count:listed.length,granted_scopes:scopes,resource_url:pending.resource_url}),
      pending.plugin_id
    ).run(); } catch { /* telemetry cannot invalidate an authorized grant */ }
  return {
    plugin_key:installed.plugin_key,
    registered_tools:canonicalRegistryPlugin?listed.length:tools.length,
    canonical_tool_registry:canonicalRegistryPlugin,
  };
}

/** Connect an explicitly account-added no-auth MCP without creating an OAuth grant. */
export async function connectUnauthenticatedMcp(env,accountId,pluginId,fetcher=fetch){
  const installed=await getOwnedCatalogPlugin(env.DB,accountId,pluginId);
  const entry=catalogEntry(installed);
  if(entry.authType!=='none'||!entry.standard)fail('plugin_mcp_no_auth_not_allowed');
  const listed=await listRemoteMcpTools(entry.endpointUrl,entry.oauthResource,null,
    (url,options)=>fetchPluginResource(env,url,options,fetcher));
  const tools=checkedTools(listed,entry,[]);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agentsam_tools WHERE account_id=? AND plugin_key=?').bind(accountId,installed.plugin_key),
    ...toolStatements(env.DB,entry,installed,accountId,tools),
    env.DB.prepare(`UPDATE agentsam_plugin_installations SET
      config_json=json_remove(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.user_disabled'),
      setup_status='connected',health_status='unknown',
      last_health_at=unixepoch(),last_healthy_at=NULL,consecutive_failures=0,
      last_error_code=NULL,last_error_message=NULL,enabled=1,composer_visible=1,updated_at=unixepoch()
      WHERE plugin_id=? AND account_id=? AND instance_key='catalog-v1'`).bind(pluginId,accountId),
  ]);
  const saved = await getOwnedCatalogPlugin(env.DB,accountId,pluginId);
  return {plugin_key:installed.plugin_key,registered_tools:tools.length,enabled:saved.is_enabled===1};
}
/** Return to the installed plugin identified by Studio's existing D1 registry. */
export function pluginOAuthReturnUrl(callbackUrl,pluginKey,sourceClient='web') {
  const source=new URL(callbackUrl);
  if(source.pathname!=='/api/plugins/oauth/callback')fail('plugin_oauth_callback_invalid');
  if(typeof pluginKey!=='string'||! /^[a-z0-9][a-z0-9_.-]{1,100}$/i.test(pluginKey))
    fail('plugin_oauth_return_plugin_invalid');
  const destination=new URL('/admin/settings/customize',source);
  destination.searchParams.set('view','plugins');
  destination.searchParams.set('plugin',pluginKey);
  destination.searchParams.set('connected',pluginKey);
  if(sourceClient==='desktop') {
    const link=new URL('agentsamstudio://connection/callback');
    // Use a stable provider label; plugin keys may be longer than the native provider limit.
    link.searchParams.set('provider','mcp');
    link.searchParams.set('result','connected');
    link.searchParams.set('to',destination.pathname+destination.search);
    return link.href;
  }
  return destination.href;
}

async function recordPluginOAuthCallbackFailure(env,pending,stage,error,startedAtMs){
  const clean = value => typeof value === "string" ? value.trim() : "";
  const accountId=clean(pending?.account_id);
  const pluginId=clean(pending?.plugin_id);
  const installationId=clean(pending?.installation_id);
  if(!env?.DB||!accountId||!pluginId||!installationId)return;
  const errorCode=clean(error?.code||error?.cause?.code)||`plugin_oauth_${stage}_failed`;
  const status=/(?:timeout|upstream_5|network|fetch|unreachable)/i.test(errorCode)
    ? 'unreachable'
    : /(?:invalid_grant|invalid_client|invalid_scope|token|oauth|pkce|auth|scope)/i.test(errorCode)
      ? 'auth_error' : 'unhealthy';
  const completedAt=now();
  const details=JSON.stringify({stage,source_client:clean(pending.source_client)||'unknown'});
  await env.DB.prepare(`INSERT INTO agentsam_plugin_health_checks (
      plugin_id,plugin_key,account_id,environment,check_kind,check_source,status,
      started_at,completed_at,latency_ms,error_code,error_message,details_json
    )
    SELECT p.id,p.plugin_key,?,'production','oauth_callback','manual',?,?,?,?,?,?,?
    FROM agentsam_plugins p
    JOIN agentsam_plugin_installations i ON i.plugin_id=p.id AND i.account_id=? AND i.id=?
    WHERE p.id=?`)
    .bind(accountId,status,Math.floor(startedAtMs/1000),completedAt,
      Math.max(0,Date.now()-startedAtMs),errorCode.slice(0,120),errorCode.slice(0,240),details,
      accountId,installationId,pluginId).run();
}

export async function completePluginOAuth(env,request,fetcher=fetch){
  const callbackStartedAt=Date.now();
  const url=new URL(request.url);
  const state=url.searchParams.get('state')||'';
  const code=url.searchParams.get('code')||'';
  if(!/^[A-Za-z0-9_-]{30,90}$/.test(state)||!code||code.length>2048)fail('plugin_oauth_callback_invalid');
  const hash=await digest(state);
  const consumed=await consumePluginOAuthState(env,hash);
  if(!consumed)fail('plugin_oauth_state_invalid');
  const pending=consumed.row;
  if(pending.flow_kind!=='remote_plugin')fail('plugin_oauth_state_flow_mismatch');
  const definition=await env.DB.prepare('SELECT provider_key,plugin_key FROM agentsam_plugins WHERE id=? LIMIT 1').bind(pending.plugin_id).first();
  if(!definition||(pending.provider_key && pending.provider_key!==definition.provider_key))fail('plugin_oauth_provider_mismatch');
  const oauthState=consumed.payload;
  let stage='exchange';
  try {
    if(oauthState.providerSelectedScopeCeiling && url.searchParams.get('iss')!==oauthState.oauthIssuer)
      fail('plugin_oauth_issuer_mismatch');
    const entry=oauthState.providerSelectedScopeCeiling
      ? catalogEntry(await getOwnedCatalogPlugin(env.DB,pending.account_id,pending.plugin_id))
      : undefined;
    const token=await exchangeCode(pending,oauthState,code,boundFetch(env,fetcher),entry);
    stage='verify';
    const connected=await finishAuthorizedConnection(env,pending,token,oauthState,hash,fetcher);
    return {...connected,source_client:pending.source_client};
  } catch(error) {
    // Persist a safe stage/error code against the existing installation. Never store
    // authorization codes, PKCE verifiers, access tokens or refresh tokens in health history.
    await recordPluginOAuthCallbackFailure(env,pending,stage,error,callbackStartedAt).catch(()=>null);
    // Surface the provider-neutral OAuth error; stage and installation context
    // are recorded above without exposing authorization codes or credentials.
    throw error;
  }
}

async function readFreshPluginGrant(env,accountId,installationId,previousCiphertext,resourceUrl){
  const latest=await getPluginOAuthGrant(env,accountId,installationId);
  if(!latest||latest.resource_url!==resourceUrl||latest.credentials_ciphertext===previousCiphertext
    ||Number(latest.expires_at||0)<=now()+90)return null;
  const credentials=await getPluginOAuthCredentials(env,latest);
  if(typeof credentials?.access_token!=='string'||!credentials.access_token)return null;
  let scopes=[];
  try{scopes=JSON.parse(latest.scopes_json||'[]')}catch{scopes=[]}
  return {token:credentials.access_token,resource:latest.resource_url,scopes:Array.isArray(scopes)?scopes:[]};
}

export async function getRemotePluginToken(env,accountId,pluginId,fetcher=fetch,held=null){
  const installed=await getOwnedCatalogPlugin(env.DB,accountId,pluginId);
  const entry=catalogEntry(installed);
  if(entry.authType==='none')return {token:null,resource:entry.oauthResource,scopes:[]};
  const grant=held||await getPluginOAuthGrant(env,accountId,installed.installation_id);
  if(!grant||grant.grant_kind!=='remote_plugin')fail('plugin_oauth_not_connected');
  const pluginFetch=boundFetch(env,fetcher);
  const server=await oauthServer(grant.resource_url,pluginFetch,{
    allowMissingUserinfo:entry.identityMode==='oauth_state_bound',standard:entry.standard,
    resourceMetadataUrl:entry.resourceMetadataUrl,
    authorizationServerMetadataUrl:entry.authorizationServerMetadataUrl,
    expectedIssuer:entry.oauthIssuer,
  });
  if(grant.issuer_url!==server.issuer)fail('plugin_oauth_issuer_mismatch');
  const tokens=await getPluginOAuthCredentials(env,grant);
  let grantedScopes=[];
  try{grantedScopes=JSON.parse(grant.scopes_json||'[]')}catch{grantedScopes=[]}
  if(entry.scopeSource==='provider_selected'){
    if(grant.resource_url!==entry.oauthResource)fail('plugin_oauth_resource_changed');
    cloudflareMcpConsentCeiling(entry,server,grantedScopes);
  }
  if(Number(grant.expires_at||0)>now()+90 && tokens.access_token)return {
    token:tokens.access_token,resource:grant.resource_url,scopes:Array.isArray(grantedScopes)?grantedScopes:[],
  };
  if(!held)return withPluginOAuthRefreshLease(env,grant,(current)=>getRemotePluginToken(env,accountId,pluginId,fetcher,current));
  if(!tokens.refresh_token)fail('plugin_oauth_refresh_required');
  const body=new URLSearchParams({
    grant_type:'refresh_token',client_id:grant.client_id,
    refresh_token:tokens.refresh_token,resource:grant.resource_url,
  });
  if(tokens.token_endpoint_auth_method==='client_secret_post'){
    if(!tokens.client_secret)fail('plugin_oauth_client_secret_missing');
    body.set('client_secret',tokens.client_secret);
  }
  let refreshed;
  try{
    refreshed=await httpJson(server.token,{
      method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body.toString(),
    },pluginFetch);
  }catch(error){
    const winner=await readFreshPluginGrant(env,accountId,installed.installation_id,grant.credentials_ciphertext,grant.resource_url).catch(()=>null);
    if(winner)return winner;
    await markPluginOAuthGrantRefreshFailure(env,grant,error?.code||'plugin_oauth_refresh_failed',{
      authError:Boolean(error?.oauthError),
      message:error?.message||error,
    }).catch(()=>null);
    throw error;
  }
  if(typeof refreshed.access_token!=='string')fail('plugin_oauth_refresh_invalid');
  const owner={account_id:accountId,client_id:grant.client_id,resource_url:grant.resource_url,scopes_json:grant.scopes_json};
  const scopes=await identityFor(refreshed,owner,entry,pluginFetch,env);
  const expiresAt=now()+Math.min(86400,Math.max(60,Number(refreshed.expires_in||3600)));
  const nextCredentials={
    ...tokens,
    access_token:refreshed.access_token,
    refresh_token:refreshed.refresh_token||tokens.refresh_token,
    expires_at:expiresAt,
  };
  const stored=await updatePluginOAuthGrantCredentials(env,grant,nextCredentials,{scopes,expiresAt});
  const winningCredentials=stored?await getPluginOAuthCredentials(env,stored):nextCredentials;
  await markPluginOAuthGrantRefreshSuccess(env,stored||grant);
  let winningScopes=scopes;
  try{winningScopes=JSON.parse(stored?.scopes_json||'[]')}catch{}
  return {token:winningCredentials.access_token,resource:grant.resource_url,scopes:Array.isArray(winningScopes)?winningScopes:scopes};
}

/** Register one newly published remote tool for an already-connected installation. */
export async function ensureRemotePluginToolRegistered(env,accountId,pluginId,toolName,fetcher=fetch){
  const installed=await getOwnedCatalogPlugin(env.DB,accountId,pluginId);
  if(isLegacyGithubProjection(installed.plugin_key,toolName))fail('github_use_connected_provider');
  if(installed.is_enabled!==1||installed.setup_status!=='connected')fail('plugin_oauth_not_connected');
  const entry=catalogEntry(installed);
  const grant=await getRemotePluginToken(env,accountId,pluginId,fetcher);
  if(grant.resource!==entry.oauthResource)fail('plugin_oauth_resource_changed');
  const listed=await listRemoteMcpTools(entry.endpointUrl,entry.oauthResource,grant.token,
    (url,options)=>fetchPluginResource(env,url,options,fetcher));
  const authorized=checkedTools(listed,entry,grant.scopes);
  const tool=authorized.find(item=>item.name===toolName);
  if(!tool)fail('plugin_oauth_remote_tool_unavailable');

  const toolNameKey='remote_'+installed.id+'_'+tool.name.replace(/[^a-z0-9_]/gi,'_');
  const isWrite=!tool.permission.readOnly;
  const displayName=String(tool.title||tool.permission.title||tool.name).slice(0,140);
  const description=String(tool.description||'').slice(0,700);
  const inputSchema=JSON.stringify(tool.inputSchema);
  const outputSchema=tool.outputSchema?JSON.stringify(tool.outputSchema):null;
  const handlerConfig=JSON.stringify({
    remote_tool:tool.name,
    server_url:entry.endpointUrl,
    required_scopes:tool.permission.requiredScopes||tool.permission.scopes,
    ...(entry.generic?{generic:true}:{}),
  });
  const intentTags=JSON.stringify([installed.plugin_key]);
  const existing=await env.DB.prepare(`SELECT id,is_active FROM agentsam_tools
    WHERE account_id=? AND plugin_key=? AND tool_key=? LIMIT 1`)
    .bind(accountId,installed.plugin_key,tool.name).first();

  // Never turn a tool back on if the account explicitly disabled it.
  if(existing && Number(existing.is_active)!==1)fail('plugin_oauth_tool_disabled');
  if(existing){
    const updated=await env.DB.prepare(`UPDATE agentsam_tools SET
      plugin_id=?,tool_name=?,display_name=?,tool_category='integrations',description=?,input_schema=?,output_schema=?,
      handler_config=?,intent_tags=?,risk_level=?,
      connector_access_class=?,dispatch_target='mcp',handler_key=?,updated_at=unixepoch()
      WHERE id=? AND account_id=? AND plugin_key=? AND tool_key=? AND is_active=1`).bind(
      installed.id,toolNameKey,displayName,description,inputSchema,outputSchema,handlerConfig,intentTags,
      isWrite?'high':'low',isWrite?'write':'read',tool.name,
      existing.id,accountId,installed.plugin_key,tool.name
    ).run();
    if(Number(updated?.meta?.changes||0)!==1)fail('plugin_oauth_tool_disabled');
  }else{
    await env.DB.batch(toolStatements(env.DB,entry,installed,accountId,[tool]));
  }
  return {plugin_key:installed.plugin_key,tool_name:tool.name,registered:true};
}
export async function runRemotePluginTool(env,accountId,tool,args,fetcher=fetch,installationId){
  if(isLegacyGithubProjection(tool.plugin_key,tool.tool_key))fail('github_use_connected_provider');
  const installed=await getOwnedCatalogPluginByKey(env.DB,accountId,tool.plugin_key);
  if(installationId && installed.installation_id!==installationId)fail('plugin_oauth_tool_mismatch');
  if(installed.is_enabled!==1||installed.setup_status!=='connected')fail('plugin_oauth_not_connected');
  const metadata=typeof tool.handler_config==='string'?JSON.parse(tool.handler_config||'{}'):(tool.handler_config||{});
  if(metadata.server_url!==installed.endpoint_url||metadata.remote_tool!==tool.tool_key)fail('plugin_oauth_tool_mismatch');
  const grant=await getRemotePluginToken(env,accountId,installed.id,fetcher);
  const required=Array.isArray(metadata.required_scopes)?metadata.required_scopes:[];
  if(metadata.generic!==true&&(required.length===0||!required.every(scope=>grant.scopes.includes(scope))))fail('plugin_oauth_scope_missing');
  return callRemoteMcpTool(installed.endpoint_url,grant.resource,grant.token,tool.tool_key,args,
    (url,options)=>fetchPluginResource(env,url,options,fetcher));
}
export async function disconnectPublicPlugin(env,accountId,pluginId){
  const installed=await getOwnedCatalogPlugin(env.DB,accountId,pluginId);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM agentsam_plugin_oauth_states WHERE plugin_id=? AND account_id=?').bind(pluginId,accountId),
    env.DB.prepare('DELETE FROM agentsam_tools WHERE plugin_key=? AND account_id=?').bind(installed.plugin_key,accountId),
    invalidatePendingPluginOAuthStatesStatement(env.DB, accountId, pluginId),
    env.DB.prepare(`UPDATE agentsam_plugin_installations SET
      config_json=json_remove(CASE WHEN json_valid(config_json) THEN config_json ELSE '{}' END,'$.user_disabled'),
      setup_status='unconfigured',health_status='unknown',last_health_at=NULL,last_healthy_at=NULL,
      secret_ref=NULL,enabled=0,composer_visible=0,consecutive_failures=0,
      last_error_code=NULL,last_error_message=NULL,updated_at=unixepoch()
      WHERE plugin_id=? AND account_id=? AND instance_key='catalog-v1'`).bind(pluginId,accountId),
  ]);
  await revokePluginOAuthGrant(env,accountId,installed.installation_id);
  return {disconnected:true,pluginId};
}
