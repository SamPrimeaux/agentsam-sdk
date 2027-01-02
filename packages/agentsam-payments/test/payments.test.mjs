import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import Stripe from 'stripe';
import {
  connectionHealth, createCreditLedger, createFinancialJournal, createFixtureProvider, createStripeProvider,
  formatMoney, handleStripeWebhook, parseAmount, verifyStripeEvent,
} from '../dist/index.js';

const SECRET = 'whsec_fixture_only';
const sign = (payload, timestamp) => Stripe.webhooks.generateTestHeaderString({ payload, secret: SECRET, ...(timestamp ? { timestamp } : {}) });

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('a'),('acct_a'),('acct_b');");
  sqlite.exec(readFileSync(new URL('./fixtures/legacy-host.sql', import.meta.url), 'utf8'));
  sqlite.exec(readFileSync(new URL('../../../apps/local-studio/backend/migrations/1511_financial_kernel.sql', import.meta.url), 'utf8'));
  return {
    sqlite,
    async batch(statements){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out}catch(e){sqlite.exec('ROLLBACK');throw e}},
    prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind: (...v) => ({
        run: async () => ({ meta: { changes: Number(statement.run(...v).changes) } }),
        first: async () => statement.get(...v) ?? null,
      }) };
    },
  };
}

const ns={provider:'stripe',providerAccountRef:'acct_platform',environment:'live'};
async function preparePurchase(db,accountId='acct_a',paymentRef='pi_1',amount=2000,namespace=ns,creditUnits=amount){
 const ledger=createCreditLedger(db,{environment:namespace.environment});
 const intent=await ledger.createPurchaseIntent({...namespace,accountId,requestKey:'req_'+paymentRef,packRef:'pack',price:{amount,currency:'USD'},creditUnits});
 const checkoutRef='cs_'+paymentRef;
 await ledger.bindCheckout(accountId,intent.id,checkoutRef);
 return {...namespace,accountId,intentId:intent.id,checkoutRef,paymentRef,paid:{amount,currency:'USD'}};
}
async function deliver(db,event) {
  event={livemode:true,...event};
  if(event.type.startsWith('checkout.session.') && !event.data.object.metadata?.agentsam_credit_intent_id){
    const purchase=await preparePurchase(db);
    event.data.object.metadata.agentsam_credit_intent_id=purchase.intentId;
  }
  const body=JSON.stringify(event);
  return handleStripeWebhook(new Request('https://example.com/w',{method:'POST',body,headers:{'stripe-signature':sign(body)}}),{secret:SECRET,db,namespace:ns});
}
const completed=(id,over={})=>({id,type:'checkout.session.completed',data:{object:{
 id:'cs_pi_1',mode:'payment',client_reference_id:'acct_a',currency:'usd',amount_total:2000,payment_intent:'pi_1',payment_status:'paid',metadata:{agentsam_account_id:'acct_a'},...over}}});
const refunded=(id,amount_refunded)=>({id,type:'charge.refunded',data:{object:{currency:'usd',payment_intent:'pi_1',amount:2000,amount_refunded}}});

test('money never uses floating point', () => {
  assert.equal(parseAmount('19.99', 'usd'), 1999);
  assert.equal(parseAmount('1,234.5', 'usd'), 123450);
  assert.equal(parseAmount('500', 'jpy'), 500);
  assert.equal(formatMoney(123450, 'usd'), '1,234.50 USD');
  for (const bad of ['0', '-1', '1.999', 'abc', '', '1e3']) assert.throws(() => parseAmount(bad, 'usd'), bad);
});

test('signatures match the official library and reject tampering and replays', async () => {
  const body = JSON.stringify(completed('evt_sig'));
  assert.equal((await verifyStripeEvent(body, sign(body), SECRET))?.id, 'evt_sig');
  assert.equal(await verifyStripeEvent(body + ' ', sign(body), SECRET), null);
  assert.equal(await verifyStripeEvent(body, sign(body), 'whsec_other'), null);
  assert.equal(await verifyStripeEvent(body, sign(body, Math.floor(Date.now() / 1000) - 3600), SECRET), null);
  assert.equal(await verifyStripeEvent(body, null, SECRET), null);
});

test('one payment grants once, even across different events', async () => {
  const db = database();
  await deliver(db, completed('evt_1'));
  assert.equal((await (await deliver(db, completed('evt_1'))).json()).duplicate, true);
  await deliver(db, { ...completed('evt_2'), type: 'checkout.session.async_payment_succeeded' });
  assert.equal(await createCreditLedger(db).balance('acct_a'), 2000);
});

