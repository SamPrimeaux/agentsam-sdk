import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import * as payments from '../../../../packages/agentsam-payments/dist/index.js';
import { handlePaymentsRoutes } from './payments-routes.js';
import { createStripe } from './stripe-client.js';
import { handleSubscriptionBilling, subscriptionConfig, merchantCustomer } from './subscription-billing.js';

const url = 'https://studio.example.test';
const key=['sk','test','fixture'].join('_');
const config = [{id:'basic',price:'price_basic',coupon:'intro_basic',trial_days:3},{id:'grow',price:'price_grow'}];
// Stripe identifiers in production contain no underscore beyond the prefix.
config.forEach(p=>p.price=p.price.replace('_basic','_Basic').replace('_grow','_Grow'));
function fixture(options={}) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY,email TEXT,display_name TEXT); INSERT INTO accounts VALUES(\'acc_a\',\'a@example.test\',\'A\'),(\'acc_b\',\'b@example.test\',\'B\');');
  sqlite.exec(readFileSync(new URL('../migrations/1510_billing_checkout_authority.sql',import.meta.url),'utf8'));
  sqlite.exec(`CREATE TABLE user_secrets(id TEXT PRIMARY KEY,account_id TEXT,service_name TEXT,secret_name TEXT,kind TEXT,is_active INTEGER,expires_at INTEGER,updated_at INTEGER,
    secret_value_encrypted TEXT,secret_type TEXT,description TEXT,scopes_json TEXT,created_at INTEGER,metadata_json TEXT,last_used_at INTEGER,usage_count INTEGER,
    UNIQUE(account_id,secret_name,service_name))`);
  sqlite.exec(readFileSync(new URL('../migrations/1423_agentsam_webhooks_registry.sql',import.meta.url),'utf8'));
  sqlite.exec("ALTER TABLE agentsam_webhooks ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound'");
  sqlite.exec(readFileSync(new URL('../../../../packages/agentsam-payments/migrations/0001_payments.sql',import.meta.url),'utf8'));
  const DB = {prepare(sql){const p=sqlite.prepare(sql);return {bind:(...v)=>({first:async()=>p.get(...v)??null,all:async()=>({results:p.all(...v)}),run:async()=>({meta:{changes:Number(p.run(...v).changes)}})})};}};
  const env = {DB,STRIPE_SECRET_KEY:key,STRIPE_WEBHOOK_SECRET:['whsec','fixture'].join('_'),AGENTSAM_SUBSCRIPTION_CHECKOUT_MODE:'test',
    AGENTSAM_SUBSCRIPTION_CATALOG:JSON.stringify(config)};
  const requests=[], customers=new Map(), sessions=new Map(), creations=new Map();
  let amount=2900, existing=[], loseResponse=false, invoiceStatus='paid', riskInvoice=true;
  const samplePrice=id=>({id,active:true,livemode:false,type:'recurring',currency:'usd',unit_amount:id==='price_Basic'?amount:5000,
    billing_scheme:'per_unit',recurring:{usage_type:'licensed',interval:'month',interval_count:1},
    product:{id:'prod_sample',active:true,name:id==='price_Basic'?'Basic':'Grow',description:'Platform access'}});
  const fetchImpl=async(input,init)=>{
    const u=new URL(input);const path=u.pathname;
    const b=new URLSearchParams(typeof init.body==='string'?init.body:'');
    const headers = new Headers(init.headers);
    requests.push({path,method:init.method,body:b,headers});
    if(path==='/v1/account')return Response.json({id:'acct_Merchant'});
    if(path==='/v1/customers/search'){
      const owner=u.searchParams.get('query').match(/'([^']+)'$/)?.[1];
      return Response.json({data:[...customers.values()].filter(c=>c.metadata.agentsam_account_id===owner),has_more:false});
    }
    if(path==='/v1/customers'&&init.method==='POST'){
      const owner=b.get('metadata[agentsam_account_id]');const c={id:'cus_'+owner,metadata:{agentsam_account_id:owner}};
      customers.set(c.id,c);return Response.json(c);
    }
    if(path.startsWith('/v1/customers/'))return Response.json(customers.get(path.split('/').at(-1))||{deleted:true});
    if(path.startsWith('/v1/prices/'))return Response.json(samplePrice(path.split('/').at(-1)));
    if(path.startsWith('/v1/coupons/'))return Response.json({valid:true,livemode:false,currency:'usd',amount_off:2800,duration:'repeating',duration_in_months:3});
    if(path==='/v1/subscriptions')return Response.json({data:existing,has_more:false});
    if(path.startsWith('/v1/subscriptions/')) {
      const sub=existing.find(s=>s.id===path.split('/').at(-1));
      if (!sub)return Response.json({error:{type:'invalid_request_error',message:'missing subscription'}},{status:404});
      return Response.json({...sub,customer:'cus_acc_a',livemode:false,collection_method:'charge_automatically',
        latest_invoice:{id:'in_one',status:invoiceStatus},items:{data:[{price:{id:'price_Basic'}}]}});
    }
    if(path==='/v1/invoice_payments')return Response.json({data:riskInvoice?[{id:'inpay_fixture',invoice:'in_one'}]:[],has_more:false});
    if(path==='/v1/invoices/in_one')return Response.json({id:'in_one',parent:{type:'subscription_details',subscription_details:{subscription:'sub_1'}}});
    if(path==='/v1/checkout/sessions'&&init.method==='POST'){
      const idem=headers.get('idempotency-key');
      if(!creations.has(idem)){
        const s={id:'cs_test_'+creations.size,mode:'subscription',customer:b.get('customer'),status:'open',url:'https://checkout.stripe.com/test_session'};
        creations.set(idem,s);sessions.set(s.id,s);
      }
      if(loseResponse){loseResponse=false;return Response.json({error:{type:'api_error',message:'fixture lost response'}},{status:400});}
      return Response.json(creations.get(idem));
    }
    if(path.startsWith('/v1/checkout/sessions/'))return Response.json(sessions.get(path.split('/').at(-1)));
    return Response.json({error:{type:'invalid_request_error',message:'unexpected fixture path '+path}},{status:404});
  };
  const stripe=createStripe(key,fetchImpl);
  const call=(path='/api/billing/plans',body,account='acc_a')=>handleSubscriptionBilling(new Request(url+path,
    {method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),env,stripe,account);
  const deliver=(type,object,attrs={},signing=env.STRIPE_WEBHOOK_SECRET)=>{
    const id=crypto.randomUUID(), body=JSON.stringify({id,type,livemode:false,data:{object},...attrs});
    const t=Math.floor(Date.now()/1000);
    const signature=`t=${t},v1=${createHmac('sha256',signing).update(`${t}.${body}`).digest('hex')}`;
    return handlePaymentsRoutes(new Request(url+'/api/webhooks/stripe',{method:'POST',body,headers:{'stripe-signature':signature}}),env,{payments,fetchImpl});
  };
  const route=(path='/api/billing/plans',body,account='acc_a')=>handlePaymentsRoutes(new Request(url+path,{
    method:body?'POST':'GET',headers:{origin:url,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})
  }),env,{payments,fetchImpl,resolveAccountId:async()=>account});
  const projection=()=>sqlite.prepare("SELECT subscription_status,entitlement_state,risk_hold FROM agentsam_billing_customer_links WHERE account_id='acc_a'").get();
  return {sqlite,env,stripe,requests,creations,sessions,customers,call,deliver,route,projection,setAmount:v=>amount=v,setHistory:v=>existing=v,
    setInvoice:v=>invoiceStatus=v,setRiskInvoice:v=>riskInvoice=v,lose:()=>loseResponse=true};
}
const checkout='/api/billing/subscriptions/checkout';
const quote=async f=>(await (await f.call()).json()).plans[0].quote;
test('checkout is sandbox-only and not enabled by a key alone',()=>{
  const f=fixture();
  assert.equal(subscriptionConfig({...f.env,AGENTSAM_SUBSCRIPTION_CHECKOUT_MODE:'live',STRIPE_SECRET_KEY:['sk','live','fixture'].join('_')}),null);
  assert.equal(subscriptionConfig({...f.env,STRIPE_SECRET_KEY:['sk','live','fixture'].join('_')}),null);
  assert.equal(subscriptionConfig({...f.env,AGENTSAM_SUBSCRIPTION_CATALOG:'[]'}),null);
  assert.ok(subscriptionConfig(f.env));
});
test('verified monthly offer and introduction, then Stripe checkout using server ownership',async()=>{
  const f=fixture();
  const catalog=await (await f.call()).json();
  assert.equal(catalog.plans[0].amount_cents,2900);
  assert.deepEqual(catalog.plans[0].intro,{amount_cents:100,months:3});
  assert.equal(catalog.plans[0].trial_days,3);
  assert.equal((await f.call(checkout,{plan:'basic',quote:catalog.plans[0].quote,account:'acc_b',price:'price_bad'})).status,200);
  const session=f.requests.find(x=>x.path==='/v1/checkout/sessions');
  assert.equal(session.body.get('customer'),'cus_acc_a');assert.equal(session.body.get('line_items[0][price]'),'price_Basic');
  assert.equal(session.body.get('subscription_data[trial_period_days]'),'3');
  assert.equal(session.body.get('discounts[0][coupon]'),'intro_basic');
  assert.ok(!session.body.has('payment_method_types[0]'));
  assert.equal(await merchantCustomer(f.stripe,f.env,'acc_a'), 'cus_acc_a');
  assert.equal(await merchantCustomer(f.stripe,f.env,'acc_b'), null);
});
test('simultaneous requests and browser retries collapse into one provider checkout',async()=>{
  const f=fixture();const q=await quote(f);
  const results=await Promise.all([f.call(checkout,{plan:'basic',quote:q}),f.call(checkout,{plan:'basic',quote:q})]);
  assert.deepEqual(results.map(r=>r.status),[200,200]);
  assert.equal(f.creations.size,1);
  assert.equal((await f.call(checkout,{plan:'basic',quote:q})).status,200);
  assert.equal(f.creations.size,1);
  const grow=(await (await f.call()).json()).plans[1];
  assert.equal((await f.call(checkout,{plan:'grow',quote:grow.quote})).status,409);
});
test('uncertain provider create reuses durable idempotency key',async()=>{
  const f=fixture();const q=await quote(f);f.lose();
  await assert.rejects(f.call(checkout,{plan:'basic',quote:q}));
  assert.equal((await f.call(checkout,{plan:'basic',quote:q})).status,200);
  assert.equal(f.creations.size,1);
});
test('stale quote, duplicate customer, and existing subscriptions fail closed',async()=>{
  const f=fixture();const q=await quote(f);f.setAmount(3000);
  assert.equal((await f.call(checkout,{plan:'basic',quote:q})).status,409);
  assert.equal(f.creations.size,0);
  f.setHistory([{id:'sub_1',status:'past_due'}]);
  assert.equal((await f.call(checkout,{plan:'basic',quote:q})).status,409);
  const c=await (await f.call()).json();assert.equal(c.checkout_enabled,false);assert.equal(c.manage_existing,true);
  const other=fixture();other.customers.set('cus_first',{id:'cus_first',metadata:{agentsam_account_id:'acc_a'}});
  other.customers.set('cus_second',{id:'cus_second',metadata:{agentsam_account_id:'acc_a'}});
  await assert.rejects(other.call(),/ambiguous/);
});
test('expired checkout resumes and returning subscribers receive no first-time incentive',async()=>{
  const f=fixture();const q=await quote(f);
  await f.call(checkout,{plan:'basic',quote:q});
  [...f.sessions.values()][0].status='expired';
  assert.equal((await f.call(checkout,{plan:'basic',quote:q})).status,200);
  assert.equal(f.creations.size,2);
  f.setHistory([{id:'sub_old',status:'canceled'}]);
  const c=await (await f.call()).json();
  assert.equal(c.plans[0].intro,null);assert.equal(c.plans[0].trial_days,0);
});

