/** Pure scope validation for third-party OAuth providers without userinfo endpoints. */
const CLOUDFLARE_MCP = 'https://mcp.cloudflare.com/mcp';
const CLOUDFLARE_ISSUER = 'https://mcp.cloudflare.com';
const MAX_PROVIDER_SCOPES = 512;
const SCOPE_PATTERN = /^[\x21\x23-\x5b\x5d-\x7e]{1,64}$/;
const fail=(code)=>{const error=new Error(code);error.code=code;throw error;};
const validScopes = scopes => Array.isArray(scopes) && scopes.length > 0
  && scopes.length <= MAX_PROVIDER_SCOPES && scopes.every(scope=>typeof scope==='string'&&SCOPE_PATTERN.test(scope));

/**
 * Cloudflare's hosted consent can let the user select scopes beyond the
 * protected-resource bootstrap scopes. Allow only that known public catalog
 * integration, using the authorization server's advertised scope ceiling.
 * Custom MCP servers and refresh grants never inherit this exception.
 */
export function cloudflareMcpConsentCeiling(entry,server,requested){
  if(entry.scopeSource!=='provider_selected')return null;
  if(entry.pluginKey!=='cloudflare-api-mcp'||entry.endpointUrl!==CLOUDFLARE_MCP
    ||entry.oauthResource!==CLOUDFLARE_MCP||entry.oauthIssuer!==CLOUDFLARE_ISSUER
    ||entry.standard!==true||entry.identityMode!=='oauth_state_bound'||entry.firstParty
    ||server.issuer!==CLOUDFLARE_ISSUER
    ||server.authorization!==CLOUDFLARE_ISSUER+'/authorize'
    ||server.token!==CLOUDFLARE_ISSUER+'/token'
    ||server.registration!==CLOUDFLARE_ISSUER+'/register')
    fail('plugin_oauth_provider_selected_untrusted');
  if(!validScopes(requested)||!validScopes(server.scopes)
    ||requested.some(scope=>!server.scopes.includes(scope)))fail('plugin_oauth_scope_request_invalid');
  return [...new Set(server.scopes)];
}

export function validateStateBoundOAuthScopes(payload,requested,consentCeiling=null){
  if(!validScopes(requested))
    fail('plugin_oauth_scope_request_invalid');
  const ceiling=consentCeiling===null?requested:consentCeiling;
  if(!validScopes(ceiling)||requested.some(scope=>!ceiling.includes(scope)))
    fail('plugin_oauth_scope_request_invalid');
  const granted=typeof payload?.scope==='string'&&payload.scope.trim()
    ? [...new Set(payload.scope.trim().split(/\s+/))] : requested;
  if(!validScopes(granted)||granted.some(scope=>!ceiling.includes(scope)))
    fail('plugin_oauth_scope_mismatch');
  return granted;
}
