import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { handleStripeLinkOAuth, resolveLinkAccessToken } from './stripe-link-oauth.js';
import { getPluginOAuthCredentials } from './plugin-oauth-store.js';

const ORIGIN='https://studio.example.test';
const prefix='/api/oauth/stripe-link/';
const scopes=['userinfo:read','payment_methods.agentic'];
function fixture(){
  const f=createPluginOAuthTestFixture({providers:[{id:'plg_abcde12345678901',pluginKey:'stripe-link',provider:'stripe_link',connectUrl:null,defaults:scopes,available:scopes,required:scopes}]});
  Object.assign(f.env,{LINK_OAUTH_CLIENT_ID:'client-test',LINK_OAUTH_CLIENT_SECRET:'secret-test',LINK_OAUTH_PUBLISHABLE_KEY:'pk_test_dummy',LINK_OAUTH_REDIRECT_URI:ORIGIN+prefix+'callback'});
  return f;
}
const responseTokens=(n=1,scope=scopes.join(' '))=>Response.json({access_token:'access-'+n,refresh_token:'refresh-'+n,token_type:'Bearer',expires_in:3600,scope});
const route=(f,action,{account='acct_one',method=['start','disconnect'].includes(action)?'POST':'GET',origin=ORIGIN,query='',fetchImpl}={})=>handleStripeLinkOAuth(new Request(ORIGIN+prefix+action+query,{method,headers:{origin}}),f.env,{resolveAccountId:async()=>account,fetchImpl});
async function begin(f){
  const res=await route(f,'start');
  assert.equal(res.status,200);
  return new URL((await res.json()).authorize_url);
}
const callbackQuery=auth=>'?code=code-test&state='+encodeURIComponent(auth.searchParams.get('state'));
async function connect(f){
  const auth=await begin(f);
  const res=await route(f,'callback',{query:callbackQuery(auth),fetchImpl:async (url,init)=>{
    assert.equal(url,'https://login.link.com/auth/token');
    assert.equal(init.headers.authorization,'Bearer pk_test_dummy');
    assert.equal(init.body.get('client_secret'),'secret-test');
    assert.equal(init.body.get('redirect_uri'),ORIGIN+prefix+'callback');
    assert.equal(createHash('sha256').update(init.body.get('code_verifier')).digest('base64url'),auth.searchParams.get('code_challenge'));
    return responseTokens();
  }});
  assert.equal(res.status,303);
  assert.equal(new URL(res.headers.get('location')).searchParams.get('wallet'),'connected');
  return auth;
}

test('start requires authentication, same origin, POST and configured credentials',async()=>{
  const f=fixture();
  assert.equal((await route(f,'start',{account:null})).status,401);
  assert.equal((await route(f,'start',{origin:'https://evil.example'})).status,403);
  assert.equal((await route(f,'start',{method:'GET'})).status,405);
  f.env.LINK_OAUTH_CLIENT_SECRET='';
  assert.equal((await route(f,'start')).status,503);
  assert.equal((await (await route(f,'status')).json()).configured,false);
});

