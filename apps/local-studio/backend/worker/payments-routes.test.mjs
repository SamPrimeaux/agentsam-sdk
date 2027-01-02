import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as payments from '../../../../packages/agentsam-payments/dist/index.js';
import { handlePaymentsRoutes } from './payments-routes.js';
import { handleStripeAppRoutes } from './stripe-app-routes.js';
import { createLinkCode, readLinkCode } from './stripe-app-link.js';
import { encodeForm } from './stripe-rest.js';

const ORIGIN = 'https://studio.example.com';
const APP_SECRET = 'absec_fixture_only';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT);
    INSERT INTO accounts VALUES ('acc_owner','owner@example.com','Sample Owner');
    CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT UNIQUE);
    INSERT INTO agentsam_plugins VALUES ('plg_stripe','stripe');
    CREATE TABLE agentsam_plugin_installations (id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))), account_id TEXT, plugin_id TEXT,
      instance_key TEXT, installation_kind TEXT, enabled INTEGER DEFAULT 1, setup_status TEXT, resource_scope_json TEXT, config_json TEXT,
      composer_visible INTEGER, settings_visible INTEGER, UNIQUE(account_id,plugin_id,instance_key));
    CREATE TABLE agentsam_model_catalog (model_key TEXT, provider TEXT, is_active INTEGER, show_in_picker INTEGER, tier TEXT);
    INSERT INTO agentsam_model_catalog VALUES ('sample-lite','openai',1,1,'lite'),('sample-heavy','openai',1,1,'heavy');
    CREATE TABLE agentsam_model_pricing (model_key TEXT, provider TEXT, pricing_kind TEXT, input_rate_per_mtok REAL, output_rate_per_mtok REAL,
      cache_read_rate_per_mtok REAL, effective_from INTEGER, is_active INTEGER);
    INSERT INTO agentsam_model_pricing VALUES ('sample-lite','openai','standard',1,5,0.1,1,1),('sample-heavy','openai','standard',5,30,1,1,1);
    CREATE TABLE agentsam_usage_events (account_id TEXT, source_client TEXT, usage_kind TEXT, provider TEXT, model_key TEXT, provider_request_id TEXT,
      event_type TEXT, input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, cost_usd REAL,
      cost_basis TEXT, status TEXT, ref_table TEXT, ref_id TEXT);
  `);
  sqlite.exec(readFileSync(new URL('../../../../packages/agentsam-payments/test/fixtures/legacy-host.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1511_financial_kernel.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1512_payment_reconciliation.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../migrations/1513_billing_kernel.sql', import.meta.url), 'utf8'));
  const prepare = sql => {
    const statement = sqlite.prepare(sql);
    const bound = (...v) => ({
      run: async () => ({ meta: { changes: Number(statement.run(...v).changes) } }),
      first: async () => statement.get(...v) ?? null,
    });
    return { bind: bound, ...bound() };
  };
  return { prepare, sqlite, async batch(statements){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e}} };
}

/** Records every outbound call; answers like Stripe or OpenAI. */
function network(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname, search: u.searchParams, body: init.body, headers: init.headers });
    if (u.hostname === 'api.openai.com') {
      return overrides.openai?.() ?? Response.json({ id: 'resp_1', usage: { input_tokens: 1000, output_tokens: 1000 },
        output: [{ content: [{ type: 'output_text', text: 'Two disputes need a reply.' }] }] });
    }
    if (u.pathname === '/v1/account') return Response.json({id:'acct_platform'});
    if (u.pathname === '/v1/customers/search') return Response.json({ data: overrides.customer ? [{ id: overrides.customer,livemode:true,metadata:{agentsam_account_id:'acc_owner'} }] : [] });
    if (u.pathname === '/v1/customers') return Response.json({ id: 'cus_new',livemode:true,metadata:{agentsam_account_id:'acc_owner'} });
    if (u.pathname === '/v1/prices') return Response.json({ data: [overrides.price ?? { id: 'price_1', type: 'one_time', currency: 'usd', unit_amount: 2000 }] });
    if (u.pathname === '/v1/checkout/sessions') return Response.json({ id:'cs_1', url: 'https://checkout.stripe.com/c/pay/sample' });
    if (u.pathname.startsWith('/v1/customers/')) return Response.json({id:u.pathname.split('/').at(-1),livemode:true});
    if (u.pathname === '/v1/invoices') return Response.json({ data: [] });
    if (u.pathname === '/v1/subscriptions') return Response.json({ data: [{ id:'sub_1',customer:overrides.customer||'cus_new',livemode:true,status: 'active', created: 5, items: { data: [{ id:'si_1',current_period_start:1,current_period_end: 9,
      price: { id:'price_sub',livemode:true,lookup_key: 'agentsam_grow_monthly', unit_amount: 5000, currency: 'usd', recurring: { interval: 'month' } } }] } }] });
    return Response.json({ error: { code: 'resource_missing' } }, { status: 404 });
  };
  return { calls, fetchImpl };
}

const env = db => ({ DB: db, STRIPE_SECRET_KEY: 'sk_live_fixture', STRIPE_PLATFORM_ACCOUNT_ID:'acct_platform', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_APP_SIGNING_SECRET: APP_SECRET, OPENAI_API_KEY: 'fixture' });

const billing = (path, { db = database(), method = 'GET', body, origin = ORIGIN, account = 'acc_owner', net = network(), environment } = {}) =>
  handlePaymentsRoutes(new Request(ORIGIN + path, { method, body: body && JSON.stringify(body), headers: method === 'POST' && origin ? { origin } : {} }),
    environment ?? env(db), { payments, resolveAccountId: async () => account, fetchImpl: net.fetchImpl });

const signed = (action, body, { secret = APP_SECRET, account = 'acct_123' } = {}) => {
  const raw = JSON.stringify({ action, ...body, user_id: 'usr_1', account_id: account });
  const t = Math.floor(Date.now() / 1000);
  return new Request(`${ORIGIN}/api/stripe-app/${action}`, { method: 'POST', body: raw,
    headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` } });
};
const app = (db, action, body, options = {}) =>
  handleStripeAppRoutes(signed(action, body, options), env(db), { payments, fetchImpl: (options.net ?? network()).fetchImpl });

