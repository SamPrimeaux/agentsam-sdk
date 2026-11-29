import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveMcpCliAccount,handleMcpWorkspacePolicy} from './studio-mcp-authority.js';

const request=(suffix='',method='GET',bearer='fixture')=>new Request('https://agentsam.inneranimalmedia.com/api/settings/mcps'+suffix,{method,headers:{authorization:'Bearer '+bearer}});
const db={prepare(sql){return {bind(id){return {async first(){assert.match(sql,/accounts/);return id==='a'?{id}:null}}}}}};
const env={DB:db,IAM_OAUTH_ISSUER:'https://issuer.example'};
const context=(auth_type,tokenPermissions,owner_account_id='a')=>async()=>Response.json({auth_type,tokenPermissions,owner_account_id});
test('MCP registration requires explicit account OAuth write scope, not an API key or resource token',async()=>{
  const good=context('agentsam_browser_oauth',['iam:agent']);
  assert.equal(await resolveMcpCliAccount(request(),env,'register',good),'a');
  for(const [type,scopes] of [['agentsam_browser_oauth',['iam:profile']],['agentsam_api_key',['account:read','iam:agent']],['mcp_oauth',['iam:agent']]]) {
    assert.equal(await resolveMcpCliAccount(request(),env,'register',context(type,scopes)),null);
  }
  assert.equal(await resolveMcpCliAccount(request(),env,'register',context('agentsam_browser_oauth',['iam:agent'],'other')),null);
});
test('local workspace policy requires existing delegated local execution scope and account read scope',async()=>{
  assert.equal(await resolveMcpCliAccount(request(),env,'workspace',context('agentsam_api_key',['account:read','terminal:exec:local'])),'a');
  assert.equal(await resolveMcpCliAccount(request(),env,'workspace',context('agentsam_api_key',['account:read'])),null);
  assert.equal(await resolveMcpCliAccount(request(),env,'workspace',context('agentsam_api_key',['terminal:exec:remote','account:read'])),null);
});
test('workspace policy denies anonymous callers, mutations and unrecognized operations',async()=>{
  const suffix='/workspace-policy?workspace_id=w&connection_id=c&operation=workspace.write';
  assert.equal((await handleMcpWorkspacePolicy(request(suffix),env,null)).status,401);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix,'POST'),env,'a')).status,405);
  assert.equal((await handleMcpWorkspacePolicy(request(suffix),env,'a')).status,400);
});

const keyEnv=(row,issuer)=>({DB:{prepare(sql){return {bind(value){return {async first(){
  if(/agentsam_api_credentials/.test(sql))return value===KEY_HASH?row:null;
  return value==='a'?{id:value}:null;
}}}}}},...(issuer?{IAM_OAUTH_ISSUER:issuer}:{})});
const KEY='aak_'+'0'.repeat(48);
const KEY_HASH=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(KEY))),b=>b.toString(16).padStart(2,'0')).join('');
const keyRow=(over={})=>({account_id:'a',authority_type:'account',scopes_json:JSON.stringify(['account:read','terminal:exec:local']),expires_at_unix:null,revoked_at_unix:null,...over});
test('aak_ keys authenticate locally with no platform issuer configured',async()=>{
  const never=async()=>{throw new Error('issuer must not be called');};
  assert.equal(await resolveMcpCliAccount(request('','GET',KEY),keyEnv(keyRow()),'workspace',never),'a');
  assert.equal(await resolveMcpCliAccount(request('','GET',KEY),keyEnv(keyRow({scopes_json:'["account:read"]'})),'workspace',never),null);
  // API keys never satisfy MCP registration, and revoked/expired/service/unknown keys fail closed.
  assert.equal(await resolveMcpCliAccount(request('','GET',KEY),keyEnv(keyRow({scopes_json:'["account:read","iam:agent"]'})),'register',never),null);
  for(const over of [{revoked_at_unix:1},{expires_at_unix:1},{authority_type:'service'}])
    assert.equal(await resolveMcpCliAccount(request('','GET',KEY),keyEnv(keyRow(over)),'workspace',never),null);
  assert.equal(await resolveMcpCliAccount(request('','GET','aak_'+'1'.repeat(48)),keyEnv(keyRow()),'workspace',never),null);
});
test('a non-aak_ bearer without a configured remote issuer is rejected without any network call',async()=>{
  const never=async()=>{throw new Error('issuer must not be called');};
  assert.equal(await resolveMcpCliAccount(request('','GET','opaque-token'),keyEnv(keyRow()),'workspace',never),null);
});


test('remote MCP account authority rejects redirects without forwarding the bearer',async()=>{
  let calls=0;
  const fetcher=async(_url,init)=>{
    calls+=1;
    assert.equal(init.redirect,'manual');
    return new Response(null,{status:302,headers:{location:'https://attacker.example/collect'}});
  };
  assert.equal(await resolveMcpCliAccount(request(),env,'workspace',fetcher),null);
  assert.equal(calls,1);
});
