import test from 'node:test';
import assert from 'node:assert/strict';
import { createPluginOAuthTestFixture } from './plugin-oauth-test-fixture.mjs';
import { handleAgenticCommerceRoutes } from './agentic-commerce-routes.js';
import { LINK_SCOPES } from '@inneranimalmedia/agentsam-payments/commerce';

const origin = 'https://studio.example';
const prefix = '/api/payments/agentic/';
const principal = { userId:'user_a', accountId:'account_a' };
const fixture = () => {
  const f = createPluginOAuthTestFixture({ providers: [{ id:'plg_link',pluginKey:'stripe-link',provider:'stripe-link',
    connectUrl:prefix+'connect',defaults:[LINK_SCOPES.identity],available:Object.values(LINK_SCOPES),required:[] }] });
  Object.assign(f.env, { STRIPE_LINK_CLIENT_ID:'link-client', STRIPE_LINK_CLIENT_SECRET:'fixture-secret',
    STRIPE_LINK_PUBLISHABLE_KEY:'pk_live_fixture', STRIPE_LINK_REDIRECT_URI:origin+prefix+'callback' });
  return f;
};
function transport() {
  const calls=[];
  let refresh=0;
  const fetchImpl=async (url,init)=>{
    const u=new URL(url);
    calls.push({path:u.pathname,origin:u.origin,body:init.body});
    if (u.pathname==='/auth/token') {
      const rotating=init.body.get('grant_type')==='refresh_token';
      refresh+=Number(rotating);
      return Response.json({access_token:rotating?'rotated-access':'initial-access',refresh_token:rotating?'rotated-refresh':'initial-refresh',
        token_type:'Bearer',expires_in:rotating?3600:30,scope:LINK_SCOPES.identity+' '+LINK_SCOPES.spend});
    }
    if (u.pathname==='/userinfo') return Response.json({id:'link_customer_1',email:'private@example.test'});
    if (u.pathname==='/auth/revoke') return Response.json({});
    if (u.pathname==='/spend_requests') return Response.json({id:'spend_test',status:'pending_approval',approval_url:'https://link.com/approve/fixture',
      amount:2999,currency:'usd',created_at:'2027-01-01',updated_at:'2027-01-01',card:{number:'private-card'}});
    throw new Error('not implemented');
  };
  return {calls,fetchImpl,refreshCount:()=>refresh};
}
const call = (f, net, action, body, actor=principal, requestOrigin=origin) => handleAgenticCommerceRoutes(
  new Request(origin+prefix+action,{method:body===undefined?'GET':'POST',headers:body===undefined?{}:{origin:requestOrigin},body:body===undefined?undefined:JSON.stringify(body)}),
  f.env,{resolvePrincipal:async()=>actor,fetchImpl:net.fetchImpl});
const connect=async(f,n)=>{
  const result=await call(f,n,'connect',{payments:true,financialActions:[]});
  assert.equal(result.status,200);
  const state=new URL((await result.json()).authorizeUrl).searchParams.get('state');
  return state;
};
const callback = state => 'callback?code=fixture-code&state='+state;
test('host rejects unauthenticated, cross-site and unregistered access without provider requests', async()=>{
  const f=fixture(),n=transport();
  assert.equal((await call(f,n,'connect',{payments:true},null)).status,401);
  assert.equal((await call(f,n,'connect',{payments:true},principal,'https://evil.example')).status,403);
  f.sqlite.exec('DELETE FROM agentsam_plugins');
  assert.equal((await call(f,n,'connect',{payments:true})).status,503);
  assert.equal(n.calls.length,0);
});
test('real canonical vault/state/grant lifecycle: actor binding, PKCE, single-use state, rotating refresh and revocation',async()=>{
  const f=fixture(),n=transport(),state=await connect(f,n);
  assert.equal((await call(f,n,callback(state),undefined,{...principal,userId:'user_b'})).status,400);
  assert.equal((await call(f,n,callback(state))).status,303);
  assert.equal((await call(f,n,callback(state))).status,400);
  assert.equal(n.calls.filter(c=>c.path==='/auth/token').length,1);
  const stored=f.sqlite.prepare('SELECT * FROM agentsam_plugin_oauth_grants').get();
  assert.ok(stored.credentials_ciphertext && !stored.credentials_ciphertext.includes('initial-refresh'));
  const connections=(await (await call(f,n,'connections')).json()).connections;
  assert.equal(connections.length,1);
  const id=connections[0].id;
  assert.equal((await (await call(f,n,'connections',undefined,{...principal,userId:'user_b'})).json()).connections.length,0);
  assert.equal((await call(f,n,'spend',{connectionId:id}, {...principal,userId:'user_b'})).status,404);
  const proposal={amount:2999,currency:'usd',idempotencyKey:'run_1',merchantName:'Example',merchantUrl:'https://merchant.example/checkout',
    description:'The customer requests the specific purchase of an item from Example for 29.99 USD including all displayed fees.'};
  const responses=await Promise.all([call(f,n,'spend',{connectionId:id,proposal}),call(f,n,'spend',{connectionId:id,proposal})]);
  for (const res of responses) {
    assert.equal(res.status,200);
    assert.ok(!JSON.stringify(await res.json()).includes('private-card'));
  }
  assert.equal(n.refreshCount(),1);
  assert.ok(n.calls.filter(c=>c.path==='/spend_requests').every(c=>JSON.parse(c.body).test===true));
  assert.equal((await call(f,n,'disconnect',{connectionId:id})).status,200);
  assert.equal(n.calls.find(c=>c.path==='/auth/revoke').body.get('token'),'rotated-refresh');
  assert.equal(f.sqlite.prepare('SELECT credentials_ciphertext FROM agentsam_plugin_oauth_grants').get().credentials_ciphertext,null);
});

