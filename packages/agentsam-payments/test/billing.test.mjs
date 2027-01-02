import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {createBillingStore,createStripeBillingAdapter} from '../dist/index.js';
const namespace={provider:'fixture',providerAccountRef:'merchant',environment:'live'};
const now=Math.floor(Date.now()/1000),periodStart=now-100,periodEnd=now+10000;
function database(){
 const sqlite=new DatabaseSync(':memory:');sqlite.exec("PRAGMA foreign_keys=ON; CREATE TABLE accounts(id TEXT PRIMARY KEY); INSERT INTO accounts VALUES ('a'),('b');");
 sqlite.exec(readFileSync(new URL('./fixtures/legacy-host.sql',import.meta.url),'utf8'));
 for(const file of ['1511_financial_kernel.sql','1512_payment_reconciliation.sql','1513_billing_kernel.sql'])sqlite.exec(readFileSync(new URL('../../../apps/local-studio/backend/migrations/'+file,import.meta.url),'utf8'));
 return {sqlite,prepare(sql){const q=sqlite.prepare(sql);return {bind:(...v)=>({run:async()=>({meta:{changes:Number(q.run(...v).changes)}}),first:async()=>q.get(...v)??null})}},async batch(statements){sqlite.exec('BEGIN');try{const out=[];for(const s of statements)out.push(await s.run());sqlite.exec('COMMIT');return out}catch(e){sqlite.exec('ROLLBACK');throw e}}};
}
const item={id:'si_1',priceRef:'price_1',name:'Example Pro',currency:'USD',amountMinor:5000,interval:'month',intervalCount:1,quantity:1,periodStart,periodEnd};
const sub={id:'sub_1',status:'active',cancelAtPeriodEnd:false,trialEnd:null,createdAt:now-200,items:[item]};
const inv={id:'inv_1',subscriptionRef:'sub_1',status:'paid',currency:'USD',totalMinor:5000,amountDueMinor:5000,amountPaidMinor:5000,amountRemainingMinor:0,periodStart,periodEnd,createdAt:now-100,pdfUrl:null,hostedUrl:null,lines:[{id:'line_1',priceRef:'price_1',subscriptionRef:'sub_1',subscriptionItemRef:'si_1',currency:'USD',amountMinor:5000,quantity:1,periodStart,periodEnd}]};
async function fixture(){
 const db=database(),store=createBillingStore(db);
 db.sqlite.exec("INSERT INTO financial_billing_products VALUES('pro','Example Pro','subscription',1); INSERT INTO financial_billing_prices(price_key,product_key,currency,amount_minor,interval_unit) VALUES('pro_month','pro','USD',5000,'month'); INSERT INTO financial_billing_entitlement_rules VALUES('pro','feature.pro',0)");
 await store.bindCustomer('a',namespace,'cus_a');
 await store.bindPrice(namespace,'pro_month','price_1',{currency:'USD',amountMinor:5000,interval:'month',intervalCount:1});
 return {db,store};
}
const adapter=(snapshot,ns=namespace)=>({namespace:ns,readCustomerSnapshot:async()=>snapshot});
test('credit packs are defined once in the catalog and commercial terms immutable',async()=>{
 const {db,store}=await fixture(),packs=await store.prices('credit_pack');
 assert.equal(packs.length,4);assert.equal((await store.price('topup-20')).amount_minor,2000);
 assert.throws(()=>db.sqlite.exec("UPDATE financial_billing_prices SET amount_minor=100 WHERE price_key='topup-20'"));
 await assert.rejects(store.bindPrice(namespace,'pro_month','price_wrong',{currency:'USD',amountMinor:1,interval:'month',intervalCount:1}));
});
test('customer bindings are owner, merchant and environment isolated',async()=>{
 const {store}=await fixture();
 await assert.rejects(store.bindCustomer('b',namespace,'cus_a'));
 await assert.rejects(store.bindCustomer('a',namespace,'different'));
 assert.equal(await store.customer('b',namespace),null);
 const sandbox={...namespace,environment:'test'};await store.bindCustomer('b',sandbox,'cus_a');
 assert.equal((await store.customer('b',sandbox)).customer_ref,'cus_a');
});
test('paid matching period and canonical price required for an entitlement; cancellation revokes',async()=>{
 const {db,store}=await fixture();
 await store.refresh('a',adapter({subscriptions:[sub],invoices:[]}));
 assert.equal(await store.entitled('a','live','feature.pro'),false);
 await store.refresh('a',adapter({subscriptions:[sub],invoices:[{...inv,lines:[{...inv.lines[0],subscriptionItemRef:'other'}]}]}));
 assert.equal(await store.entitled('a','live','feature.pro'),false);
 await store.refresh('a',adapter({subscriptions:[sub],invoices:[inv]}));
 assert.equal(await store.entitled('a','live','feature.pro'),true);
 assert.equal(await store.entitled('b','live','feature.pro'),false);
 assert.equal(await store.entitled('a','test','feature.pro'),false);
 assert.equal((await store.current('a',namespace)).invoices[0].amount_paid,5000);
 assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM financial_journal_entries').get().n,0,'invoice status is not cash');
 await store.refresh('a',adapter({subscriptions:[{...sub,status:'canceled'}],invoices:[inv]}));
 assert.equal(await store.entitled('a','live','feature.pro'),false);
});
test('slower older refresh cannot overwrite newer provider state; incomplete batch is not visible',async()=>{
 const {db,store}=await fixture();
 let release,started;const gate=new Promise(r=>release=r),ready=new Promise(r=>started=r);
 const slow=store.refresh('a',{namespace,async readCustomerSnapshot(){started();await gate;return {subscriptions:[sub],invoices:[inv]}}});
 await ready;await store.refresh('a',adapter({subscriptions:[{...sub,status:'canceled'}],invoices:[inv]}));release();await slow;
 assert.equal((await store.current('a',namespace)).subscriptions[0].status,'canceled');
 await assert.rejects(store.refresh('a',adapter({subscriptions:[{...sub,items:[{...item,quantity:0}]}],invoices:[inv]})));
 assert.equal((await store.current('a',namespace)).subscriptions[0].status,'canceled');
 assert.throws(()=>db.sqlite.exec("UPDATE financial_billing_invoice_observations SET status='paid'"));
});
test('trial access needs an explicit rule; stale, unmapped and incorrect prices deny',async()=>{
 const {db,store}=await fixture(),trial={...sub,status:'trialing',trialEnd:periodEnd};
 await store.refresh('a',adapter({subscriptions:[trial],invoices:[]}));
 assert.equal(await store.entitled('a','live','feature.pro'),false);
 db.sqlite.exec("UPDATE financial_billing_entitlement_rules SET allow_trial=1");
 assert.equal(await store.entitled('a','live','feature.pro'),true);
 await store.refresh('a',adapter({subscriptions:[{...trial,items:[{...item,amountMinor:4999}]}],invoices:[]}));
 assert.equal(await store.entitled('a','live','feature.pro'),false);
});
test('one open checkout per customer; request terms immutable and verified closure permits a new request',async()=>{
 const {store}=await fixture();
 const price=await store.subscriptionPrice(namespace,'pro_month');assert.equal(price.provider_price_ref,'price_1');
 const one=await store.subscriptionCheckout('a',namespace,'request01','pro_month','price_1');
 assert.equal((await store.subscriptionCheckout('a',namespace,'request01','pro_month','price_1')).id,one.id);
 await assert.rejects(store.subscriptionCheckout('a',namespace,'request02','pro_month','price_1'));
 await store.bindSubscriptionCheckout('a',namespace,one.id,'cs_1');await assert.rejects(store.bindSubscriptionCheckout('a',namespace,one.id,'cs_2'));
 await store.closeSubscriptionCheckout('a',namespace,one.id,'cs_1','expired');
 assert.equal(await store.openSubscriptionCheckout('a',namespace),null);
 await store.subscriptionCheckout('a',namespace,'request02','pro_month','price_1');
});
test('Stripe adapter verifies scope, preserves real invoice amounts, and follows pagination',async()=>{
 const stripe={provider:'stripe',providerAccountRef:'acct_a',environment:'test'};
 const calls=[]; const api={async get(path,params){calls.push([path,params]);if(path==='/account')return{id:'acct_a'};if(path==='/customers/cus_a')return{id:'cus_a',livemode:false};
 if(path==='/subscriptions')return{data:[],has_more:false};
 if(path==='/invoices')return params.starting_after?{data:[{id:'inv_2',livemode:false,customer:'cus_a',status:'open',currency:'eur',total:1000,amount_due:1000,amount_paid:0,amount_remaining:1000,created:2,lines:{data:[]}}],has_more:false}:{data:[{id:'inv_1',livemode:false,customer:'cus_a',status:'paid',currency:'usd',total:2000,amount_due:2000,amount_paid:2000,amount_remaining:0,created:1,lines:{data:[]}}],has_more:true};
 throw Error(path)}};
 const result=await createStripeBillingAdapter(api,stripe).readCustomerSnapshot('cus_a');
 assert.equal(result.invoices.length,2);assert.equal(result.invoices[1].amountRemainingMinor,1000);
 await assert.rejects(createStripeBillingAdapter(api,{...stripe,providerAccountRef:'wrong'}).readCustomerSnapshot('cus_a'));
});

test('unchanged refresh reuses immutable evidence without duplicating invoices and lines',async()=>{
 const {db,store}=await fixture();
 await store.refresh('a',adapter({subscriptions:[sub],invoices:[inv]}));
 await store.refresh('a',adapter({subscriptions:[sub],invoices:[inv]}));
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_billing_syncs').get().n,2);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_billing_invoice_observations').get().n,1);
 assert.equal(db.sqlite.prepare('SELECT count(*) n FROM financial_billing_invoice_lines').get().n,1);
 assert.equal(await store.entitled('a','live','feature.pro'),true);
});
