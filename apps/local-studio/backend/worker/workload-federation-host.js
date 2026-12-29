/** Hosted workload adapter. Uses Identity's existing issuer, ASRust-bound
 * credential lookup, account delegation, and OAuth replay storage. Trust is
 * opt-in platform OAuth resource registry metadata, never supplied by an exchange caller.
 */
import { createWorkloadTokenExchange } from '@inneranimalmedia/agentsam-identity/oauth/workload-federation';
import { lookupServiceApiKey } from './credential-authority.js';
import { issueDelegatedCredential } from './agentsam-credentials-mint.js';

const MAX_JWKS_BYTES = 64 * 1024;
async function boundedJwks(url, fetchImpl) {
  const response = await fetchImpl(url,{redirect:'error',signal:AbortSignal.timeout(5000)});
  if (!response.ok || !String(response.headers.get('content-type') || '').includes('json')
      || Number(response.headers.get('content-length') || 0)>MAX_JWKS_BYTES) throw new Error('workload_jwks_unavailable');
  const reader=response.body?.getReader();
  if (!reader) throw new Error('workload_jwks_unavailable');
  const chunks=[]; let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read(); if (done) break;
      size+=value.length; if (size>MAX_JWKS_BYTES) throw new Error('workload_jwks_too_large');
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(()=>{}); }
  const bytes=new Uint8Array(size); let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
}

export function createHostedWorkloadExchange(env,{issuer,key,store,config,fetchImpl=fetch}={}) {
  if (!config) return null;
  if (typeof config.issuer !== 'string' || !config.issuer) throw new Error('workload_config_issuer_required');
  // Trust is deployment-issuer-owned. Other mounts cannot inherit mappings,
  // even if they share a manifest or database.
  if (config.issuer !== issuer) return null;
  if (!Array.isArray(config.inbound) || !Array.isArray(config.outbound)) throw new Error('workload_config_invalid');
  if (!config.inbound.length && !config.outbound.length) return null;
  const exchange = createWorkloadTokenExchange({
    issuer, ...key, inbound:config.inbound,outbound:config.outbound,
    async authenticateService(token) {
      // Bound deployments always consult ASRust; no fallback on a failed binding.
      const principal=await lookupServiceApiKey(env,token);
      if (!principal) return null;
      // Existing registry is the expiry source; lookup returned the auth
      // authority's verified account/id. This read cannot authorize a denied key.
      const row=await env.DB.prepare('SELECT expires_at_unix,revoked_at_unix FROM agentsam_api_credentials WHERE id=? AND account_id=?').bind(principal.id,principal.accountId).first();
      if (!row || row.revoked_at_unix != null) return null;
      return {...principal,expiresAtUnix:Number(row.expires_at_unix || 0) || null};
    },
    mintDelegatedCredential: input=>issueDelegatedCredential(env,input),
    fetchJwks: url=>boundedJwks(url,fetchImpl), // URL originates only in Identity's pinned provider list
    consumeAssertion: args=>store.consumeClientAssertion(args),
  });
  return exchange;
}
