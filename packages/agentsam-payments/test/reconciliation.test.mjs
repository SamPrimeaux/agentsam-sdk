import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createCreditLedger,createPaymentReconciliation,createStripeReconciliationAdapter,reconcileProviderPayment} from '../dist/index.js';
const ns={provider:'fixture',providerAccountRef:'merchant_a',environment:'live'}, ref={...ns,paymentRef:'pay_1'};
function database(wave2=true){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('a'),('b');");
 const migrate=n=>sqlite.exec(readFileSync(new URL(n==='0001_payments.sql'?'./fixtures/legacy-host.sql':'../../../apps/local-studio/backend/migrations/'+({'0002_financial_kernel.sql':'1511_financial_kernel.sql','0003_payment_reconciliation.sql':'1512_payment_reconciliation.sql'}[n]),import.meta.url),'utf8'));
 migrate('0001_payments.sql');migrate('0002_financial_kernel.sql');if(wave2)migrate('0003_payment_reconciliation.sql');
 return {sqlite,migrate,prepare(sql){const q=sqlite.prepare(sql);return {bind:(...v)=>({run:async()=>({meta:{changes:Number(q.run(...v).changes)}}),first:async()=>q.get(...v)??null})}}};
}
async function grant(db,namespace=ns,accountId='a',paymentRef='pay_1'){
 const l=createCreditLedger(db,{environment:namespace.environment});
 const intent=await l.createPurchaseIntent({...namespace,accountId,requestKey:'request_'+paymentRef,packRef:'pack',price:{amount:2000,currency:'USD'},creditUnits:2000});
 await l.bindCheckout(accountId,intent.id,'checkout_'+paymentRef);
 const input={...namespace,accountId,intentId:intent.id,checkoutRef:'checkout_'+paymentRef,paymentRef,paid:{amount:2000,currency:'USD'}};
 await l.grantPurchase(input);
 return {l,input};
}
const refund=(l,eventRef,amount)=>l.recordPaymentFact({...ref,eventRef,kind:'refund_total',amount:{amount,currency:'USD'}});
const capture={...ref,movementRef:'mov_1',kind:'capture',currency:'USD',grossMinor:2000,feeMinor:88,netMinor:1912,occurredAt:1000};
const refundMovement={...ref,movementRef:'mov_2',kind:'refund',currency:'USD',grossMinor:-500,feeMinor:0,netMinor:-500,occurredAt:1001};
const journalBalance=db=>db.sqlite.prepare("SELECT count(*) n FROM (SELECT entry_id,SUM(CASE side WHEN 'debit' THEN amount_minor ELSE -amount_minor END) total FROM financial_journal_postings GROUP BY entry_id HAVING total<>0)").get().n;
test('capture, out-of-order cumulative refunds and journal are atomic and idempotent',async()=>{
 const db=database(),l=createCreditLedger(db);
 await refund(l,'early',500);
 const {input}=await grant(db);await l.grantPurchase(input);
 await refund(l,'earlier',200);await refund(l,'newer',900);await refund(l,'newer',900);
 const rows=db.sqlite.prepare('SELECT kind,SUM(amount_minor) amount,COUNT(*) count FROM financial_payment_transactions GROUP BY kind ORDER BY kind').all().map(r=>({...r}));
 assert.deepEqual(rows,[{kind:'capture',amount:2000,count:1},{kind:'refund',amount:900,count:2}]);
 assert.equal(journalBalance(db),0);assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_journal_entries WHERE state=\'posted\'').get().n,3);
 assert.equal(await l.balance('a'),1100);
 assert.throws(()=>db.sqlite.exec('DELETE FROM financial_payment_transactions'));
});
test('settlement evidence can arrive before grant, matches gross/net/fees and rejects changed replay',async()=>{
 const db=database(),r=createPaymentReconciliation(db);
 await r.recordMovement(capture);assert.equal(await r.recognize(ref),0);
 const {l}=await grant(db);assert.equal(await r.recognize(ref),1);assert.equal(await r.recognize(ref),0);
 assert.equal(await r.recordMovement(capture),false);
 await assert.rejects(r.recordMovement({...capture,feeMinor:89,netMinor:1911}));
 await r.recordMovement(refundMovement);assert.equal(await r.recognize(ref),0);
 assert.equal((await r.position('a',ref)).status,'review');
 await refund(l,'refund',500);assert.equal(await r.recognize(ref),1);
 const p=await r.position('a',ref);assert.equal(p.status,'matched');assert.equal(p.net_minor,1412);assert.equal(p.fee_minor,88);assert.equal(p.settled_refund_minor,500);
 assert.equal(await r.position('b',ref),null);assert.equal(journalBalance(db),0);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_journal_entries').get().n,4);
});
test('currency mismatch, excess movement and dispute/payout evidence stay unposted',async()=>{
 const db=database(),r=createPaymentReconciliation(db);await grant(db);
 await r.recordMovement({...capture,movementRef:'wrong_currency',currency:'EUR'});
 await r.recordMovement({...capture,movementRef:'excess',grossMinor:3000,feeMinor:0,netMinor:3000});
 await r.recordMovement({...capture,movementRef:'dispute',kind:'dispute_debit',grossMinor:-2000,feeMinor:100,netMinor:-2100});
 await r.recordMovement({...capture,movementRef:'payout',paymentRef:undefined,kind:'payout',grossMinor:-500,feeMinor:0,netMinor:-500});
 assert.equal(await r.recognize(ref),0);assert.equal((await r.position('a',ref)).status,'review');
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_unmatched_provider_movements').get().n,4);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_journal_entries').get().n,1);
});
test('provider, merchant and sandbox namespaces remain independent',async()=>{
 const db=database(),r=createPaymentReconciliation(db);
 for(const namespace of [ns,{...ns,provider:'another'},{...ns,providerAccountRef:'merchant_b'},{...ns,environment:'test'}]){
  // checkout request ID is account/env scoped; use independent account or distinct ref for unrelated processors.
  const idx=namespace.provider==='another'?'2':namespace.providerAccountRef==='merchant_b'?'3':'1';
  await grant(db,namespace,'a','pay_'+idx);
  const evidence={...capture,...namespace,paymentRef:'pay_'+idx};await r.recordMovement(evidence);
  assert.equal(await r.recognize({...namespace,paymentRef:'pay_'+idx}),1);
 }
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_settlement_recognitions').get().n,4);
});
test('migration backfills existing grants and refund totals without inventing settlement',async()=>{
 const db=database(false);const {l}=await grant(db);await refund(l,'refund',500);
 db.migrate('0003_payment_reconciliation.sql');const r=createPaymentReconciliation(db);
 const p=await r.position('a',ref);assert.equal(p.capture_minor,2000);assert.equal(p.refund_minor,500);assert.equal(p.status,'pending');assert.equal(p.net_minor,0);assert.equal(journalBalance(db),0);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_reconciliation_queue').get().n,1);
});
test('Stripe read adapter maps actual balance transactions and refuses wrong account',async()=>{
 const db=database(),stripe={provider:'stripe',providerAccountRef:'acct_platform',environment:'test'},paymentRef='pi_1';
 await grant(db,stripe,'a',paymentRef);
 const tx={id:'txn_1',amount:2000,fee:88,net:1912,currency:'usd',created:1000};
 const api={async get(path){if(path==='/account')return {id:'acct_platform'};if(path.startsWith('/payment_intents/'))return {id:paymentRef,livemode:false,status:'succeeded',latest_charge:{id:'ch_1',payment_intent:paymentRef,livemode:false,captured:true,balance_transaction:tx}};if(path==='/refunds'||path==='/disputes')return {data:[],has_more:false};throw Error(path)}};
 const adapter=createStripeReconciliationAdapter(api,stripe);
 assert.equal(await reconcileProviderPayment(db,adapter,paymentRef),1);
 assert.equal((await createPaymentReconciliation(db).position('a',{...stripe,paymentRef})).status,'matched');
 await assert.rejects(createStripeReconciliationAdapter(api,{...stripe,providerAccountRef:'wrong'}).readPaymentEvidence(paymentRef));
});