test('agent dispatcher requires the actual consenting actor, registry identity, and mandatory confirmation',async()=>{
  const {authorizeLinkAgentTool,createAgenticCommerceToolHandlers}=await import('./agentic-commerce-tools.js');
  const f=fixture(),n=transport(),state=await connect(f,n);
  assert.equal((await call(f,n,callback(state))).status,303);
  const id=f.sqlite.prepare('SELECT installation_id FROM agentsam_plugin_oauth_grants').get().installation_id;
  const key='stripe-link.propose_spend';
  const tool={tool_key:key,handler_key:key,plugin_key:'stripe-link',risk_level:'critical'};
  assert.equal(await authorizeLinkAgentTool(f.env,principal,tool),true);
  assert.equal(await authorizeLinkAgentTool(f.env,{...principal,userId:null},tool),false);
  assert.equal(await authorizeLinkAgentTool(f.env,{...principal,userId:'user_b'},tool),false);
  assert.equal(await authorizeLinkAgentTool(f.env,principal,{...tool,risk_level:'low'}),false);
  const handlers=createAgenticCommerceToolHandlers(f.env,{principal,origin,fetchImpl:n.fetchImpl});
  await assert.rejects(handlers[key]({tool,args:{connectionId:id},context:{accountId:'other'}}),{code:'link_agent_tool_not_authorized'});
  await assert.rejects(handlers[key]({tool,args:{connectionId:id},context:{accountId:principal.accountId,pluginInstallationId:'other'}}),{code:'link_connection_required'});
  const proposal={amount:2999,currency:'usd',idempotencyKey:'agent_run_1',merchantName:'Example',merchantUrl:'https://merchant.example/checkout',
    description:'The customer requests the specific purchase of an item from Example for 29.99 USD including all displayed fees.'};
  const receipt=await handlers[key]({tool,args:{connectionId:id,proposal},context:{accountId:principal.accountId}});
  assert.equal(receipt.status,'pending_approval');
});

test('browser connection page is authenticated, same-origin and redirects only to Link',async()=>{
  const {handleLinkConnectPage}=await import('./agentic-commerce-connect-page.js');
  const f=fixture(),n=transport(),path=origin+'/api/connections/stripe-link/start';
  const options={resolvePrincipal:async()=>principal,fetchImpl:n.fetchImpl};
  const page=await handleLinkConnectPage(new Request(path),f.env,options);
  assert.equal(page.status,200);
  assert.match(await page.text(),/Continue to Link/);
  const denied=await handleLinkConnectPage(new Request(path),f.env,{...options,resolvePrincipal:async()=>null});
  assert.equal(denied.status,401);
  const post=await handleLinkConnectPage(new Request(path,{method:'POST',headers:{origin},body:new URLSearchParams({payments:'1'})}),f.env,options);
  assert.equal(post.status,303);
  assert.equal(new URL(post.headers.get('location')).origin,'https://login.link.com');
});