test('signed subscription and invoice lifecycle reads current Stripe state instead of trusting old events',async()=>{
  const f=fixture();await f.call(checkout,{plan:'basic',quote:await quote(f)});
  f.setHistory([{id:'sub_1',status:'incomplete'}]);
  assert.equal((await f.deliver('customer.subscription.created',{id:'sub_1',status:'active'})).status,200);
  assert.equal(f.projection().entitlement_state,'payment_required');
  f.setHistory([{id:'sub_1',status:'active'}]);f.setInvoice('open');
  await f.deliver('invoice.paid',{id:'in_one',parent:{type:'subscription_details',subscription_details:{subscription:'sub_1'}}});
  assert.equal(f.projection().entitlement_state,'payment_required');
  f.setInvoice('paid');
  await f.deliver('invoice.paid',{id:'in_one',parent:{type:'subscription_details',subscription_details:{subscription:'sub_1'}}});
  assert.equal(f.projection().entitlement_state,'paid');
  f.setHistory([{id:'sub_1',status:'past_due'}]);f.setInvoice('open');
  await f.deliver('invoice.payment_failed',{id:'in_one',parent:{type:'subscription_details',subscription_details:{subscription:'sub_1'}}});
  assert.equal(f.projection().entitlement_state,'payment_required');
  f.setHistory([{id:'sub_1',status:'canceled'}]);
  await f.deliver('customer.subscription.deleted',{id:'sub_1'});
  assert.equal(f.projection().entitlement_state,'inactive');
});
test('risk events resolve invoice payment associations and a later invoice cannot clear a risk hold',async()=>{
  const f=fixture();await f.call(checkout,{plan:'basic',quote:await quote(f)});
  f.setHistory([{id:'sub_1',status:'active'}]);
  await f.deliver('customer.subscription.created',{id:'sub_1'});
  assert.equal(f.projection().entitlement_state,'paid');
  f.setRiskInvoice(false);
  await f.deliver('charge.refunded',{id:'ch_topup',payment_intent:'pi_topup',amount:100,amount_refunded:100});
  assert.equal(f.projection().risk_hold,0);
  f.setRiskInvoice(true);
  const risk=await f.deliver('radar.early_fraud_warning.created',{id:'issfr_1',payment_intent:'pi_sub'});
  assert.equal(risk.status,200);
  assert.equal(f.projection().entitlement_state,'risk_review');
  await f.deliver('customer.subscription.updated',{id:'sub_1'});
  assert.equal(f.projection().entitlement_state,'risk_review');
});
test('connected-account and live-mode notices cannot change sandbox entitlements',async()=>{
  const f=fixture();await f.call(checkout,{plan:'basic',quote:await quote(f)});
  f.setHistory([{id:'sub_1',status:'trialing'}]);
  await f.deliver('customer.subscription.created',{id:'sub_1'},{account:'acct_Other'});
  await f.deliver('customer.subscription.created',{id:'sub_1'},{livemode:true});
  assert.equal(f.projection().entitlement_state,null);
  await f.deliver('customer.subscription.created',{id:'sub_1'});
  assert.equal(f.projection().entitlement_state,'trial');
});

