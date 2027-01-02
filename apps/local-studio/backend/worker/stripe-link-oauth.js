import { createHash, randomBytes } from 'node:crypto';
import {
  consumePluginOAuthState, ensurePluginOAuthInstallation, getPluginOAuthCredentials,
  getPluginOAuthGrant, listPluginOAuthGrants, markPluginOAuthGrantRefreshFailure,
  markPluginOAuthGrantRefreshSuccess, normalizePluginOAuthScopes, revokePluginOAuthGrant,
  savePluginOAuthGrant, savePluginOAuthState, updatePluginOAuthGrantCredentials,
  withPluginOAuthRefreshLease,
} from './plugin-oauth-store.js';

export const LINK_CALLBACK_PATH = '/api/oauth/stripe-link/callback';
const PREFIX = '/api/oauth/stripe-link/';
const PROVIDER = 'stripe_link';
const PLUGIN = 'stripe-link';
const ISSUER = 'https://login.link.com';
const RESOURCE = 'https://api.link.com';
const SCOPES = Object.freeze(['userinfo:read', 'payment_methods.agentic']);
const RETURN_PATH = '/admin/settings/billing';
const now = () => Math.floor(Date.now()/1000);
const hash = value => createHash('sha256').update(value).digest('hex');
const random = () => randomBytes(32).toString('base64url');
const headers = {'cache-control':'no-store','referrer-policy':'no-referrer','x-content-type-options':'nosniff'};
const json = (payload, status=200) => Response.json(payload,{status,headers});
const fail = (error,status=400) => json({ok:false,error},status);
const clean = value => typeof value === 'string' ? value.trim() : '';
const redirect = (origin, result) => {
  const target = new URL(RETURN_PATH,origin);
  target.searchParams.set('wallet',result);
  return new Response(null,{status:303,headers:{...headers,location:target.href}});
};

function config(env,origin) {
  const id = clean(env.LINK_OAUTH_CLIENT_ID);
  const secret = clean(env.LINK_OAUTH_CLIENT_SECRET);
  const key = clean(env.LINK_OAUTH_PUBLISHABLE_KEY);
  if (!id || !secret || !/^pk_(live|test)_/.test(key) || !(env.VAULT_MASTER_KEY || env.VAULT_KEY)) return null;
  // The registration is installation configuration, never an owner-specific
  // hostname embedded in portable code. No arbitrary redirect from a client.
  let uri;
  try { uri = new URL(env.LINK_OAUTH_REDIRECT_URI || origin + LINK_CALLBACK_PATH); }
  catch { return null; }
  if (uri.protocol !== 'https:' || uri.origin !== origin || uri.pathname !== LINK_CALLBACK_PATH
      || uri.search || uri.hash || uri.username || uri.password) return null;
  return {id,secret,key,redirectUri:uri.href};
}

async function registeredPlugin(env) {
  return env.DB.prepare("SELECT id FROM agentsam_plugins WHERE plugin_key=? AND provider_key=? AND plugin_kind='oauth' AND auth_type='oauth' LIMIT 1").bind(PLUGIN,PROVIDER).first();
}

async function activeGrant(env,accountId) {
  const grants = await listPluginOAuthGrants(env,accountId,{providerKey:PROVIDER,pluginKey:PLUGIN,grantKind:'provider'});
  return grants.find(g=>g.instance_key==='default') || null;
}

function parseTokens(body) {
  const access = clean(body?.access_token), refresh = clean(body?.refresh_token);
  const expires = Number(body?.expires_in);
  const scopes = normalizePluginOAuthScopes(body?.scope);
  if (!access || !refresh || !Number.isSafeInteger(expires) || expires<=0 || expires>86400
      || clean(body?.token_type).toLowerCase()!=='bearer' || !SCOPES.every(scope=>scopes.includes(scope))
      || scopes.some(scope=>!SCOPES.includes(scope))) throw new Error('link_grant_invalid');
  return {access_token:access,refresh_token:refresh,expires_at:now()+expires,scopes};
}

async function tokenRequest(creds, fields, fetchImpl) {
  const response = await fetchImpl(ISSUER+'/auth/token',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{authorization:'Bearer '+creds.key,'content-type':'application/x-www-form-urlencoded',accept:'application/json'},
    body:new URLSearchParams({client_id:creds.id,client_secret:creds.secret,...fields}),
  });
  if (!response.ok) throw Object.assign(new Error('link_token_request_failed'),{authError:response.status===400||response.status===401});
  return parseTokens(await response.json());
}