test('payout evidence is merchant-scoped, immutable and not bank confirmation',async()=>{
 const {recordProcessorPayoutFact}=await import('../dist/index.js'),db=database();
 const base={...ns,eventRef:'evt_1',payoutRef:'po_1',currency:'USD',amountMinor:2000,status:'paid',occurredAt:100};
 await recordProcessorPayoutFact(db,base);
 await recordProcessorPayoutFact(db,{...base,eventRef:'evt_old',status:'pending',occurredAt:90});
 assert.equal(await recordProcessorPayoutFact(db,base),false);
 assert.equal(db.sqlite.prepare('SELECT processor_status FROM financial_provider_payout_positions').get().processor_status,'paid');
 assert.equal(db.sqlite.prepare('SELECT bank_status FROM financial_provider_payout_positions').get().bank_status,'unverified');
 await recordProcessorPayoutFact(db,{...base,eventRef:'evt_fail',status:'failed',occurredAt:110});
 assert.equal(db.sqlite.prepare('SELECT processor_status FROM financial_provider_payout_positions').get().processor_status,'failed');
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_journal_entries').get().n,0);
 await assert.rejects(recordProcessorPayoutFact(db,{...base,amountMinor:2001}));
});

test('processor polling recovers a missed refund webhook without double credit reversal',async()=>{
 const db=database(),stripe={provider:'stripe',providerAccountRef:'acct_platform',environment:'test'},paymentRef='pi_refund';
 const {l}=await grant(db,stripe,'a',paymentRef);
 const api={async get(path){if(path==='/account')return {id:'acct_platform'};if(path.startsWith('/payment_intents/'))return {id:paymentRef,livemode:false,status:'succeeded',latest_charge:{id:'ch_1',payment_intent:paymentRef,livemode:false,captured:true,amount_captured:2000,currency:'usd',balance_transaction:{id:'txn_1',amount:2000,fee:88,net:1912,currency:'usd',created:1000}}};if(path==='/refunds')return {data:[{id:'re_1',payment_intent:paymentRef,status:'succeeded',amount:500,currency:'usd',balance_transaction:{id:'txn_2',amount:-500,fee:0,net:-500,currency:'usd',created:1001}}],has_more:false};if(path==='/disputes')return {data:[],has_more:false};throw Error(path)}};
 const adapter=createStripeReconciliationAdapter(api,stripe);
 assert.equal(await reconcileProviderPayment(db,adapter,paymentRef),2);
 assert.equal(await l.balance('a'),1500);
 assert.equal(await reconcileProviderPayment(db,adapter,paymentRef),0);
 assert.equal((await createPaymentReconciliation(db).position('a',{...stripe,paymentRef})).status,'matched');
});

test('journal category conflict rolls back capture and grant together',async()=>{
 const db=database(),l=createCreditLedger(db);
 db.sqlite.exec("INSERT INTO financial_ledger_accounts(id,account_id,environment,currency,code,category) VALUES('bad','a','live','USD','processor_clearing','expense')");
 const intent=await l.createPurchaseIntent({...ns,accountId:'a',requestKey:'bad_chart',packRef:'pack',price:{amount:2000,currency:'USD'},creditUnits:2000});
 await l.bindCheckout('a',intent.id,'cs_bad');
 await assert.rejects(l.grantPurchase({...ref,accountId:'a',intentId:intent.id,checkoutRef:'cs_bad',paid:{amount:2000,currency:'USD'}}));
 assert.equal(await l.balance('a'),0);
 for(const table of ['agentsam_credit_grants','financial_payment_transactions','financial_journal_entries','financial_reconciliation_queue'])
   assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM '+table).get().n,0);
});