test('form encoding matches what Stripe expects', () => {
  assert.equal(decodeURIComponent(encodeForm({ line_items: [{ price: 'p', quantity: 1 }], metadata: { a: 'b' }, skip: undefined }).toString()),
    'line_items[0][price]=p&line_items[0][quantity]=1&metadata[a]=b');
});

test('unrelated paths fall through', async () => {
  assert.equal(await billing('/api/billing-other'), null);
  assert.equal(await handleStripeAppRoutes(new Request(`${ORIGIN}/api/other`), {}, { payments }), null);
});

test('signed-out and cross-site requests never reach Stripe', async () => {
  const net = network();
  assert.equal((await billing('/api/billing', { account: null, net })).status, 401);
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', origin: 'https://evil.example.net', body: { pack: 'topup-20', request_id:'request-0001' }, net })).status, 403);
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', origin: null, body: { pack: 'topup-20', request_id:'request-0001' }, net })).status, 403);
  assert.equal((await billing('/api/billing/credits/checkout', { net })).status, 405);
  assert.equal(net.calls.length, 0);
});

test('without a key billing reads as not configured, and checkout needs the webhook secret', async () => {
  const db = database();
  assert.equal((await billing('/api/billing', { environment: { DB: db } })).status, 404);
  const net = network();
  const res = await billing('/api/billing/credits/checkout', { method: 'POST', body: { pack: 'topup-20', request_id:'request-0001' }, net, environment: { DB: db, STRIPE_SECRET_KEY: 'sk' } });
  assert.equal(res.status, 503);
  assert.equal(net.calls.length, 0);
});

test('checkout takes its price and account from the server', async () => {
  const net = network();
  const res = await billing('/api/billing/credits/checkout', { method: 'POST', net, body: { pack: 'topup-20', request_id:'request-0001', amount: 1, account: 'someone' } });
  assert.deepEqual(await res.json(), { checkout_url: 'https://checkout.stripe.com/c/pay/sample' });
  const session = new URLSearchParams(net.calls.find(c => c.path === '/v1/checkout/sessions').body);
  assert.equal(session.get('metadata[agentsam_account_id]'), 'acc_owner');
  assert.match(session.get('metadata[agentsam_credit_intent_id]'), /^cpi_/);
  assert.equal(session.get('payment_intent_data[metadata][agentsam_account_id]'), 'acc_owner');
  assert.equal(session.get('line_items[0][price]'), 'price_1');
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', body: { pack: 'free' } })).status, 400);
});

test('a price that differs from the advertised pack is never charged', async () => {
  const net = network({ price: { id: 'price_x', type: 'one_time', currency: 'usd', unit_amount: 9999 } });
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', net, body: { pack: 'topup-20', request_id:'request-0001' } })).status, 503);
  assert.ok(!net.calls.some(c => c.path === '/v1/checkout/sessions'));
});