async function revokeRemote(creds, refresh, fetchImpl) {
  const response = await fetchImpl(ISSUER+'/auth/revoke',{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(12000),
    headers:{authorization:'Bearer '+creds.key,'content-type':'application/x-www-form-urlencoded'},
    body:new URLSearchParams({client_id:creds.id,client_secret:creds.secret,token:refresh,token_type_hint:'refresh_token'}),
  });
  if (!response.ok) throw new Error('link_revocation_failed');
}

async function start(env, accountId, creds) {
  if (await activeGrant(env,accountId)) return fail('wallet_already_connected',409);
  const plugin = await registeredPlugin(env);
  if (!plugin) return fail('wallet_plugin_not_registered',503);
  const {installation} = await ensurePluginOAuthInstallation(env,{accountId,pluginKey:PLUGIN,providerKey:PROVIDER});
  const state = 'stripe_link_'+random(), verifier = random();
  const stateHash = hash(state);
  await savePluginOAuthState(env,{
    accountId,pluginId:plugin.id,installationId:installation.id,providerKey:PROVIDER,
    stateHash,clientId:creds.id,verifier,scopes:SCOPES,resourceUrl:RESOURCE,
    redirectUri:creds.redirectUri,flowKind:'provider',expiresAt:now()+600,
    payload:{provider:PROVIDER,oauth_owner:'agentsam-plugin'},
  });
  const authorize = new URL(ISSUER+'/auth');
  authorize.search = new URLSearchParams({key:creds.key,client_id:creds.id,redirect_uri:creds.redirectUri,
    response_type:'code',scope:SCOPES.join(' '),state,code_challenge:createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'}).toString();
  return json({ok:true,authorize_url:authorize.href});
}

async function callback(request,env,accountId,creds,fetchImpl) {
  const url = new URL(request.url);
  const state = url.searchParams.get('state') || '';
  const code = url.searchParams.get('code') || '';
  if (!/^stripe_link_[A-Za-z0-9_-]{43}$/.test(state) || url.searchParams.getAll('state').length!==1) return fail('wallet_state_invalid');
  const stateHash = hash(state);
  // Reject a different signed-in account before consuming its pending state.
  const pending = await env.DB.prepare("SELECT account_id,provider_key FROM agentsam_plugin_oauth_states WHERE state_hash=? AND flow_kind='provider' AND consumed_at IS NULL AND expires_at>?").bind(stateHash,now()).first();
  if (!pending || pending.account_id!==accountId || pending.provider_key!==PROVIDER) return fail('wallet_state_invalid');
  const consumed = await consumePluginOAuthState(env,stateHash);
  if (!consumed || consumed.row.account_id!==accountId || consumed.row.provider_key!==PROVIDER
      || consumed.row.client_id!==creds.id || consumed.row.redirect_uri!==creds.redirectUri
      || consumed.payload?.provider!==PROVIDER || consumed.payload?.oauth_owner!=='agentsam-plugin') return fail('wallet_state_invalid');
  if (url.searchParams.has('error')) return redirect(url.origin,'cancelled');
  if (!code || code.length>2048 || url.searchParams.getAll('code').length!==1) return fail('wallet_code_invalid');
  if (await activeGrant(env,accountId)) return fail('wallet_already_connected',409);
  let tokens;
  try { tokens = await tokenRequest(creds,{grant_type:'authorization_code',redirect_uri:creds.redirectUri,code,code_verifier:consumed.payload.verifier},fetchImpl); }
  catch { return fail('wallet_token_exchange_failed',502); }
  try {
    const plugin = await registeredPlugin(env);
    if (!plugin || plugin.id!==consumed.row.plugin_id) throw new Error('wallet_plugin_changed');
    const installationId = consumed.row.installation_id;
    await savePluginOAuthGrant(env,{
      accountId,pluginId:plugin.id,installationId,providerKey:PROVIDER,grantKind:'provider',
      clientId:creds.id,resourceUrl:RESOURCE,issuerUrl:ISSUER,credentials:tokens,
      scopes:tokens.scopes,expiresAt:tokens.expires_at,
    },{stateHash,stateFlowKind:'provider',previousScopesJson:null,
      // A wallet grant is not a chat tool. Keep it in Billing until a
      // separately authorized purchase-tool contract exists.
      project:()=>[env.DB.prepare("UPDATE agentsam_plugin_installations SET composer_visible=0 WHERE id=? AND account_id=?").bind(installationId,accountId)],
    });
  } catch {
    // Never revoke a newly returned token if a competing callback may have
    // stored the same provider grant. Fail closed and leave the winner intact.
    return fail('wallet_grant_not_saved',409);
  }
  return redirect(url.origin,'connected');
}

// Server-only token access. Nothing from this function is sent to a browser
// or model. All callers must already enforce account and purchase authority.
export async function resolveLinkAccessToken(env,accountId,origin,fetchImpl=fetch) {
  const creds = config(env,origin), grant = await activeGrant(env,accountId);
  if (!creds || !grant || !grant.installation_enabled || grant.client_id!==creds.id) throw new Error('wallet_not_connected');
  return withPluginOAuthRefreshLease(env,grant,async current=>{
    if (current.revoked_at || current.client_id!==creds.id) throw new Error('wallet_not_connected');
    const stored = await getPluginOAuthCredentials(env,current);
    if (current.expires_at>now()+60) return {access_token:stored.access_token,scopes:normalizePluginOAuthScopes(current.scopes_json)};
    let tokens;
    try { tokens = await tokenRequest(creds,{grant_type:'refresh_token',refresh_token:stored.refresh_token},fetchImpl); }
    catch(error) {
      await markPluginOAuthGrantRefreshFailure(env,current,'link_refresh_failed',{authError:error.authError===true});
      throw new Error('wallet_refresh_failed');
    }
    const updated = await updatePluginOAuthGrantCredentials(env,current,tokens,{scopes:tokens.scopes,expiresAt:tokens.expires_at});
    if (!updated || updated.revoked_at || updated.credentials_ciphertext!==current.credentials_ciphertext) throw new Error('wallet_grant_changed');
    await markPluginOAuthGrantRefreshSuccess(env,updated);
    return {access_token:tokens.access_token,scopes:tokens.scopes};
  });
}

async function disconnect(env,accountId,creds,fetchImpl) {
  const plugin = await registeredPlugin(env);
  if (plugin) await env.DB.prepare("DELETE FROM agentsam_plugin_oauth_states WHERE account_id=? AND plugin_id=? AND flow_kind='provider'").bind(accountId,plugin.id).run();
  const grant = await activeGrant(env,accountId);
  if (!grant) return json({ok:true,connected:false});
  if (!creds || grant.client_id!==creds.id) return fail('wallet_revocation_not_configured',503);
  return withPluginOAuthRefreshLease(env,grant,async current=>{
    if (current.revoked_at) return json({ok:true,connected:false});
    const tokens = await getPluginOAuthCredentials(env,current);
    try { await revokeRemote(creds,tokens.refresh_token,fetchImpl); }
    catch { return fail('wallet_revocation_failed',502); }
    await revokePluginOAuthGrant(env,accountId,current.installation_id);
    return json({ok:true,connected:false});
  });
}

export async function handleStripeLinkOAuth(request,env,{resolveAccountId,fetchImpl=fetch}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  const action = url.pathname.slice(PREFIX.length);
  if (!['start','callback','status','disconnect'].includes(action)) return fail('not_found',404);
  const write = action==='start'||action==='disconnect';
  if (request.method!==(write?'POST':'GET')) return fail('method_not_allowed',405);
  if (write && request.headers.get('origin')!==url.origin) return fail('origin_not_allowed',403);
  if (!env.DB) return fail('wallet_database_unavailable',503);
  const accountId = await resolveAccountId();
  if (!/^[A-Za-z0-9_-]{3,128}$/.test(accountId||'')) return fail('authentication_required',401);
  const creds = config(env,url.origin);
  try {
    if (action==='status') {
      const grant = await activeGrant(env,accountId);
      const registered = await registeredPlugin(env);
      return json({ok:true,configured:!!(creds && registered),connected:!!(grant?.installation_enabled && creds && grant.client_id===creds.id && grant.health_status!=='auth_error'),
        authorized:!!grant,scopes:grant?normalizePluginOAuthScopes(grant.scopes_json):[],expires_at:grant?.expires_at||null});
    }
    if (action==='disconnect') return await disconnect(env,accountId,creds,fetchImpl);
    if (!creds) return fail('wallet_oauth_not_configured',503);
    if (action==='start') return await start(env,accountId,creds);
    return await callback(request,env,accountId,creds,fetchImpl);
  } catch { return fail('wallet_operation_failed',500); }
}
