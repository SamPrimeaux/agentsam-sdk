import { checkedCurrency,checkedMinor,checkedNamespace,checkedText,type Database,type PaymentNamespace } from './ledger.js';
import { PaymentError } from './types.js';
export type BillingSubscriptionStatus='incomplete'|'trialing'|'active'|'past_due'|'paused'|'canceled'|'unpaid'|'expired'|'unknown';
export type BillingInvoiceStatus='draft'|'open'|'paid'|'void'|'uncollectible'|'unknown';
export interface BillingSubscriptionItem {
 id:string;priceRef:string;name:string;currency:string;amountMinor:number|null;interval:'day'|'week'|'month'|'year'|'unknown';intervalCount:number;quantity:number;periodStart:number|null;periodEnd:number|null;
}
export interface BillingSubscription {id:string;status:BillingSubscriptionStatus;cancelAtPeriodEnd:boolean;trialEnd:number|null;createdAt:number;items:BillingSubscriptionItem[]}
export interface BillingInvoiceLine {id:string;priceRef:string|null;subscriptionRef:string|null;subscriptionItemRef:string|null;currency:string;amountMinor:number;quantity:number|null;periodStart:number|null;periodEnd:number|null}
export interface BillingInvoice {id:string;subscriptionRef:string|null;status:BillingInvoiceStatus;currency:string;totalMinor:number;amountDueMinor:number;amountPaidMinor:number;amountRemainingMinor:number;periodStart:number|null;periodEnd:number|null;createdAt:number;pdfUrl:string|null;hostedUrl:string|null;lines:BillingInvoiceLine[]}
export interface BillingProviderSnapshot {subscriptions:BillingSubscription[];invoices:BillingInvoice[]}
export interface BillingProviderAdapter {readonly namespace:PaymentNamespace;readCustomerSnapshot(customerRef:string):Promise<BillingProviderSnapshot>}
export interface BillingPrice {price_key:string;product_key:string;name:string;kind:string;currency:string;amount_minor:number;interval_unit:string;interval_count:number;credit_units:number|null}
export interface BillingCheckoutIntent {id:string;customer_id:string;request_key:string;price_key:string;provider_price_ref:string;checkout_ref:string|null;state:string;created_at:number}
export interface BillingCustomerLink {id:string;account_id:string;provider:string;provider_account_ref:string;environment:string;customer_ref:string}
const conflict=()=>new PaymentError('invalid_request','Invalid or conflicting billing evidence.');
const optionalRef=(v:string|null)=>v===null?null:checkedText(v);
const time=(v:number|null)=>{if(v===null)return null;if(!Number.isSafeInteger(v)||v<0)throw conflict();return v};
const signed=(v:number)=>{if(!Number.isSafeInteger(v)||Math.abs(v)>1e12)throw conflict();return v};
const url=(v:string|null)=>{if(v===null)return null;try{const u=new URL(v);if(u.protocol==='https:'&&!u.username&&!u.password&&v.length<=2000)return u.toString()}catch{}throw conflict()};
const array=(v:unknown,max:number)=>{if(!Array.isArray(v)||v.length>max)throw conflict()};
const unique=(ids:string[])=>{if(new Set(ids).size!==ids.length)throw conflict()};
const status=(v:string,choices:string[])=>{if(!choices.includes(v))throw conflict();return v};
const packed=(v:unknown)=>{const str=JSON.stringify(v);if(str.length>800_000)throw conflict();return str};
function validateSnapshot(input:BillingProviderSnapshot){
 array(input.subscriptions,100);array(input.invoices,250);unique(input.subscriptions.map(x=>x.id));unique(input.invoices.map(x=>x.id));
 const subs=[...input.subscriptions].sort((a,b)=>a.id.localeCompare(b.id)).map(s=>{
  array(s.items,50);unique(s.items.map(i=>i.id));
  if(typeof s.cancelAtPeriodEnd!=='boolean')throw conflict();
  return {id:checkedText(s.id),status:status(s.status,['incomplete','trialing','active','past_due','paused','canceled','unpaid','expired','unknown']),cancel:s.cancelAtPeriodEnd?1:0,trial:time(s.trialEnd),created:time(s.createdAt),items:[...s.items].sort((a,b)=>a.id.localeCompare(b.id)).map(i=>({id:checkedText(i.id),price:checkedText(i.priceRef),name:checkedText(i.name,200),currency:checkedCurrency(i.currency),amount:i.amountMinor===null?null:checkedMinor(i.amountMinor,1e9,true),interval:status(i.interval,['day','week','month','year','unknown']),count:checkedMinor(i.intervalCount,365),quantity:checkedMinor(i.quantity,1e6),start:time(i.periodStart),end:time(i.periodEnd)}))};
 });
 const invoices=[...input.invoices].sort((a,b)=>a.id.localeCompare(b.id)).map(i=>{
  array(i.lines,250);unique(i.lines.map(l=>l.id));
  return {id:checkedText(i.id),sub:optionalRef(i.subscriptionRef),status:status(i.status,['draft','open','paid','void','uncollectible','unknown']),currency:checkedCurrency(i.currency),total:signed(i.totalMinor),due:checkedMinor(i.amountDueMinor,1e12,true),paid:checkedMinor(i.amountPaidMinor,1e12,true),remaining:checkedMinor(i.amountRemainingMinor,1e12,true),start:time(i.periodStart),end:time(i.periodEnd),created:time(i.createdAt),pdf:url(i.pdfUrl),hosted:url(i.hostedUrl),lines:[...i.lines].sort((a,b)=>a.id.localeCompare(b.id)).map(l=>({id:checkedText(l.id),price:optionalRef(l.priceRef),sub:optionalRef(l.subscriptionRef),item:optionalRef(l.subscriptionItemRef),currency:checkedCurrency(l.currency),amount:signed(l.amountMinor),quantity:l.quantity===null?null:checkedMinor(l.quantity,1e6,true),start:time(l.periodStart),end:time(l.periodEnd)}))};
 });
 return {subs:packed(subs),invoices:packed(invoices)};
}
export function createBillingStore(db:Database){
 const customer=(accountId:string,ns:PaymentNamespace)=>db.prepare('SELECT * FROM financial_billing_customer_links WHERE account_id=? AND provider=? AND provider_account_ref=? AND environment=?').bind(checkedText(accountId,128),...checkedNamespace(ns)).first<BillingCustomerLink>();
 const catalogQuery="SELECT p.price_key,p.product_key,g.name,g.kind,p.currency,p.amount_minor,p.interval_unit,p.interval_count,p.credit_units FROM financial_billing_prices p JOIN financial_billing_products g USING(product_key) WHERE p.active=1 AND g.active=1";
 return {
  customer,
  async bindCustomer(accountId:string,ns:PaymentNamespace,customerRef:string){
   const account=checkedText(accountId,128),scope=checkedNamespace(ns),ref=checkedText(customerRef);
   await db.prepare('INSERT INTO financial_billing_customer_links(account_id,provider,provider_account_ref,environment,customer_ref) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING').bind(account,...scope,ref).run();
   const row=await customer(account,ns);if(!row||row.customer_ref!==ref)throw conflict();return row;
  },
  async price(priceKey:string){return db.prepare(catalogQuery+' AND p.price_key=?').bind(checkedText(priceKey,120)).first<BillingPrice>()},
  async prices(kind:'credit_pack'|'subscription'|'service'):Promise<BillingPrice[]>{
   const data=await db.prepare("SELECT json_group_array(json_object('price_key',price_key,'product_key',product_key,'name',name,'kind',kind,'currency',currency,'amount_minor',amount_minor,'interval_unit',interval_unit,'interval_count',interval_count,'credit_units',credit_units)) AS data FROM ("+catalogQuery+" AND g.kind=? ORDER BY p.amount_minor,p.price_key)").bind(kind).first<{data:string}>();
   return JSON.parse(data?.data||'[]');
  },
  async bindPrice(ns:PaymentNamespace,priceKey:string,providerPriceRef:string,observed:{currency:string;amountMinor:number;interval:string;intervalCount:number}){
   const scope=checkedNamespace(ns),key=checkedText(priceKey,120),ref=checkedText(providerPriceRef),local=await db.prepare(catalogQuery+' AND p.price_key=?').bind(key).first<BillingPrice>();
   if(!local||local.currency!==checkedCurrency(observed.currency)||local.amount_minor!==observed.amountMinor||local.interval_unit!==observed.interval||local.interval_count!==observed.intervalCount)throw conflict();
   await db.prepare('INSERT INTO financial_billing_price_links(provider,provider_account_ref,environment,provider_price_ref,price_key) VALUES(?,?,?,?,?) ON CONFLICT DO NOTHING').bind(...scope,ref,key).run();
   const row=await db.prepare('SELECT price_key FROM financial_billing_price_links WHERE provider=? AND provider_account_ref=? AND environment=? AND provider_price_ref=?').bind(...scope,ref).first<{price_key:string}>();
   if(row?.price_key!==key)throw conflict();
  },
  async enqueueCustomer(ns:PaymentNamespace,customerRef:string){
   return db.prepare(`INSERT INTO financial_billing_refresh_queue(customer_id) SELECT id FROM financial_billing_customer_links WHERE provider=? AND provider_account_ref=? AND environment=? AND customer_ref=?
     ON CONFLICT(customer_id) DO UPDATE SET revision=revision+1,due_at=unixepoch(),attempts=0,last_error=NULL`).bind(...checkedNamespace(ns),checkedText(customerRef)).run();
  },
  async subscriptionPrice(ns:PaymentNamespace,priceKey:string){
   const row=await db.prepare(`SELECT p.price_key,p.product_key,g.name,g.kind,p.currency,p.amount_minor,p.interval_unit,p.interval_count,p.credit_units,MIN(l.provider_price_ref) provider_price_ref,COUNT(*) link_count
     FROM financial_billing_prices p JOIN financial_billing_products g USING(product_key) JOIN financial_billing_price_links l ON l.price_key=p.price_key
     WHERE l.provider=? AND l.provider_account_ref=? AND l.environment=? AND p.price_key=? AND p.active=1 AND g.active=1 AND g.kind='subscription' AND p.interval_unit<>'once' GROUP BY p.price_key`)
     .bind(...checkedNamespace(ns),checkedText(priceKey,120)).first<BillingPrice & {provider_price_ref:string;link_count:number}>();
   return row?.link_count===1?row:null;
  },
  async subscriptionCheckout(accountId:string,ns:PaymentNamespace,requestKey:string,priceKey:string,providerPriceRef:string){
   const link=await customer(accountId,ns);if(!link)throw conflict();
   const key=checkedText(requestKey,128),price=checkedText(priceKey,120),providerPrice=checkedText(providerPriceRef);
   await db.prepare('INSERT INTO financial_billing_subscription_checkout_intents(customer_id,request_key,price_key,provider_price_ref) VALUES(?,?,?,?) ON CONFLICT DO NOTHING').bind(link.id,key,price,providerPrice).run();
   const row=await db.prepare('SELECT * FROM financial_billing_subscription_checkout_intents WHERE customer_id=? AND request_key=?').bind(link.id,key).first<BillingCheckoutIntent>();
   if(!row||row.price_key!==price||row.provider_price_ref!==providerPrice||row.state!=='open')throw conflict();
   return row;
  },
  async openSubscriptionCheckout(accountId:string,ns:PaymentNamespace){
   const link=await customer(accountId,ns);if(!link)return null;
   return db.prepare("SELECT * FROM financial_billing_subscription_checkout_intents WHERE customer_id=? AND state='open'").bind(link.id).first<BillingCheckoutIntent>();
  },
  async bindSubscriptionCheckout(accountId:string,ns:PaymentNamespace,intentId:string,checkoutRef:string){
   const link=await customer(accountId,ns);if(!link)throw conflict();
   const ref=checkedText(checkoutRef),id=checkedText(intentId);
   await db.prepare("UPDATE financial_billing_subscription_checkout_intents SET checkout_ref=? WHERE customer_id=? AND id=? AND state='open' AND checkout_ref IS NULL").bind(ref,link.id,id).run();
   const row=await db.prepare('SELECT * FROM financial_billing_subscription_checkout_intents WHERE customer_id=? AND id=?').bind(link.id,id).first<BillingCheckoutIntent>();
   if(row?.checkout_ref!==ref)throw conflict();
  },
  async closeSubscriptionCheckout(accountId:string,ns:PaymentNamespace,intentId:string,checkoutRef:string,state:'completed'|'expired'){
   const link=await customer(accountId,ns);if(!link||!['completed','expired'].includes(state))throw conflict();
   await db.prepare("UPDATE financial_billing_subscription_checkout_intents SET state=? WHERE customer_id=? AND id=? AND checkout_ref=? AND state='open'").bind(state,link.id,checkedText(intentId),checkedText(checkoutRef)).run();
  },
  async refresh(accountId:string,adapter:BillingProviderAdapter){
   if(!db.batch)throw conflict();
   const link=await customer(accountId,adapter.namespace);if(!link)throw conflict();
   const start=await db.prepare('INSERT INTO financial_billing_syncs(customer_id) VALUES(?) RETURNING id').bind(link.id).first<{id:number}>();
   if(!start)throw conflict();
   const snapshot=validateSnapshot(await adapter.readCustomerSnapshot(link.customer_ref));
   const id=start.id;
   const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([snapshot.subs,snapshot.invoices])));
   const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
   const prior=await db.prepare('SELECT id FROM financial_billing_syncs WHERE customer_id=? AND snapshot_digest=? AND completed_at IS NOT NULL AND content_sync_id IS NULL ORDER BY id LIMIT 1').bind(link.id,digest).first<{id:number}>();
   if(prior){
     await db.prepare('UPDATE financial_billing_syncs SET completed_at=unixepoch(),snapshot_digest=?,content_sync_id=? WHERE id=?').bind(digest,prior.id,id).run();
     return id;
   }
   const statements=[
    db.prepare("INSERT INTO financial_billing_subscription_observations(sync_id,subscription_ref,status,cancel_at_period_end,trial_end,created_at) SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.status'),json_extract(value,'$.cancel'),json_extract(value,'$.trial'),json_extract(value,'$.created') FROM json_each(?)").bind(id,snapshot.subs),
    db.prepare("INSERT INTO financial_billing_subscription_items(sync_id,subscription_ref,item_ref,provider_price_ref,name,currency,amount_minor,interval_unit,interval_count,quantity,period_start,period_end) SELECT ?,json_extract(s.value,'$.id'),json_extract(i.value,'$.id'),json_extract(i.value,'$.price'),json_extract(i.value,'$.name'),json_extract(i.value,'$.currency'),json_extract(i.value,'$.amount'),json_extract(i.value,'$.interval'),json_extract(i.value,'$.count'),json_extract(i.value,'$.quantity'),json_extract(i.value,'$.start'),json_extract(i.value,'$.end') FROM json_each(?) s,json_each(s.value,'$.items') i").bind(id,snapshot.subs),
    db.prepare("INSERT INTO financial_billing_invoice_observations(sync_id,invoice_ref,subscription_ref,status,currency,total_minor,amount_due_minor,amount_paid_minor,amount_remaining_minor,period_start,period_end,created_at,pdf_url,hosted_url) SELECT ?,json_extract(value,'$.id'),json_extract(value,'$.sub'),json_extract(value,'$.status'),json_extract(value,'$.currency'),json_extract(value,'$.total'),json_extract(value,'$.due'),json_extract(value,'$.paid'),json_extract(value,'$.remaining'),json_extract(value,'$.start'),json_extract(value,'$.end'),json_extract(value,'$.created'),json_extract(value,'$.pdf'),json_extract(value,'$.hosted') FROM json_each(?)").bind(id,snapshot.invoices),
    db.prepare("INSERT INTO financial_billing_invoice_lines(sync_id,invoice_ref,line_ref,provider_price_ref,subscription_ref,subscription_item_ref,currency,amount_minor,quantity,period_start,period_end) SELECT ?,json_extract(s.value,'$.id'),json_extract(i.value,'$.id'),json_extract(i.value,'$.price'),json_extract(i.value,'$.sub'),json_extract(i.value,'$.item'),json_extract(i.value,'$.currency'),json_extract(i.value,'$.amount'),json_extract(i.value,'$.quantity'),json_extract(i.value,'$.start'),json_extract(i.value,'$.end') FROM json_each(?) s,json_each(s.value,'$.lines') i").bind(id,snapshot.invoices),
    db.prepare('UPDATE financial_billing_syncs SET completed_at=unixepoch(),snapshot_digest=? WHERE id=?').bind(digest,id),
   ];
   await db.batch(statements);
   return id;
  },
  async current(accountId:string,ns:PaymentNamespace){
   const link=await customer(accountId,ns);if(!link)return null;
   const latest=await db.prepare('SELECT id,completed_at FROM financial_billing_current_syncs WHERE customer_id=?').bind(link.id).first<{id:number;completed_at:number}>();
   if(!latest)return null;
   const subs=await db.prepare(`SELECT json_group_array(json_object('id',s.subscription_ref,'status',s.status,'cancel_at_period_end',s.cancel_at_period_end,'trial_end',s.trial_end,'created_at',s.created_at,'items',json((SELECT json_group_array(json_object('id',i.item_ref,'price_ref',i.provider_price_ref,'price_key',link.price_key,'name',i.name,'currency',i.currency,'amount_minor',i.amount_minor,'interval',i.interval_unit,'interval_count',i.interval_count,'quantity',i.quantity,'period_start',i.period_start,'period_end',i.period_end)) FROM financial_billing_subscription_items i LEFT JOIN financial_billing_price_links link ON link.provider=? AND link.provider_account_ref=? AND link.environment=? AND link.provider_price_ref=i.provider_price_ref WHERE i.sync_id=s.sync_id AND i.subscription_ref=s.subscription_ref)))) data FROM financial_billing_subscription_observations s WHERE s.sync_id=?`).bind(...checkedNamespace(ns),latest.id).first<{data:string}>();
   const invoices=await db.prepare(`SELECT json_group_array(json_object('id',invoice_ref,'status',status,'subscription_ref',subscription_ref,'currency',currency,'total_minor',total_minor,'amount_paid',amount_paid_minor,'amount_due',amount_due_minor,'amount_remaining',amount_remaining_minor,'period_start',period_start,'period_end',period_end,'created_at',created_at,'invoice_pdf',pdf_url,'hosted_invoice_url',hosted_url)) data FROM (SELECT * FROM financial_billing_invoice_observations WHERE sync_id=? ORDER BY created_at DESC,invoice_ref)`).bind(latest.id).first<{data:string}>();
   return {observedAt:latest.completed_at,subscriptions:JSON.parse(subs?.data||'[]'),invoices:JSON.parse(invoices?.data||'[]')};
  },
  async entitled(accountId:string,environment:'live'|'test',capability:string){
   if(environment!=='live'&&environment!=='test')throw conflict();
   return Boolean(await db.prepare('SELECT 1 ok FROM financial_billing_entitlements WHERE account_id=? AND environment=? AND capability=? LIMIT 1').bind(checkedText(accountId,128),environment,checkedText(capability,160)).first());
  },
 };
}