test('subscription checkout and signed reconciliation keep working after a Vault-backed platform webhook cutover',async()=>{
  const f=fixture();
  const {mintVaultMasterKeyV1}=await import('@inneranimalmedia/agentsam-vault');
  const {storeAccountProviderSecret}=await import('./provider-credential-runtime.js');
  delete f.env.STRIPE_WEBHOOK_SECRET;
  assert.equal((await f.route()).status,503);
  f.env.VAULT_MASTER_KEY=mintVaultMasterKeyV1();
  const signing=['whsec','FixtureSubscriptionSigning12345'].join('_');
  const stored=await storeAccountProviderSecret(f.env,'acc_a',{provider:'stripe',secretName:'managed signing fixture',value:signing,kind:'app_secret',purpose:'platform_billing_webhook'});
  f.sqlite.prepare(`INSERT INTO agentsam_webhooks(id,account_id,provider,provider_webhook_id,provider_resource_id,endpoint_url,events_json,secret_ref,status,direction,metadata_json)
    VALUES ('awh_platform_stripe_billing','acc_a','stripe','we_fixture','acct_Merchant',?, ?, ?, 'active','inbound',?)`).run(url+'/api/webhooks/stripe',JSON.stringify(payments.STRIPE_WEBHOOK_EVENTS),stored.credentialId,JSON.stringify({managed_by:'stripe-platform-billing',livemode:false,completed_at:1}));
  delete f.env.STRIPE_WEBHOOK_SECRET;
  assert.equal((await f.route()).status,200);
  const catalog=await (await f.route()).json();
  assert.equal((await f.route(checkout,{plan:'basic',quote:catalog.plans[0].quote})).status,200);
  f.setHistory([{id:'sub_1',status:'active'}]);
  assert.equal((await f.deliver('customer.subscription.created',{id:'sub_1'},{},signing)).status,200);
  assert.equal(f.projection().entitlement_state,'paid');
  f.sqlite.exec("UPDATE agentsam_webhooks SET provider_resource_id='acct_Other' WHERE id='awh_platform_stripe_billing'");
  assert.equal((await f.route()).status,503);
});
