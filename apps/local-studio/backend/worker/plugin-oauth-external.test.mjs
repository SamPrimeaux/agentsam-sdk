import test from 'node:test';
import assert from 'node:assert/strict';
import { cloudflareMcpConsentCeiling, validateStateBoundOAuthScopes } from './plugin-oauth-state-bound.js';

test('state-bound OAuth accepts the exact requested scopes when provider omits scope', () => {
  assert.deepEqual(validateStateBoundOAuthScopes({ access_token: 'opaque' }, ['mcp:tools', 'desktop:auth']),
    ['mcp:tools', 'desktop:auth']);
});

test('state-bound OAuth accepts the exact provider-granted scope set', () => {
  assert.deepEqual(validateStateBoundOAuthScopes({ scope: 'desktop:auth mcp:tools' }, ['mcp:tools', 'desktop:auth']),
    ['desktop:auth', 'mcp:tools']);
});

test('state-bound OAuth accepts a provider-granted subset of requested scopes', () => {
  assert.deepEqual(validateStateBoundOAuthScopes({ scope: 'mcp:tools' }, ['mcp:tools', 'desktop:auth']),
    ['mcp:tools']);
});

test('state-bound OAuth rejects unrequested extra scopes', () => {
  assert.throws(() => validateStateBoundOAuthScopes({ scope: 'mcp:tools desktop:auth admin:all' }, ['mcp:tools', 'desktop:auth']),
    /plugin_oauth_scope_mismatch/);
});

const cfIssuer='https://mcp.cloudflare.com';
const cfEntry={pluginKey:'cloudflare-api-mcp',endpointUrl:cfIssuer+'/mcp',oauthResource:cfIssuer+'/mcp',
  oauthIssuer:cfIssuer,standard:true,identityMode:'oauth_state_bound',firstParty:false,scopeSource:'provider_selected'};
const baseScopes=['user:read','account:read'];
const server={issuer:cfIssuer,authorization:cfIssuer+'/authorize',token:cfIssuer+'/token',registration:cfIssuer+'/register',
  scopes:[...baseScopes,...Array.from({length:403},(_,i)=>'api:scope'+i)]};

test('official Cloudflare consent admits only explicitly returned scopes within the live advertised ceiling',()=>{
  const ceiling=cloudflareMcpConsentCeiling(cfEntry,server,baseScopes);
  assert.equal(ceiling.length,405);
  assert.deepEqual(validateStateBoundOAuthScopes({scope:'account:read api:scope402'},baseScopes,ceiling),['account:read','api:scope402']);
  assert.deepEqual(validateStateBoundOAuthScopes({},baseScopes,ceiling),baseScopes);
  assert.throws(()=>validateStateBoundOAuthScopes({scope:'unadvertised:admin'},baseScopes,ceiling),/plugin_oauth_scope_mismatch/);
  // Refresh or any ordinary MCP exchange cannot expand the existing grant.
  assert.throws(()=>validateStateBoundOAuthScopes({scope:'account:read api:scope402'},baseScopes),/plugin_oauth_scope_mismatch/);
});
test('provider-selected scopes cannot be enabled by third-party definitions or changed endpoints',()=>{
  for(const altered of [{pluginKey:'custom-mcp'},{oauthIssuer:'https://evil.example'},{endpointUrl:'https://evil.example/mcp'},{firstParty:true}])
    assert.throws(()=>cloudflareMcpConsentCeiling({...cfEntry,...altered},server,baseScopes),/plugin_oauth_provider_selected_untrusted/);
  assert.throws(()=>cloudflareMcpConsentCeiling(cfEntry,{...server,token:'https://evil.example/token'},baseScopes),/plugin_oauth_provider_selected_untrusted/);
  assert.throws(()=>cloudflareMcpConsentCeiling(cfEntry,{...server,scopes:['account:read']},baseScopes),/plugin_oauth_scope_request_invalid/);
  assert.equal(cloudflareMcpConsentCeiling({...cfEntry,scopeSource:null},server,baseScopes),null);
});
