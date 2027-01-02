/**
 * Local-only ChatGPT plan usage protocol. Intentionally not registered in the
 * hosted Worker, API-key hydration, or MCP token exchange. A host must verify
 * eligibility and provide its native secure credential-store adapter.
 */
import { createServer } from 'node:http';
import { randomUUID, createHash } from 'node:crypto';
import { OPENAI_ISSUER, discoverOpenAI, verifyOpenAIIdToken } from '../../packages/identity/src/providers/openai/oauth.js';
import { randomOAuthState, pkceVerifier, pkceChallenge } from '../../packages/identity/src/oauth/pkce.js';

export const CHATGPT_PLAN_SCOPES = Object.freeze(['openid','profile','email','offline_access','resource.invoke','chatgpt.tokens.use.direct']);
const resource = 'https://api.openai.com/v1';
const dynamicClient = 'dynamic_agent_client';
const hostSlot = 'chatgpt-plan-host';
const callbackPath = '/auth/callback';
const validClient = client => typeof client === 'string' && /^oaiapp_[A-Za-z0-9_-]+$/.test(client);
const scopeSet = value => new Set(typeof value === 'string' ? value.split(/\s+/).filter(Boolean) : Array.isArray(value) ? value : []);
const hasPlan = value => ['resource.invoke','chatgpt.tokens.use.direct'].every(scope => scopeSet(value).has(scope));
const slot = clientId => 'chatgpt-plan-' + createHash('sha256').update(clientId).digest('hex');
function checkRedirect(value) {
  const u = new URL(value);
  if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || !u.port || u.pathname !== callbackPath ||
      u.username || u.password || u.search || u.hash) throw Error('chatgpt_plan_loopback_required');
  return u.href;
}
export function createChatGPTPlanAuthorizeUrl({ hostId, clientId, redirectUri, state, nonce, challenge, email, idToken }) {
  if (!/^urn:uuid:[a-f0-9-]{36}$/.test(hostId) || (clientId && !validClient(clientId))) throw Error('chatgpt_plan_registration_invalid');
  const url = new URL(OPENAI_ISSUER + '/api/accounts/authorize');
  for (const [key,value] of Object.entries({
    client_id: clientId || dynamicClient, ext_agent_host_id: hostId, response_type: 'code',
    redirect_uri: checkRedirect(redirectUri), scope: CHATGPT_PLAN_SCOPES.join(' '), resource,
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
  })) url.searchParams.set(key,value);
  if (!clientId) url.searchParams.set('agent_name_hint','AgentSam');
  if (clientId && email) url.searchParams.set('login_hint',email);
  if (clientId && idToken) url.searchParams.set('id_token_hint',idToken);
  return url.href;
}
export function validateChatGPTPlanCallback(url, pending) {
  if (url.origin + url.pathname !== pending.redirectUri ||
      url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== pending.state) throw Error('chatgpt_plan_state_invalid');
  if (url.searchParams.has('error')) throw Error('chatgpt_plan_consent_denied');
  const code = url.searchParams.get('code');
  if (!code || url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('client_id').length > 1) throw Error('chatgpt_plan_code_missing');
  const returned = url.searchParams.get('client_id');
  if (pending.clientId && returned && returned !== pending.clientId) throw Error('chatgpt_plan_registration_mismatch');
  const clientId = pending.clientId || returned;
  if (!validClient(clientId)) throw Error('chatgpt_plan_registration_missing');
  return { code, clientId };
}
async function jsonFrom(url, params, fetchImpl) {
  if (new URL(url).origin !== OPENAI_ISSUER) throw Error('chatgpt_plan_endpoint_invalid');
  const response = await fetchImpl(url,{method:'POST', body:new URLSearchParams(params), headers:{'Content-Type':'application/x-www-form-urlencoded',Accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!response.ok) throw Error('chatgpt_plan_token_request_failed');
  return response.json();
}
function grantFields(token, priorScopes) {
  const scopes = [...scopeSet(token.scope ?? priorScopes)];
  if (!hasPlan(scopes) || !scopes.includes('offline_access') || token.token_type?.toLowerCase() !== 'bearer' ||
      typeof token.access_token !== 'string' || !token.access_token || typeof token.refresh_token !== 'string' ||
      !token.refresh_token || !Number.isFinite(token.expires_in) || token.expires_in <= 0) throw Error('chatgpt_plan_permission_missing');
  return { access_token: token.access_token, refresh_token: token.refresh_token, scopes,
    expires_at: Date.now() + token.expires_in * 1000 };
}
export async function exchangeChatGPTPlanCode(callback, pending, hostId, fetchImpl = fetch) {
  const { code, clientId } = validateChatGPTPlanCallback(callback, pending);
  const discovery = await discoverOpenAI(fetchImpl);
  const token = await jsonFrom(discovery.token_endpoint,{ grant_type:'authorization_code', client_id:clientId, code,
    redirect_uri:pending.redirectUri, code_verifier:pending.verifier, resource },fetchImpl);
  const claims = await verifyOpenAIIdToken({clientId},token.id_token,pending.nonce,discovery,fetchImpl);
  if (pending.subject && pending.subject !== claims.sub) throw Error('chatgpt_plan_account_mismatch');
  return { ...grantFields(token), issuer:OPENAI_ISSUER, subject:claims.sub, email:claims.email_verified === true ? claims.email : null,
    client_id:clientId, ext_agent_host_id:hostId, id_token:token.id_token };
}

/** Browser callback is bound to 127.0.0.1, random port and pending state. */
async function loopbackAttempt({ hostId, selected, openBrowser, fetchImpl }) {
  const state = randomOAuthState(), nonce = randomOAuthState(), verifier = pkceVerifier();
  let settled = false, resolveCode, rejectCode;
  const callback = new Promise((resolve,reject) => { resolveCode=resolve; rejectCode=reject; });
  // Attach immediately; authorization can fail before browser opens.
  callback.catch(()=>{});
  let pending;
  const server = createServer((request,response)=>{
    let url;
    try {
      if (request.method !== 'GET' || request.headers.host !== new URL(pending.redirectUri).host) throw Error('invalid request');
      url = new URL(request.url, pending.redirectUri);
      validateChatGPTPlanCallback(url,pending);
    } catch (error) {
      response.writeHead(400,{'Content-Type':'text/plain','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
      response.end('Authorization not completed. Return to AgentSam.');
      if (error.message === 'chatgpt_plan_consent_denied' && !settled) { settled=true; rejectCode(error); }
      return;
    }
    if (settled) { response.writeHead(409); response.end('Authorization already completed.'); return; }
    settled=true;
    response.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});
    response.end('Authorization received. Return to AgentSam.');
    resolveCode(url);
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  const timer = setTimeout(()=>{settled=true;rejectCode(Error('chatgpt_plan_login_expired'));},600000);
  try {
    pending = { redirectUri:'http://127.0.0.1:'+server.address().port+callbackPath, state, nonce, verifier,
      clientId:selected?.client_id, subject:selected?.subject };
    const authorize = createChatGPTPlanAuthorizeUrl({ hostId, clientId:pending.clientId, redirectUri:pending.redirectUri,
      state, nonce, challenge:await pkceChallenge(verifier), email:selected?.email, idToken:selected?.id_token });
    await openBrowser(authorize); // Host must never log URL (may contain id_token_hint).
    return await exchangeChatGPTPlanCode(await callback,pending,hostId,fetchImpl);
  } finally { clearTimeout(timer); server.close(); server.closeAllConnections(); }
}

/**
 * Secure port must offer read/write and cross-process exclusive operations backed
 * by the existing host-owned credential vault. Never use Worker/KV/D1 storage.
 * No entitlement assumption is inferred from a valid website identity.
 */
export function createChatGPTPlanClient({ runtimeLane, eligibility, vault, openBrowser, fetchImpl = fetch } = {}) {
  if (runtimeLane !== 'local' || eligibility !== 'approved') throw Error('chatgpt_plan_local_eligibility_required');
  if (!vault || !['read','write','withExclusive'].every(k=>typeof vault[k] === 'function') || typeof openBrowser !== 'function')
    throw Error('chatgpt_plan_secure_vault_required');
  const read = async clientId => {
    if (!validClient(clientId)) throw Error('chatgpt_plan_registration_invalid');
    const record = await vault.read(slot(clientId));
    if (!record || record.client_id !== clientId || record.issuer !== OPENAI_ISSUER) throw Error('chatgpt_plan_registration_missing');
    return record;
  };
  const info = r => ({ client_id:r.client_id, subject:r.subject, email:r.email, scopes:r.scopes, expires_at:r.expires_at, authorized:hasPlan(r.scopes)&&Boolean(r.access_token) });
  async function signIn(clientId) {
    const hostId = await vault.withExclusive(hostSlot,async()=>{
      const current = await vault.read(hostSlot);
      if (current?.hostId) return current.hostId;
      const hostId = 'urn:uuid:' + randomUUID();
      await vault.write(hostSlot,{hostId});return hostId;
    });
    const authorize = async () => {
      const selected = clientId ? await read(clientId) : null;
      const record = await loopbackAttempt({hostId,selected,openBrowser,fetchImpl});
      const persist = async () => {
        const previous = await vault.read(slot(record.client_id));
        if (previous && previous.subject !== record.subject) throw Error('chatgpt_plan_account_mismatch');
        await vault.write(slot(record.client_id),record);
      };
      if (clientId) await persist();
      else await vault.withExclusive(slot(record.client_id),persist);
      return info(record);
    };
    if (clientId && !validClient(clientId)) throw Error('chatgpt_plan_registration_invalid');
    return clientId ? vault.withExclusive(slot(clientId),authorize) : authorize();
  }
  async function access(clientId) {
    if (!validClient(clientId)) throw Error('chatgpt_plan_registration_invalid');
    return vault.withExclusive(slot(clientId),async()=>{
      let record = await read(clientId);
      if (!hasPlan(record.scopes) || !record.refresh_token) throw Error('chatgpt_plan_permission_missing');
      if (record.expires_at <= Date.now()+60000) {
        const discovery = await discoverOpenAI(fetchImpl);
        const token = await jsonFrom(discovery.token_endpoint,{grant_type:'refresh_token',client_id:clientId,refresh_token:record.refresh_token,resource},fetchImpl);
        record = {...record,...grantFields(token,record.scopes)};
        await vault.write(slot(clientId),record);
      }
      return record.access_token;
    });
  }
  async function signOut(clientId) {
    if (!validClient(clientId)) throw Error('chatgpt_plan_registration_invalid');
    return vault.withExclusive(slot(clientId),async()=>{
      const record=await read(clientId);
      let revoked=false;
      if (record.refresh_token) {
        for(let attempt=0;attempt<3&&!revoked;attempt++){
          try{
            const discovery=await discoverOpenAI(fetchImpl);
            if(new URL(discovery.revocation_endpoint).origin!==OPENAI_ISSUER)throw Error('invalid endpoint');
            revoked=(await fetchImpl(discovery.revocation_endpoint,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({token:record.refresh_token,token_type_hint:'refresh_token',client_id:clientId}),redirect:'error',signal:AbortSignal.timeout(10000)})).ok;
          }catch{}
          if(!revoked && attempt<2) await new Promise(resolve=>setTimeout(resolve,250*2**attempt));
        }
      }
      await vault.write(slot(clientId),{...record,access_token:null,refresh_token:null,id_token:null,expires_at:0,scopes:[]});
      return {signedOut:true,remoteRevocationConfirmed:revoked};
    });
  }
  return Object.freeze({
    signIn,signOut,
    async getRegistration(clientId){return info(await read(clientId));},
    async listModels(clientId){
      const res=await fetchImpl(resource+'/models',{headers:{Authorization:'Bearer '+await access(clientId)},redirect:'error',signal:AbortSignal.timeout(15000)});
      if(!res.ok)throw Error('chatgpt_plan_models_failed');
      const body=await res.json();
      return (body.models||[]).filter(m=>m.visibility==='list').map(m=>({slug:m.slug,display_name:m.display_name}));
    },
    async responses(clientId, input, {signal}={}){
      // This credential is never returned to callers or promoted to OPENAI_API_KEY.
      // The local consumer must read the SSE stream through response.completed.
      const res=await fetchImpl(resource+'/responses',{method:'POST',headers:{Authorization:'Bearer '+await access(clientId),'Content-Type':'application/json'},body:JSON.stringify({...input,store:false,stream:true}),redirect:'error',signal});
      if(!res.ok||!res.body)throw Error('chatgpt_plan_response_failed');
      return validatedResponseEvents(res.body);
    },
  });
}

/** Parse SSE events and require actual response.completed, not EOF as success. */
export async function* validatedResponseEvents(body) {
  const reader=body.getReader(), decoder=new TextDecoder();
  let buffer='', completed=false;
  try{
    for(;;){
      const {done,value}=await reader.read();
      buffer+=done?decoder.decode():decoder.decode(value,{stream:true});
      if(buffer.length>2*1024*1024)throw Error('chatgpt_plan_event_too_large');
      let boundary;
      while((boundary=/\r?\n\r?\n/.exec(buffer))){
        const block=buffer.slice(0,boundary.index);
        buffer=buffer.slice(boundary.index+boundary[0].length);
        const payload=block.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
        if(!payload||payload==='[DONE]')continue;
        const event=JSON.parse(payload);
        if(['response.failed','response.incomplete','error'].includes(event.type))throw Error('chatgpt_plan_inference_failed');
        if(event.type==='response.completed')completed=true;
        yield event;
      }
      if(done)break;
    }
    if(!completed)throw Error('chatgpt_plan_response_incomplete');
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}