test('subscriptions are listed only for the account customer', async () => {
  const none = await (await billing('/api/billing')).json();
  assert.deepEqual(none.subscriptions, []);
  const net = network({ customer: 'cus_1' });
  const some = await (await billing('/api/billing', { net })).json();
  assert.equal(some.subscriptions[0].plan_display_name, 'AgentSam Grow');
  assert.match(net.calls.find(c=>c.path==='/v1/customers/search').search.get('query'), /'acc_owner'/);
});

test('link codes expire and cannot be edited', async () => {
  const { code } = await createLinkCode(APP_SECRET, 'acc_owner', 1000);
  assert.equal((await readLinkCode(APP_SECRET, code, 1001)).accountId, 'acc_owner');
  assert.equal(await readLinkCode(APP_SECRET, code, 2000), null);
  assert.equal(await readLinkCode(APP_SECRET, code.replace('acc_owner', 'acc_other'), 1001), null);
  assert.equal(await readLinkCode('another', code, 1001), null);
});

test('app requests need a Stripe signature and answer preflight', async () => {
  const db = database();
  assert.equal((await app(db, 'status', {}, { secret: 'wrong' })).status, 401);
  const preflight = await handleStripeAppRoutes(new Request(`${ORIGIN}/api/stripe-app/ask`, { method: 'OPTIONS' }), env(db), { payments });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await (await app(db, 'status', {})).json(), { linked: false });
  assert.equal((await app(db, 'ask', { question: 'Hi', request_id: 'req-00000001' })).status, 403);
});

test('a signed request cannot be replayed against another action', async () => {
  const replay = new Request(`${ORIGIN}/api/stripe-app/unlink`, signed('status', {}));
  assert.equal((await handleStripeAppRoutes(replay, env(database()), { payments })).status, 400);
});

test('a code links one Stripe account once', async () => {
  const db = database();
  const { code } = await createLinkCode(APP_SECRET, 'acc_owner');
  assert.deepEqual(await (await app(db, 'link', { code })).json(), { linked: true, balance_cents: 0 });
  assert.equal((await app(db, 'link', { code }, { account: 'acct_attacker' })).status, 400);
  assert.deepEqual(await (await app(db, 'status', {}, { account: 'acct_attacker' })).json(), { linked: false });
  await app(db, 'unlink', {});
  assert.deepEqual(await (await app(db, 'status', {})).json(), { linked: false });
});

test('a question charges cost plus ten percent once, and retains unknown consumption for review', async () => {
  const db = database();
  const ledger = payments.createCreditLedger(db);
  const { code } = await createLinkCode(APP_SECRET, 'acc_owner');
  await app(db, 'link', { code });
  const question = { question: 'What needs attention?', context: { disputes: 2 }, request_id: 'req-00000001' };

  const empty = network();
  assert.equal((await app(db, 'ask', question, { net: empty })).status, 402);
  assert.equal(empty.calls.length, 0, 'no model call without credits');

  const scope={provider:'stripe',providerAccountRef:'acct_platform',environment:'live'};
  const intent=await ledger.createPurchaseIntent({...scope,accountId:'acc_owner',requestKey:'seed',packRef:'pack',price:{amount:800,currency:'USD'},creditUnits:800});
  await ledger.bindCheckout('acc_owner',intent.id,'cs_seed');
  await ledger.grantPurchase({...scope,accountId:'acc_owner',intentId:intent.id,checkoutRef:'cs_seed',paymentRef:'pi_1',paid:{amount:800,currency:'USD'}});
  const down = network({ openai: () => new Response('no', { status: 500 }) });
  assert.equal((await app(db, 'ask', question, { net: down })).status, 502);
  const held=(await ledger.position('acc_owner')).reserved_units;
  assert.ok(held>0);
  assert.equal(await ledger.balance('acc_owner'),800-held);

  const net = network();
  const answer = await (await app(db, 'ask', { ...question, request_id: 'req-00000002' }, { net })).json();
  assert.equal(answer.answer, 'Two disputes need a reply.');
  // 1000 in at $1 and 1000 out at $5 per million is $0.006; plus 10% rounds up to 1 cent.
  assert.equal(answer.charged_cents, 1);
  assert.equal(await ledger.balance('acc_owner'), 799-held);
  assert.equal(JSON.parse(net.calls[0].body).model, 'sample-lite');
  assert.equal((await app(db, 'ask', { ...question, request_id: 'req-00000002' })).status, 409);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM agentsam_usage_events').get().n, 1);
});