test('unpaid sessions and connected accounts mint nothing', async () => {
  const db = database();
  await deliver(db, completed('evt_1', { payment_status: 'unpaid' }));
  await deliver(db, { ...completed('evt_2'), account: 'acct_connected' });
  assert.equal(await createCreditLedger(db).balance('acct_a'), 0);
});

test('refunds reverse proportionally and converge when out of order', async () => {
  const db = database();
  assert.equal((await deliver(db, refunded('evt_r0', 500))).status, 200, 'early facts durable');
  await deliver(db, completed('evt_1'));
  await deliver(db, refunded('evt_r2', 1000));
  await deliver(db, refunded('evt_r0', 500));
  assert.equal(await createCreditLedger(db).balance('acct_a'), 1000);
  await deliver(db, refunded('evt_r3', 2000));
  await deliver(db, { id: 'evt_d', type: 'charge.dispute.created', data: { object: { id: 'dp_1', currency:'usd', amount:2000, payment_intent: 'pi_1' } } });
  assert.equal(await createCreditLedger(db).balance('acct_a'), 0);
});

test('spending cannot go below zero or repeat', async () => {
  const db=database(),ledger=createCreditLedger(db);
  await ledger.grantPurchase(await preparePurchase(db,'a','pi_1',100));
  assert.equal(await ledger.spend('a', 'run_1', 60), 'spent');
  assert.equal(await ledger.spend('a', 'run_1', 60), 'duplicate');
  assert.equal(await ledger.spend('a', 'run_2', 60), 'insufficient');
  assert.equal(await ledger.balance('a'), 40);
});

test('a bad or missing signature writes nothing', async () => {
  const request = () => new Request('https://example.com/w', { method: 'POST', body: '{}' });
  assert.equal((await handleStripeWebhook(request(), { secret: SECRET, db: database(), namespace:ns })).status, 400);
  assert.equal((await handleStripeWebhook(request(), { secret: undefined, db: database() })).status, 503);
});

test('sample refunds are idempotent and bounded', async () => {
  const provider = createFixtureProvider(1_800_000_000);
  const [payment] = (await provider.listPayments()).items;
  const request = { paymentId: payment.id, amount: 100, idempotencyKey: 'k1' };
  assert.equal((await provider.refund(request)).id, (await provider.refund(request)).id);
  assert.equal((await provider.getPayment(payment.id)).amountRefunded, 100);
  await assert.rejects(provider.refund({ paymentId: payment.id, amount: payment.amount, idempotencyKey: 'k2' }));
  await assert.rejects(provider.refund({ paymentId: payment.id, idempotencyKey: ' ' }));
});

