import test from 'node:test';
import assert from 'node:assert/strict';
import {
  beginLinkAuthorization, hashLinkState, exchangeLinkCode, refreshLinkGrant, revokeLinkGrant, createLinkWallet, prepareMachinePayment,
  LINK_SCOPES,
} from '../dist/commerce/index.js';
const config = { clientId: 'fixture-client', clientSecret: 'fixture-secret', publishableKey: 'pk_live_fixture', redirectUri: 'https://studio.example/api/payments/agentic/callback' };
const now = Math.floor(Date.now()/1000);
const grant = { access_token: 'fixture-customer-access', refresh_token: 'fixture-customer-refresh', expires_at: now + 3600,
  scopes: Object.values(LINK_SCOPES), financialActions: ['read_source_details','read_balances','read_link_transactions'] };
const proposal = { amount: 2999, currency: 'usd', merchantName: 'Fixture Merchant', merchantUrl: 'https://merchant.example/checkout',
  description: 'The customer asked to buy the specified item at the quoted total of 29.99 USD, including the displayed fees and shipping.', idempotencyKey: 'run_1', networkId: 'profile_1' };
const token = (extra = {}) => ({ access_token: 'new-access', refresh_token: 'new-refresh', token_type: 'Bearer', expires_in: 3600, scope: LINK_SCOPES.identity, ...extra });
test('OAuth uses PKCE S256, unique state, exact redirect and fine-grained financial details', async () => {
  const a = await beginLinkAuthorization(config, { payments: true, financialActions: ['read_balances'] });
  const b = await beginLinkAuthorization(config, { payments: true, financialActions: ['read_balances'] });
  const url = new URL(a.authorizeUrl);
  assert.equal(url.origin, 'https://login.link.com');
  assert.equal(url.searchParams.get('redirect_uri'), config.redirectUri);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(await hashLinkState(url.searchParams.get('state')), a.stateHash);
  assert.notEqual(a.stateHash, b.stateHash);
  assert.match(a.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(JSON.parse(url.searchParams.get('authorization_details')), [{ type: 'source', actions: ['read_balances'] }]);
  assert.ok(!a.authorizeUrl.includes(config.clientSecret) && !a.authorizeUrl.includes(a.verifier));
});
test('token exchange, rotation and revoke go only to Link with publishable-key authorization', async () => {
  const calls = [];
  const net = async (url, init) => {
    calls.push([new URL(url), init]);
    return Response.json(calls.length === 1 ? token({ scope: [LINK_SCOPES.identity,LINK_SCOPES.balances].join(' '),
      authorization_details: [{type:'source', actions:['read_balances','read_external_transactions']}] }) :
      calls.length === 2 ? token({refresh_token:'rotated',scope:Object.values(LINK_SCOPES).join(' ')}) : {});
  };
  const first = await exchangeLinkCode(config,'code','a'.repeat(43),net);
  assert.deepEqual(first.financialActions,['read_balances']);
  assert.ok(!first.scopes.includes(LINK_SCOPES.spend));
  const refreshed = await refreshLinkGrant(config,first,net);
  assert.equal(refreshed.refresh_token,'rotated');
  assert.ok(!refreshed.scopes.includes(LINK_SCOPES.spend), 'refresh cannot expand grant');
  await revokeLinkGrant(config, refreshed, net);
  assert.deepEqual(calls.map(c => c[0].pathname), ['/auth/token','/auth/token','/auth/revoke']);
  for (const [url,init] of calls) {
    assert.equal(url.origin,'https://login.link.com');
    assert.equal(init.headers.authorization,'Bearer '+config.publishableKey);
    assert.equal(init.redirect,'error');
    assert.equal(init.body.get('client_secret'),config.clientSecret);
  }
  assert.equal(calls[2][1].body.get('token'),'rotated');
  await assert.rejects(refreshLinkGrant(config, first, async()=>Response.json(token())), {code:'link_token_response_invalid'});
});
test('provider call uses the official SDK, asks for explicit approval, and strips card/SPT fields', async () => {
  const calls = [];
  const sdkResponse = {id:'spend_1', status:'created', amount:2999,currency:'usd',created_at:'2027-01-01',updated_at:'2027-01-01',
    shared_payment_token:{id:'spt_private'},card:{number:'do-not-return',cvc:'private'}};
  const fetchImpl = async (url,init) => {
    calls.push([new URL(url),init]);
    assert.equal(new Headers(init.headers).get('authorization'),'Bearer '+grant.access_token);
    assert.equal(init.redirect,'error');
    if (new URL(url).pathname.endsWith('/request_approval')) return Response.json({id:'spend_1',approval_link:'https://link.com/approve/fixture'});
    return Response.json(sdkResponse);
  };
  const wallet = createLinkWallet(grant,{mode:'test',fetchImpl});
  const result = await wallet.proposeSpend(proposal);
  const sent = JSON.parse(calls[0][1].body);
  assert.equal(sent.test,true); assert.equal(sent.request_approval,true); assert.equal(sent.idempotency_key,'run_1');
  assert.equal(sent.credential_type,'shared_payment_token'); assert.equal(sent.network_id,'profile_1');
  assert.equal(sent.use_approval_policy,undefined);
  assert.equal(result.status,'pending_approval'); assert.equal(result.approvalUrl,'https://link.com/approve/fixture');
  assert.ok(!JSON.stringify(result).includes('spt_private') && !JSON.stringify(result).includes('do-not-return'));
  await assert.rejects(wallet.proposeSpend({...proposal, amount:1.4}),{code:'link_spend_invalid'});
  assert.equal(calls.length, 2);
});
test('financial data is action-scoped, source-selected, date-bounded, and minimized', async () => {
  let calls=0;
  const wallet=createLinkWallet(grant,{mode:'test',fetchImpl:async (url) => {
    calls++;
    const u=new URL(url);
    if (u.pathname.endsWith('/sources')) return Response.json({data:[{id:'src_1',name:'Example',type:'bank_account',bank_account:{last4:'1234',number:'private'},granted_actions:['read_balances']}],has_more:false});
    throw Error('unexpected provider call');
  }});
  const sources=await wallet.listSources();
  assert.equal(sources.items[0].last4,'1234');
  assert.ok(!JSON.stringify(sources).includes('private'));
  await assert.rejects(wallet.listBalances({}),{code:'link_source_selection_required'});
  await assert.rejects(wallet.listTransactions({origin:'external_connection',startDate:'2026-01-01',endDate:'2026-01-30',sources:['src_1']}),{code:'link_consent_required'});
  await assert.rejects(wallet.listTransactions({origin:'link',startDate:'2026-02-30',endDate:'2026-03-01'}),{code:'link_date_invalid'});
  assert.equal(calls,1);
});
test('machine payment never probes an arbitrary endpoint', async () => {
  let hits=0;
  await assert.rejects(prepareMachinePayment(grant,{mode:'test',currency:'usd',maxAmount:1000,allowedEndpoints:['https://seller.example/pay']},
    {url:'https://internal.example/secret',method:'GET'},proposal,async()=>{hits++;return new Response('');}),{code:'machine_endpoint_not_allowed'});
  assert.equal(hits,0);
});

test('MPP probes, binds a Stripe charge challenge, waits for approval and submits only the SPT', async () => {
  const {completeMachinePayment}=await import('../dist/commerce/index.js');
  const seller='https://seller.example/pay';
  const policy={mode:'test',currency:'usd',maxAmount:3000,allowedEndpoints:[seller]};
  const charge=amount=>'Payment id="challenge_fixture", realm="seller.example", method="stripe", intent="charge", request="'+
    Buffer.from(JSON.stringify({amount:String(amount),currency:'usd',methodDetails:{networkId:'profile_1'}})).toString('base64url')+'"';
  let approved=false, paid=0, changed=false;
  const fetchImpl=async(input,init={})=>{
    const url=new URL(input instanceof Request?input.url:input);
    const headers=new Headers(init.headers ?? (input instanceof Request?input.headers:{}));
    if(url.href===seller){
      const auth=headers.get('authorization');
      assert.ok(!auth?.includes(grant.access_token),'customer OAuth token never reaches seller');
      if(auth?.startsWith('Payment ')){paid++;return new Response('private seller response',{status:200});}
      return new Response(null,{status:402,headers:{'www-authenticate':charge(changed?3000:2999)}});
    }
    assert.equal(url.origin,'https://api.link.com');
    const row={id:'spend_1',status:approved?'approved':'pending_approval',amount:2999,currency:'usd',network_id:'profile_1',credential_type:'shared_payment_token',
      merchant_url:seller,created_at:'2027-01-01',updated_at:'2027-01-01',approval_url:'https://link.com/approve/fixture'};
    if(url.pathname==='/spend_requests') return Response.json(row);
    if(url.pathname==='/spend_requests/spend_1') return Response.json({...row,shared_payment_token:{id:'spt_fixture'}});
    throw Error('unexpected request');
  };
  const intent=await prepareMachinePayment(grant,policy,{url:seller,method:'GET'},proposal,fetchImpl);
  assert.equal(intent.amount,2999);
  assert.equal(intent.spend.status,'pending_approval');
  await assert.rejects(completeMachinePayment(grant,policy,intent,fetchImpl),{code:'machine_approval_required'});
  assert.equal(paid,0);
  approved=true; changed=true;
  await assert.rejects(completeMachinePayment(grant,policy,intent,fetchImpl),{code:'machine_payment_outcome_unknown'});
  assert.equal(paid,0);
  changed=false;
  assert.deepEqual(await completeMachinePayment(grant,policy,intent,fetchImpl),{spendId:'spend_1',httpStatus:200,status:'transport_response_unverified'});
  assert.equal(paid,1);
});
