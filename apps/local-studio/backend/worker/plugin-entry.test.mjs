import test from 'node:test';
import assert from 'node:assert/strict';
import { entryFromDefinition, genericToolPermission } from './plugin-entry.js';

const endpoint='https://mcp.example.com/mcp';
const base={id:'plg_custom123',plugin_key:'mcp-custom123',plugin_kind:'mcp',endpoint_url:endpoint,
  config_json:JSON.stringify({oauth_resource:endpoint,oauth_scopes:[]}),
  metadata_json:JSON.stringify({custom_mcp:true,identity_mode:'none'})};

test('allows no-auth only for an explicitly account-added custom MCP',()=>{
  const entry=entryFromDefinition({...base,auth_type:'none'});
  assert.equal(entry.authType,'none');
  assert.equal(entry.identityMode,'none');
  assert.equal(entry.standard,true);
  assert.equal(entry.generic,true);
  assert.equal(entry.oauthResource,endpoint);
});

test('does not weaken OAuth requirements for catalog or first-party MCP definitions',()=>{
  assert.throws(()=>entryFromDefinition({...base,auth_type:'none',metadata_json:JSON.stringify({identity_mode:'none'})}),
    error=>error.code==='plugin_catalog_permissions_unavailable');
  assert.throws(()=>entryFromDefinition({...base,auth_type:'oauth',metadata_json:JSON.stringify({custom_mcp:true,identity_mode:'studio_handoff'})}),
    error=>error.code==='plugin_catalog_permissions_unavailable');
  const oauth=entryFromDefinition({...base,auth_type:'oauth',metadata_json:JSON.stringify({custom_mcp:true,identity_mode:'oauth_state_bound'})});
  assert.equal(oauth.authType,'oauth');
  assert.equal(oauth.identityMode,'oauth_state_bound');
});

test('generic MCP writes still require approval without OAuth',()=>{
  assert.equal(genericToolPermission({name:'read',annotations:{readOnlyHint:true}}).requiresApproval,false);
  assert.equal(genericToolPermission({name:'write',annotations:{readOnlyHint:false}}).requiresApproval,true);
});

test('explicitly standard OAuth MCPs require state-bound identity',()=>{
  const entry=entryFromDefinition({...base,auth_type:'oauth',metadata_json:JSON.stringify({standard_mcp:true,identity_mode:'oauth_state_bound'})});
  assert.equal(entry.standard,true);
  assert.equal(entry.identityMode,'oauth_state_bound');
  assert.throws(()=>entryFromDefinition({...base,auth_type:'oauth',metadata_json:JSON.stringify({standard_mcp:true,identity_mode:'studio_handoff'})}),
    error=>error.code==='plugin_catalog_permissions_unavailable');
});

test('first-party split-origin metadata selects standard account-bound OAuth',()=>{
  const resourceMetadataUrl='https://mcp.example.com/.well-known/oauth-protected-resource';
  const authorizationServerMetadataUrl='https://iam.example.com/.well-known/oauth-authorization-server';
  const entry=entryFromDefinition({
    ...base,
    auth_type:'oauth',
    config_json:JSON.stringify({oauth_resource:endpoint,resource_metadata_url:resourceMetadataUrl,
      authorization_server_metadata_url:authorizationServerMetadataUrl}),
    metadata_json:JSON.stringify({provider_home:'https://iam.example.com'}),
  });
  assert.equal(entry.standard,true);
  assert.equal(entry.identityMode,'oauth_state_bound');
  assert.equal(entry.firstParty,true);
  assert.equal(entry.oauthIssuer,'https://iam.example.com');
  assert.equal(entry.resourceMetadataUrl,resourceMetadataUrl);
  assert.equal(entry.authorizationServerMetadataUrl,authorizationServerMetadataUrl);
});
