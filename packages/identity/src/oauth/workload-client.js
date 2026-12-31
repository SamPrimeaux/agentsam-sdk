import { TOKEN_EXCHANGE_GRANT, JWT_TOKEN_TYPE, ACCESS_TOKEN_TYPE } from './workload-federation.js';
import { readClientAssertion } from './client-assertion.js';
const nowUnix=()=>Math.floor(Date.now()/1000);
const nonempty=(s,max=16384)=>typeof s==='string'&&s.length>0&&s.length<=max&&!/\s/.test(s);
const err=(code,status)=>Object.assign(new Error(code),{code,...(status?{status}:{})});
const validEndpoint=(value)=>{
  const url=new URL(value);
  if (url.protocol!=='https:'||url.username||url.password||url.search||url.hash) throw err('workload_endpoint_invalid');
  return url;
};
async function exchange(fetchImpl,endpoint,body,form) {
  const response=await fetchImpl(endpoint,{
    method:'POST',redirect:'error',signal:AbortSignal.timeout(10000),
    headers:{'content-type':form?'application/x-www-form-urlencoded':'application/json'},body:form?new URLSearchParams(body):JSON.stringify(body),
  });
  if (!response.ok) throw err('workload_exchange_failed',response.status);
  let out; try { out=await response.json(); } catch { throw err('workload_exchange_invalid'); }
  if (!nonempty(out?.access_token,16384)||String(out?.token_type).toLowerCase()!=='bearer'
      || !Number.isSafeInteger(out?.expires_in)||out.expires_in<=0||out.expires_in>3600
      || out.refresh_token!==undefined) throw err('workload_exchange_invalid');
  return out;
}

/** Explicit existing issuer token endpoint. Never follow redirects or token-provided URLs. */
export function createWorkloadIdentityClient({issuer,tokenEndpoint,fetchImpl=fetch,now=nowUnix}={}) {
  const root=validEndpoint(issuer), endpoint=validEndpoint(tokenEndpoint);
  if (root.origin!==endpoint.origin) throw err('workload_endpoint_invalid');
  async function perform({subjectToken,subjectType,requestedType,audience,scopes}) {
    if (!nonempty(subjectToken)||!nonempty(audience)|| (scopes!==undefined &&
        (!Array.isArray(scopes)||!scopes.length||scopes.some(s=>!nonempty(s,512))))) throw err('workload_request_invalid');
    const started=now();
    const response=await exchange(fetchImpl,endpoint.href,{grant_type:TOKEN_EXCHANGE_GRANT,subject_token:subjectToken,
      subject_token_type:subjectType,requested_token_type:requestedType,audience,...(scopes?{scope:scopes.join(' ')}:{})},true);
    if (response.issued_token_type!==requestedType) throw err('workload_exchange_invalid');
    let expiresAt=started+response.expires_in;
    if (requestedType===JWT_TOKEN_TYPE) {
      const claims=readClientAssertion(response.access_token).claims;
      if (claims?.iss!==issuer||claims.aud!==audience||claims.token_use!=='workload'
          || !Number.isSafeInteger(claims.exp)) throw err('workload_exchange_invalid');
      expiresAt=Math.min(expiresAt,claims.exp);
    }
    if (expiresAt<=now()) throw err('workload_exchange_expired');
    return Object.freeze({token:response.access_token,expiresAt,scope:response.scope||null});
  }
  return Object.freeze({
    issue:({serviceCredential,audience})=>perform({subjectToken:serviceCredential,subjectType:ACCESS_TOKEN_TYPE,requestedType:JWT_TOKEN_TYPE,audience}),
    exchange:({identityToken,scopes})=>perform({subjectToken:identityToken,subjectType:JWT_TOKEN_TYPE,requestedType:ACCESS_TOKEN_TYPE,audience:issuer,scopes}),
  });
}

/** OpenAI-documented JWT exchange; short-lived token is memory-only and
 * renewed before expiry. Provider IDs are explicit, never inferred from user
 * credentials. Concurrent requests share one exchange; no API-key fallback.
 */
export function createOpenAIWorkloadTokenProvider({getSubjectToken,identityProviderId,serviceAccountId,fetchImpl=fetch,now=nowUnix}={}) {
  if (typeof getSubjectToken!=='function'||!nonempty(identityProviderId,256)||!nonempty(serviceAccountId,256))
    throw err('workload_openai_config_invalid');
  let cached=null,pending=null;
  async function renew() {
    const value=await getSubjectToken(), jwt=typeof value==='string'?value:value?.token;
    if (!nonempty(jwt)) throw err('workload_subject_token_invalid');
    let claims;
    try { claims=readClientAssertion(jwt).claims; } catch { throw err('workload_subject_token_invalid'); }
    if (!Number.isSafeInteger(claims.exp)||claims.exp<=now()) throw err('workload_subject_token_expired');
    const response=await exchange(fetchImpl,'https://auth.openai.com/oauth/token',{
      grant_type:TOKEN_EXCHANGE_GRANT,subject_token_type:JWT_TOKEN_TYPE,subject_token:jwt,
      identity_provider_id:identityProviderId,service_account_id:serviceAccountId,
    },false);
    if (response.issued_token_type!==ACCESS_TOKEN_TYPE||!Number.isSafeInteger(response.expires_at)
        || response.expires_at>claims.exp||response.expires_at<=now()) throw err('workload_exchange_invalid');
    cached=Object.freeze({token:response.access_token,expiresAt:response.expires_at,scope:response.scope||null});
    return cached;
  }
  return Object.freeze({
    async getToken() {
      if (cached && cached.expiresAt>now()+30) return cached;
      if (!pending) pending=renew().finally(()=>{pending=null;});
      return pending;
    },
  });
}