test('PKCE start, encrypted account grant, exact scopes, replay prevention and account isolation',async()=>{
  const f=fixture(), auth=await begin(f);
  assert.equal(auth.origin,'https://login.link.com');
  assert.equal(auth.pathname,'/auth');
  assert.equal(auth.searchParams.get('scope'),scopes.join(' '));
  assert.equal(auth.searchParams.get('code_challenge_method'),'S256');
  assert.equal(auth.searchParams.get('response_type'),'code');
  assert.equal(auth.searchParams.has('client_secret'),false);
  const pending=f.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_states').get();
  assert.equal(pending.account_id,'acct_one');
  assert.equal(pending.state_hash,createHash('sha256').update(auth.searchParams.get('state')).digest('hex'));
  assert.ok(!pending.verifier_ciphertext.includes(auth.searchParams.get('state')));
  let exchanges=0;
  const query=callbackQuery(auth), fetchImpl=async()=>{exchanges++;return responseTokens();};
  assert.equal((await route(f,'callback',{account:'acct_two',query,fetchImpl})).status,400);
  assert.equal(exchanges,0);
  assert.equal((await route(f,'callback',{query,fetchImpl})).status,303);
  assert.equal((await route(f,'callback',{query,fetchImpl})).status,400);
  assert.equal(exchanges,1);
  const grant=f.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants').get();
  assert.equal(grant.account_id,'acct_one');
  assert.equal(f.sqlite.prepare('SELECT composer_visible FROM agentsam_plugin_installations').get().composer_visible,0);
  assert.ok(!grant.credentials_ciphertext.includes('refresh-1'));
  assert.equal((await getPluginOAuthCredentials(f.env,grant)).refresh_token,'refresh-1');
  const status=await (await route(f,'status')).json();
  assert.equal(status.authorized,true);
  assert.deepEqual(status.scopes,scopes);
  assert.equal(JSON.stringify(status).includes('access-1'),false);
  assert.equal((await (await route(f,'status',{account:'acct_two'})).json()).authorized,false);
  assert.equal((await route(f,'start')).status,409);
});

test('token exchange verifies PKCE, rotates refresh token under lease and revokes upstream before clearing local grant',async()=>{
  const f=fixture(); await connect(f);
  f.sqlite.prepare('UPDATE agentsam_plugin_oauth_grants SET expires_at=1').run();
  const token=await resolveLinkAccessToken(f.env,'acct_one',ORIGIN,async(url,init)=>{
    assert.equal(url,'https://login.link.com/auth/token');
    assert.equal(init.body.get('grant_type'),'refresh_token');
    assert.equal(init.body.get('refresh_token'),'refresh-1');
    return responseTokens(2);
  });
  assert.equal(token.access_token,'access-2');
  const failed=await route(f,'disconnect',{fetchImpl:async()=>new Response(null,{status:503})});
  assert.equal(failed.status,502);
  assert.equal((await (await route(f,'status')).json()).authorized,true);
  const revoked=await route(f,'disconnect',{fetchImpl:async(url,init)=>{
    assert.equal(url,'https://login.link.com/auth/revoke');
    assert.equal(init.body.get('token'),'refresh-2');
    assert.equal(init.body.get('token_type_hint'),'refresh_token');
    return new Response(null,{status:200});
  }});
  assert.equal(revoked.status,200);
  const row=f.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants').get();
  assert.equal(row.credentials_ciphertext,null);
  assert.ok(row.revoked_at);
  assert.equal((await (await route(f,'status')).json()).authorized,false);
  await assert.rejects(()=>resolveLinkAccessToken(f.env,'acct_one',ORIGIN),/wallet_not_connected/);
});

test('cancelled, expired, unbound, missing-scope and disconnected pending state cannot create a grant',async()=>{
  const f=fixture();
  let auth=await begin(f);
  const cancel=await route(f,'callback',{query:'?error=access_denied&state='+auth.searchParams.get('state'),fetchImpl:async()=>{throw Error('unexpected token exchange');}});
  assert.equal(cancel.status,303);
  assert.equal(new URL(cancel.headers.get('location')).searchParams.get('wallet'),'cancelled');
  auth=await begin(f);
  assert.equal((await route(f,'callback',{query:callbackQuery(auth),fetchImpl:async()=>responseTokens(1,'userinfo:read')})).status,502);
  auth=await begin(f);
  f.sqlite.prepare('UPDATE agentsam_plugin_oauth_states SET expires_at=1').run();
  assert.equal((await route(f,'callback',{query:callbackQuery(auth)})).status,400);
  auth=await begin(f);
  assert.equal((await route(f,'disconnect')).status,200);
  assert.equal((await route(f,'callback',{query:callbackQuery(auth)})).status,400);
  assert.equal(f.sqlite.prepare('SELECT COUNT(*) AS n FROM agentsam_plugin_oauth_grants').get().n,0);
});