test('sample pages do not repeat or skip rows', async () => {
  const provider = createFixtureProvider();
  const ids = [];
  let cursor;
  do {
    const page = await provider.listPayments({ limit: 25, cursor });
    ids.push(...page.items.map((p) => p.id));
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  assert.equal(ids.length, 64);
  assert.equal(new Set(ids).size, 64);
});

test('stripe adapter sends the idempotency key and refuses over-refunds before calling', async () => {
  const calls = [];
  const charge = { id: 'ch_1', amount: 1000, amount_captured: 1000, amount_refunded: 0, currency: 'usd', status: 'succeeded', captured: true, created: 1 };
  const provider = createStripeProvider({
    charges: { retrieve: async () => charge, list: async () => ({ data: [charge], has_more: true }) },
    refunds: { create: async (params, options) => { calls.push([params, options]); return { id: 're_1', amount: params.amount, currency: 'usd', status: 'succeeded' }; } },
  });
  await assert.rejects(provider.refund({ paymentId: 'ch_1', amount: 1001, idempotencyKey: 'k' }));
  assert.equal(calls.length, 0);
  await provider.refund({ paymentId: 'ch_1', amount: 400, idempotencyKey: 'k' });
  assert.deepEqual(calls[0], [{ charge: 'ch_1', amount: 400 }, { idempotencyKey: 'k' }]);
  assert.equal((await provider.listPayments()).nextCursor, 'ch_1');
});

test('health never claims connected without required scopes', () => {
  assert.equal(connectionHealth({ grant: { scopes: [] }, probe: { ok: true, checkedAt: 'now' } }).status, 'unknown');
  assert.equal(connectionHealth({ grant: { scopes: ['a'] }, requiredScopes: ['a'], probe: { ok: true, checkedAt: 'now' } }).status, 'connected');
});

test('a dispute holds the unrefunded credits and a win gives back exactly that', async () => {
  const db = database();
  const ledger = createCreditLedger(db);
  const disputed = (id, type, status) => ({ id, type, data: { object: { id: 'dp_1', currency:'usd', amount:2000, payment_intent: 'pi_1', status } } });
  await deliver(db, completed('evt_1'));
  await deliver(db, refunded('evt_r', 500));
  await deliver(db, disputed('evt_d1', 'charge.dispute.created', 'needs_response'));
  assert.equal(await ledger.balance('acct_a'), 0);
  await deliver(db, disputed('evt_d2', 'charge.dispute.closed', 'won'));
  await deliver(db, disputed('evt_d3', 'charge.dispute.closed', 'won'));
  assert.equal(await ledger.balance('acct_a'), 1500);
});

test('the delivery log keeps identifiers only and retries failures', async()=>{
 const db=database();
 const invalid=completed('evt_early',{amount_total:1999});
 assert.equal((await deliver(db,invalid)).status,500);
 const log=()=>db.prepare('SELECT * FROM agentsam_webhook_events WHERE provider_event_id=?').bind('evt_early').first();
 assert.equal((await log()).status,'failed');
 assert.equal((await deliver(db,completed('evt_early'))).status,200);
 assert.equal((await log()).status,'processed');
 assert.equal((await log()).attempt_count,2);
 assert.ok(!JSON.stringify(await log()).includes('metadata'));
});

test('a reservation settles once and never gives back more than it took', async () => {
  const db=database(),ledger=createCreditLedger(db);
  await ledger.grantPurchase(await preparePurchase(db,'a','pi_1',100));
  await ledger.spend('a', 'ask_1', 10);
  await assert.rejects(ledger.settle('a','ask_1',50));
  assert.equal(await ledger.settle('a','ask_1',3), true);
  await assert.rejects(ledger.settle('a','ask_1',0));
  assert.equal(await ledger.balance('a'), 97);
});

test('evidence saves as a draft, submits once and then locks', async () => {
  const provider = createFixtureProvider();
  const [open] = (await provider.listDisputes()).items;
  await assert.rejects(provider.saveDisputeEvidence(open.id, {}, { submit: true }), /Add evidence/);
  const draft = await provider.saveDisputeEvidence(open.id, { uncategorized_text: '  Delivered.  ' }, { submit: false });
  assert.equal(draft.evidence.uncategorized_text, 'Delivered.');
  assert.equal(draft.canRespond, true);
  const sent = await provider.saveDisputeEvidence(open.id, { product_description: 'Hoodie' }, { submit: true });
  assert.equal(sent.submissionCount, 1);
  assert.equal(sent.canRespond, false);
  await assert.rejects(provider.saveDisputeEvidence(open.id, { uncategorized_text: 'again' }, { submit: true }), /no longer accepts/);
});

test('stripe adapter never submits evidence for a closed dispute', async () => {
  const updates = [];
  let status = 'under_review';
  const raw = () => ({ id: 'dp_1', charge: 'ch_1', amount: 100, currency: 'usd', reason: 'fraudulent', status, created: 1, evidence_details: {} });
  const provider = createStripeProvider({ disputes: { retrieve: async () => raw(), update: async (...a) => { updates.push(a); return raw(); } } });
  await assert.rejects(provider.saveDisputeEvidence('dp_1', { uncategorized_text: 'x' }, { submit: true }));
  assert.equal(updates.length, 0);
  status = 'needs_response';
  await provider.saveDisputeEvidence('dp_1', { uncategorized_text: 'x', access_activity_log: undefined, unknown: 'y' }, { submit: false });
  assert.deepEqual(updates[0], ['dp_1', { evidence: { uncategorized_text: 'x' }, submit: false }]);
});

test('dispute-before-purchase, win-before-open, refund-during-hold converge',async()=>{
 const db=database(),ledger=createCreditLedger(db);
 const dispute=(eventRef,kind)=>ledger.recordPaymentFact({...ns,paymentRef:'pi_1',eventRef,kind,disputeRef:'dp',amount:{amount:2000,currency:'USD'}});
 await dispute('open','dispute_open');
 await ledger.grantPurchase(await preparePurchase(db));
 assert.equal(await ledger.balance('acct_a'),0);
 await ledger.recordPaymentFact({...ns,paymentRef:'pi_1',eventRef:'refund',kind:'refund_total',amount:{amount:1000,currency:'USD'}});
 await dispute('won','dispute_won');
 assert.equal(await ledger.balance('acct_a'),1000);
 const second=database(),l2=createCreditLedger(second);
 for(const [eventRef,kind] of [['won','dispute_won'],['open','dispute_open']])await l2.recordPaymentFact({...ns,paymentRef:'pi_1',eventRef,kind,disputeRef:'dp',amount:{amount:2000,currency:'USD'}});
 await l2.grantPurchase(await preparePurchase(second));
 assert.equal(await l2.balance('acct_a'),2000);
});
test('account and environment isolation, exact settlement, conflicting replay rejected',async()=>{
 const db=database(),l=createCreditLedger(db),sandbox={...ns,environment:'test'},t=createCreditLedger(db,{environment:'test'});
 for(const [ledger,account,ref,namespace] of [[l,'acct_a','pi_a',ns],[l,'acct_b','pi_b',ns],[t,'acct_a','pi_a',sandbox]]){
   const grant=await preparePurchase(db,account,ref,100,namespace);
   await assert.rejects(ledger.grantPurchase({...grant,paid:{amount:99,currency:'USD'}}));
   await ledger.grantPurchase(grant);
   assert.equal(await ledger.spend(account,'same',60),'spent');
 }
 assert.equal(await l.balance('acct_a'),40);assert.equal(await t.balance('acct_a'),40);
 await l.settle('acct_a','same',0);assert.equal(await l.balance('acct_a'),100);
 assert.equal(await l.balance('acct_b'),40);
 await l.settle('acct_b','same',60);assert.equal(await l.balance('acct_b'),40);
 await assert.rejects(l.spend('acct_a','same',61));
 assert.deepEqual((await Promise.all([l.spend('acct_a','one',80),l.spend('acct_a','two',80)])).sort(),['insufficient','spent']);
});
test('journal posting is balanced, immutable, atomic and scoped',async()=>{
 const db=database(),j=createFinancialJournal(db),scope={accountId:'acct_a',environment:'live',currency:'USD'};
 const cash=await j.createAccount({...scope,code:'cash',category:'asset'});
 const liability=await j.createAccount({...scope,code:'credit_liability',category:'liability'});
 const foreign=await j.createAccount({...scope,accountId:'acct_b',code:'cash',category:'asset'});
 const entry={...scope,idempotencyKey:'pay_1',sourceKind:'payment',sourceRef:'pi_1',occurredAt:123,postings:[{ledgerAccountId:cash,side:'debit',amountMinor:100},{ledgerAccountId:liability,side:'credit',amountMinor:100}]};
 const id=await j.post(entry);assert.equal(await j.post(entry),id);
 await assert.rejects(j.post({...entry,sourceRef:'other'}));
 await assert.rejects(j.post({...entry,idempotencyKey:'bad',postings:[entry.postings[0],{...entry.postings[1],ledgerAccountId:foreign}]}));
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM financial_journal_entries').get().n,1);
 assert.throws(()=>db.sqlite.exec("UPDATE financial_journal_postings SET amount_minor=10"));
 assert.throws(()=>db.sqlite.exec("DELETE FROM financial_journal_entries"));
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM financial_journal_postings').get().n,2);
});

test('legacy balance guard aborts rather than discarding financial history',()=>{
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE agentsam_credit_ledger(id TEXT PRIMARY KEY); INSERT INTO agentsam_credit_ledger VALUES (\'old\');');
 assert.throws(()=>sqlite.exec(readFileSync(new URL('../../../apps/local-studio/backend/migrations/1511_financial_kernel.sql',import.meta.url),'utf8')),/CHECK constraint/);
 assert.equal(sqlite.prepare('SELECT COUNT(*) n FROM agentsam_credit_ledger').get().n,1);
});
test('signed checkout with forged intent or wrong environment does not grant',async()=>{
 const db=database();
 const forged=completed('evt_forged',{metadata:{agentsam_account_id:'acct_a',agentsam_credit_intent_id:'cpi_forged'}});
 assert.equal((await deliver(db,forged)).status,500);
 assert.equal((await deliver(db,{...completed('evt_test'),livemode:false})).status,500);
 const ledger=createCreditLedger(db);
 assert.equal(await ledger.balance('acct_a'),0);
 const purchase=await preparePurchase(db);
 await ledger.grantPurchase(purchase);
 assert.throws(()=>db.sqlite.exec("DELETE FROM agentsam_credit_grants"));
 assert.throws(()=>db.sqlite.exec("INSERT INTO agentsam_credit_reservations(account_id,environment,ref,reserved_units,review_after) VALUES('acct_a','live','overdraw',4000,unixepoch()+1000)"));
});