test('the webhook route grants credits through the shared log', async () => {
  const db = database();
  const ledger=payments.createCreditLedger(db);
  const intent=await ledger.createPurchaseIntent({provider:'stripe',providerAccountRef:'acct_platform',environment:'live',accountId:'acc_owner',requestKey:'test',packRef:'pack',price:{amount:2000,currency:'USD'},creditUnits:2000});
  await ledger.bindCheckout('acc_owner',intent.id,'cs_1');
  const raw = JSON.stringify({ livemode:true,id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_intent: 'pi_9',
    payment_status: 'paid', mode:'payment', currency:'usd',amount_total:2000,client_reference_id:'acc_owner',metadata: { agentsam_account_id: 'acc_owner', agentsam_credit_intent_id:intent.id } } } });
  const t = Math.floor(Date.now() / 1000);
  const request = new Request(`${ORIGIN}/api/webhooks/stripe`, { method: 'POST', body: raw,
    headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', 'whsec_fixture').update(`${t}.${raw}`).digest('hex')}` } });
  assert.equal((await handlePaymentsRoutes(request, env(db), { payments })).status, 200);
  assert.equal((await (await billing('/api/billing/credits', { db })).json()).credits, 500);
});

test('scheduled payment reconciliation reads processor evidence, posts once and backs off',async()=>{
 const {drainPaymentReconciliation}=await import('./payment-reconciliation.js');
 const db=database(),ledger=payments.createCreditLedger(db);
 const ns={provider:'stripe',providerAccountRef:'acct_platform',environment:'live'},paymentRef='pi_queue';
 const intent=await ledger.createPurchaseIntent({...ns,accountId:'acc_owner',requestKey:'queue',packRef:'pack',price:{amount:2000,currency:'USD'},creditUnits:2000});
 await ledger.bindCheckout('acc_owner',intent.id,'cs_queue');
 await ledger.grantPurchase({...ns,paymentRef,accountId:'acc_owner',intentId:intent.id,checkoutRef:'cs_queue',paid:{amount:2000,currency:'USD'}});
 let calls=0;
 const fetchImpl=async url=>{
  calls++;const path=new URL(url).pathname;
  if(path==='/v1/account')return Response.json({id:'acct_platform'});
  if(path==='/v1/payment_intents/pi_queue')return Response.json({id:paymentRef,livemode:true,status:'succeeded',latest_charge:{id:'ch_1',payment_intent:paymentRef,livemode:true,captured:true,balance_transaction:{id:'txn_1',amount:2000,fee:88,net:1912,currency:'usd',created:1000}}});
  if(path==='/v1/refunds'||path==='/v1/disputes')return Response.json({data:[],has_more:false});
  throw Error(path);
 };
 assert.deepEqual(await drainPaymentReconciliation(env(db),payments,{fetchImpl}),{processed:1});
 const r=payments.createPaymentReconciliation(db);
 assert.equal((await r.position('acc_owner',{...ns,paymentRef})).status,'matched');
 const before=calls;assert.deepEqual(await drainPaymentReconciliation(env(db),payments,{fetchImpl}),{processed:0});assert.equal(calls,before);
 await ledger.recordPaymentFact({...ns,paymentRef,eventRef:'refund',kind:'refund_total',amount:{amount:500,currency:'USD'}});
 assert.deepEqual(await drainPaymentReconciliation(env(db),payments,{fetchImpl:async()=>new Response('{}',{status:503})}),{processed:0});
 const job=db.sqlite.prepare('SELECT * FROM financial_reconciliation_queue').get();
 assert.equal(job.last_error,'provider_reconciliation_failed');assert.equal(job.lease_token,null);
 assert.equal((await r.position('acc_owner',{...ns,paymentRef})).status,'pending');
});
test('signed payout notification stores merchant evidence without minting or bank confirmation',async()=>{
 const db=database(),raw=JSON.stringify({id:'evt_payout',type:'payout.paid',created:1000,livemode:true,data:{object:{id:'po_1',status:'paid',amount:2000,currency:'usd'}}});
 const t=Math.floor(Date.now()/1000),request=new Request(ORIGIN+'/api/webhooks/stripe',{method:'POST',body:raw,headers:{'stripe-signature':`t=${t},v1=${createHmac('sha256','whsec_fixture').update(`${t}.${raw}`).digest('hex')}`}});
 assert.equal((await handlePaymentsRoutes(request,env(db),{payments})).status,200);
 assert.equal(db.sqlite.prepare('SELECT processor_status FROM financial_provider_payout_positions').get().processor_status,'paid');
 assert.equal(db.sqlite.prepare('SELECT bank_status FROM financial_provider_payout_positions').get().bank_status,'unverified');
 assert.equal(await payments.createCreditLedger(db).balance('acc_owner'),0);
});
