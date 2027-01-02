import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHmac } from 'node:crypto';
import { mintVaultMasterKeyV1 } from '@inneranimalmedia/agentsam-vault';
import { storeAccountProviderSecret, resolveAccountProviderCredential } from './provider-credential-runtime.js';
import * as payments from '../../../../packages/agentsam-payments/dist/index.js';
import { handleStripeBillingOperations, billingWebhookCandidates } from './stripe-billing-operations.js';

const origin='https://studio.example.com';
const api=origin+'/api/operations/webhooks/stripe-billing';
const webhook=origin+'/api/webhooks/stripe';
const oldSecret=['whsec','fixtureOldSigningSecret12345'].join('_');
const newSecret=['whsec','fixtureNewSigningSecret12345'].join('_');
const events=[...payments.STRIPE_WEBHOOK_EVENTS];

function fixture() {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    INSERT INTO accounts VALUES ('acc_platform'),('acc_other');
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,is_superadmin INTEGER,status TEXT);
    INSERT INTO auth_users VALUES ('super',1,'active'),('ordinary',0,'active');
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);
    INSERT INTO account_memberships VALUES ('acc_platform','super','owner','active'),('acc_platform','ordinary','owner','active'),('acc_other','super','owner','active');
    CREATE TABLE user_secrets(id TEXT PRIMARY KEY,account_id TEXT,service_name TEXT,secret_name TEXT,kind TEXT,is_active INTEGER,expires_at INTEGER,updated_at INTEGER,
      secret_value_encrypted TEXT,secret_type TEXT,description TEXT,scopes_json TEXT,created_at INTEGER,metadata_json TEXT,last_used_at INTEGER,usage_count INTEGER,
      UNIQUE(account_id,secret_name,service_name));
    INSERT INTO user_secrets(id,account_id,service_name,secret_name,kind,is_active,updated_at) VALUES ('usec_management','acc_platform','stripe','Stripe restricted','provider_key',1,0);
  `);
  sqlite.exec(readFileSync(new URL('../migrations/1423_agentsam_webhooks_registry.sql',import.meta.url),'utf8'));
  sqlite.exec("ALTER TABLE agentsam_webhooks ADD COLUMN direction TEXT NOT NULL DEFAULT 'inbound'");
  sqlite.exec(readFileSync(new URL('../../../../packages/agentsam-payments/migrations/0001_payments.sql',import.meta.url),'utf8'));
  const db={prepare(sql) {
    const stmt=sqlite.prepare(sql);
    const bind=(...params)=>({first:async()=>stmt.get(...params)??null,all:async()=>({results:stmt.all(...params)}),run:async()=>({meta:{changes:Number(stmt.run(...params).changes)}})});
    return {bind,...bind()};
  }};
  const env={DB:db,STRIPE_SECRET_KEY:['sk', 'live', 'fixture'].join('_'),STRIPE_WEBHOOK_SECRET:oldSecret};
  const old={id:'we_old',url:webhook,livemode:true,status:'enabled',enabled_events:[...payments.STRIPE_CREDIT_WEBHOOK_EVENTS]};
  let pending, creates=0, disables=0, failStore=false, failDisable=false, createKey;
  const secrets=new Map([['usec_management',['rk', 'live', 'fixture'].join('_')]]);
  const stripe={accounts:{retrieve:async()=>({id:'acct_fixture'})},webhookEndpoints:{
    async retrieve(id){return id===old.id?{...old}:id===pending?.id?{...pending}:null},
    async create(params,options){
      creates++;
      assert.deepEqual(params.enabled_events,events); assert.equal(params.connect,false);
      if(createKey) assert.equal(options.idempotencyKey,createKey); createKey=options.idempotencyKey;
      pending={id:'we_new',url:params.url,livemode:true,status:'enabled',enabled_events:events,secret:newSecret};
      return {...pending};
    },
    async update(id,params){assert.equal(id,old.id); assert.equal(params.disabled,true); disables++; if(failDisable)throw new Error('fixture outage'); old.status='disabled';return {...old};},
  }};
  const deps={stepUp:async()=>null,createStripe:key=>{assert.ok([['rk', 'live', 'fixture'].join('_'),['sk', 'live', 'fixture'].join('_')].includes(key));return stripe},
    resolveSecret:async(_env,account,query)=>{
      assert.equal(account,'acc_platform');
      const value=secrets.get(query.credentialId);
      return value?{value}:null;
    },
    storeSecret:async(_env,account,input)=>{
      assert.equal(account,'acc_platform');assert.equal(input.value,newSecret);assert.equal(input.purpose,'platform_billing_webhook');
      if(failStore)throw new Error('fixture outage');
      secrets.set('usec_new',input.value);
      sqlite.exec("INSERT OR IGNORE INTO user_secrets(id,account_id,service_name,secret_name,kind,is_active,updated_at) VALUES ('usec_new','acc_platform','stripe','managed','credential_bundle',1,0)");
      return {credentialId:'usec_new'};
    }};
  const operate=(action,body={},account='acc_platform',actor='super',requestOrigin=origin)=>handleStripeBillingOperations(
    new Request(api+(action?'/'+action:''),action?{method:'POST',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(body)}:{}),
    env,account,actor,events,deps);
  const start=()=>operate('rotate',{endpointId:'we_old',credentialId:'usec_management'});
  const finalize=()=>operate('finalize',{confirm:true,pendingEndpointId:'we_new'});
  const deliver=async(secret, overrides={})=>{
    const data={id:'evt_fixture',type:'checkout.session.completed',livemode:true,data:{object:{id:'cs_fixture',payment_intent:'pi_fixture',payment_status:'paid',currency:'usd',amount_subtotal:800,metadata:{agentsam_account_id:'acc_platform',agentsam_credit_cents:'800'}}},...overrides};
    const raw=JSON.stringify(data),t=Math.floor(Date.now()/1000);
    const signed=new Request(webhook,{method:'POST',body:raw,headers:{'stripe-signature':`t=${t},v1=${createHmac('sha256',secret).update(t+'.'+raw).digest('hex')}`}});
    return payments.handleStripeWebhook(signed,{db,candidates:await billingWebhookCandidates(env,deps.resolveSecret)});
  };
  return {env,sqlite,old,operate,start,finalize,deliver,deps,secrets,counts:()=>({creates,disables}),failStore:value=>failStore=value,failDisable:value=>failDisable=value};
}
test('only a platform superadmin within the owning account may manage the singleton',async()=>{
  const f=fixture();
  assert.equal((await f.operate('rotate',{endpointId:'we_old',credentialId:'usec_management'},'acc_platform','ordinary')).status,403);
  assert.equal((await f.operate('rotate',{},'acc_platform','super','https://evil.example')).status,403);
  assert.equal((await f.start()).status,200);
  assert.equal((await f.operate('',{},'acc_other')).status,403);
  assert.equal((await f.operate('rotate',{},'acc_other')).status,403);
  assert.deepEqual(f.counts(),{creates:1,disables:0});
});
test('replacement is redacted, proof is delivery-bound, duplicate purchase is applied once, then old signature is retired',async()=>{
  const f=fixture();
  const start=await f.start();
  const state=await start.json();assert.equal(state.phase,'awaiting_delivery');
  assert.ok(!JSON.stringify(state).includes(newSecret));
  assert.equal((await f.finalize()).status,409);
  assert.equal((await f.deliver(oldSecret)).status,200);
  assert.equal((await f.finalize()).status,409);
  assert.equal((await f.deliver(newSecret,{id:'evt_test',livemode:false})).status,400);
  assert.equal((await f.deliver(newSecret,{id:'evt_connect',account:'acct_connected'})).status,200);
  assert.equal((await f.finalize()).status,409);
  assert.equal((await f.deliver(newSecret)).status,200);
  assert.equal(await payments.createCreditLedger(f.env.DB).balance('acc_platform'),800);
  assert.equal((await (await f.operate('')).json()).phase,'verified');
  assert.equal((await f.finalize()).status,200);
  assert.equal(f.old.status,'disabled');
  assert.equal((await f.deliver(oldSecret)).status,400);
  assert.equal((await f.deliver(newSecret)).status,200);
  assert.equal(await payments.createCreditLedger(f.env.DB).balance('acc_platform'),800);
  assert.equal((await (await f.operate('')).json()).vaultBacked,true);
});
test('ambiguous Vault write resumes with same provider idempotency key; disable failures preserve overlap',async()=>{
  const f=fixture();
  f.failStore(true);
  assert.equal((await f.start()).status,502);
  assert.equal(f.old.status,'enabled');
  assert.equal((await f.deliver(oldSecret)).status,200);
  assert.equal((await (await f.operate('')).json()).phase,'creating');
  f.failStore(false);
  assert.equal((await f.start()).status,200);
  assert.equal((await f.deliver(newSecret)).status,200);
  f.failDisable(true);
  assert.equal((await f.finalize()).status,502);
  assert.equal(f.old.status,'enabled');
  assert.equal((await f.deliver(oldSecret)).status,200);
  assert.equal((await f.deliver(newSecret)).status,200);
  f.failDisable(false);
  assert.equal((await f.finalize()).status,200);
  assert.equal(f.old.status,'disabled');
});
test('rotation and finalization use the existing account step-up gate',async()=>{
  const f=fixture();
  f.deps.stepUp=async(_request,_env,account,action)=>{assert.equal(account,'acc_platform');assert.match(action,/^stripe-billing:rotate:we_old:usec_management$/);return {status:409,body:{error:'passkey_required',action}}};
  const result=await f.start();assert.equal(result.status,409);assert.equal((await result.json()).error,'passkey_required');assert.equal(f.counts().creates,0);
});

test('the management key cannot point to a different Stripe account than billing',async()=>{
  const f=fixture();
  const original=f.deps.createStripe;
  f.deps.createStripe=key=>{
    const stripe=original(key);
    return key===['sk', 'live', 'fixture'].join('_')?{...stripe,accounts:{retrieve:async()=>({id:'acct_other'})}}:stripe;
  };
  assert.equal((await f.start()).status,502);
  assert.equal(f.counts().creates,0);
  assert.equal(f.old.status,'enabled');
  assert.equal((await (await f.operate('')).json()).phase,'unmanaged');
});
test('a missing managed credential cannot resurrect the original environment secret',async()=>{
  const f=fixture();
  assert.equal((await f.start()).status,200);
  assert.equal((await f.deliver(newSecret)).status,200);
  assert.equal((await f.finalize()).status,200);
  f.secrets.delete('usec_new');
  assert.equal((await f.deliver(oldSecret)).status,503);
  f.sqlite.exec("UPDATE agentsam_webhooks SET secret_ref=NULL");
  assert.equal((await f.deliver(oldSecret)).status,503);
});

test('real Vault encryption and account-scoped resolution work through managed rotation', async()=>{
  const f=fixture();
  f.env.VAULT_MASTER_KEY=mintVaultMasterKeyV1();
  const key=await storeAccountProviderSecret(f.env,'acc_platform',{provider:'stripe',secretName:'real fixture restricted',value:['rk', 'live', 'fixture'].join('_'),kind:'provider_api_key'});
  delete f.deps.storeSecret;
  delete f.deps.resolveSecret;
  const response=await f.operate('rotate',{endpointId:'we_old',credentialId:key.credentialId});
  assert.equal(response.status,200);
  const {pending_ref}=JSON.parse(f.sqlite.prepare("SELECT metadata_json FROM agentsam_webhooks").get().metadata_json);
  const stored=f.sqlite.prepare("SELECT secret_value_encrypted,account_id FROM user_secrets WHERE id=?").get(pending_ref);
  assert.equal(stored.account_id,'acc_platform');
  assert.ok(stored.secret_value_encrypted && !stored.secret_value_encrypted.includes(newSecret));
  assert.equal(await resolveAccountProviderCredential(f.env,'acc_other',{provider:'stripe',kind:'app_secret',purpose:'platform_billing_webhook',credentialId:pending_ref}),null);
  assert.equal((await f.deliver(newSecret)).status,200);
  assert.equal((await f.finalize()).status,200);
  assert.equal((await f.deliver(oldSecret)).status,400);
});
