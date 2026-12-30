import test from 'node:test';
import assert from 'node:assert/strict';
import { discoverMcpAuth } from './mcp-discovery.js';

const resource='https://mcp.example.com/mcp';
const resourceMetadataUrl='https://mcp.example.com/.well-known/oauth-protected-resource';
const issuer='https://iam.example.com';
const authorizationServerMetadataUrl=issuer+'/.well-known/oauth-authorization-server';
const resourceMetadata={
  resource,
  authorization_servers:[issuer],
  scopes_supported:['iam:profile','mcp:tools','mcp:userinfo'],
  default_scopes:['iam:profile','mcp:userinfo'],
};
const authorizationMetadata={
  issuer,
  authorization_endpoint:issuer+'/oauth/authorize',
  token_endpoint:issuer+'/oauth/token',
  registration_endpoint:issuer+'/oauth/register',
  userinfo_endpoint:issuer+'/oauth/userinfo',
  code_challenge_methods_supported:['S256'],
  grant_types_supported:['authorization_code'],
  token_endpoint_auth_methods_supported:['none','client_secret_post'],
  scopes_supported:['iam:profile','mcp:tools','mcp:userinfo'],
};

function jsonResponse(value){
  return new Response(JSON.stringify(value),{status:200,headers:{'content-type':'application/json'}});
}

test('discovers a split-origin authorization server advertised by protected-resource metadata',async()=>{
  const requested=[];
  const found=await discoverMcpAuth(resource,async url=>{
    requested.push(String(url));
    if(String(url)===resourceMetadataUrl)return jsonResponse(resourceMetadata);
    if(String(url)===authorizationServerMetadataUrl)return jsonResponse(authorizationMetadata);
    return new Response('not found',{status:404});
  },{resourceMetadataUrl,authorizationServerMetadataUrl,expectedIssuer:issuer});

  assert.equal(found.resource,resource);
  assert.equal(found.server.issuer,issuer);
  assert.equal(found.server.userinfo,issuer+'/oauth/userinfo');
  assert.deepEqual(found.scopes,['iam:profile','mcp:tools','mcp:userinfo']);
  assert.deepEqual(found.defaultScopes,['iam:profile','mcp:userinfo']);
  assert.deepEqual(requested,[resourceMetadataUrl,authorizationServerMetadataUrl]);
});

test('preserves large dynamic capability catalogs and filters default scopes to supported scopes',async()=>{
  const scopes=Array.from({length:176},(_,index)=>'capability.'+index);
  const defaults=scopes.filter((_,index)=>index%2===0);
  const found=await discoverMcpAuth(resource,async url=>{
    if(String(url)===resourceMetadataUrl)return jsonResponse({
      ...resourceMetadata,scopes_supported:scopes,default_scopes:[...defaults,'not.supported'],
    });
    if(String(url)===authorizationServerMetadataUrl)return jsonResponse(authorizationMetadata);
    return new Response('not found',{status:404});
  },{resourceMetadataUrl,authorizationServerMetadataUrl,expectedIssuer:issuer});
  assert.equal(found.scopes.length,176);
  assert.deepEqual(found.defaultScopes,defaults);
});

test('rejects an authorization server that does not match the advertised issuer',async()=>{
  await assert.rejects(discoverMcpAuth(resource,async url=>{
    if(String(url)===resourceMetadataUrl)return jsonResponse(resourceMetadata);
    if(String(url)===authorizationServerMetadataUrl)return jsonResponse({...authorizationMetadata,issuer:'https://attacker.example'});
    return new Response('not found',{status:404});
  },{resourceMetadataUrl,authorizationServerMetadataUrl,expectedIssuer:issuer}),
  error=>error.code==='plugin_oauth_issuer_untrusted');
});

test('rejects protected-resource metadata URLs hosted outside the resource origin',async()=>{
  await assert.rejects(discoverMcpAuth(resource,async()=>jsonResponse(resourceMetadata),{
    resourceMetadataUrl:'https://other.example/.well-known/oauth-protected-resource',
    authorizationServerMetadataUrl,expectedIssuer:issuer,
  }),error=>error.code==='mcp_resource_metadata_url_untrusted');
});

test('preserves all 405 advertised authorization server scopes without changing resource bootstrap scopes',async()=>{
  const scopes=['user:read','account:read',...Array.from({length:403},(_,i)=>'api:scope'+i)];
  const found=await discoverMcpAuth(resource,async url=>{
    if(String(url)===resourceMetadataUrl)return jsonResponse({...resourceMetadata,scopes_supported:scopes.slice(0,2)});
    if(String(url)===authorizationServerMetadataUrl)return jsonResponse({...authorizationMetadata,scopes_supported:scopes});
    return new Response('not found',{status:404});
  },{resourceMetadataUrl,authorizationServerMetadataUrl,expectedIssuer:issuer});
  assert.deepEqual(found.scopes,scopes.slice(0,2));
  assert.deepEqual(found.server.scopes,scopes);
});
