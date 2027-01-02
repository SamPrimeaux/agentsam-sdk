import type { BillingProviderAdapter,BillingProviderSnapshot,BillingSubscription,BillingInvoice,BillingInvoiceLine } from '../billing.js';
import type { PaymentNamespace } from '../ledger.js';
import type { StripeReadClient } from './stripe-reconciliation.js';
import { PaymentError } from '../types.js';
const fail=()=>new PaymentError('provider_error','Incomplete or conflicting Stripe billing response.');
const ref=(o:any):string|null=>typeof o==='string'?o:typeof o?.id==='string'?o.id:null;
const intOrNull=(v:any)=>Number.isSafeInteger(v)?v:null;
const known=(v:any,values:string[])=>values.includes(v)?v:'unknown';
export function createStripeBillingAdapter(api:StripeReadClient,namespace:PaymentNamespace):BillingProviderAdapter{
 if(namespace.provider!=='stripe')throw fail();
 const mode=namespace.environment==='live';
 async function list(path:string,params:Record<string,unknown>,max:number){
  const out:any[]=[];let cursor:string|undefined;
  for(let page=0;page<10;page++){
   const response=await api.get(path,{...params,limit:100,starting_after:cursor});
   if(!Array.isArray(response.data))throw fail();
   out.push(...response.data);if(out.length>max)throw fail();
   if(!response.has_more)return out;
   const last=ref(response.data.at(-1));if(!last||last===cursor)throw fail();cursor=last;
  }throw fail();
 }
 return {namespace,async readCustomerSnapshot(customerRef:string):Promise<BillingProviderSnapshot>{
  const account=await api.get('/account');if(account.id!==namespace.providerAccountRef)throw fail();
  const customer=await api.get('/customers/'+encodeURIComponent(customerRef));if(customer.id!==customerRef||customer.deleted||customer.livemode!==mode)throw fail();
  const subscriptions:BillingSubscription[]=[];
  for(const sub of await list('/subscriptions',{customer:customerRef,status:'all'},100)){
   if(ref(sub.customer)!==customerRef||sub.livemode!==mode)throw fail();
   const items=sub.items?.has_more?await list('/subscription_items',{subscription:sub.id},50):sub.items?.data;
   if(!Array.isArray(items)||items.length>50)throw fail();
   subscriptions.push({id:sub.id,status:known(sub.status==='incomplete_expired'?'expired':sub.status,['incomplete','trialing','active','past_due','paused','canceled','unpaid','expired']),cancelAtPeriodEnd:sub.cancel_at_period_end===true,trialEnd:intOrNull(sub.trial_end),createdAt:sub.created,
    items:items.map((item:any)=>{
     const p=item.price;if(!p||p.livemode!==mode||!p.id)throw fail();
     const lookup=String(p.lookup_key||'').replace(/_(monthly|yearly)$/,'').split('_').filter(Boolean).map((w:string)=>w==='agentsam'?'AgentSam':w.charAt(0).toUpperCase()+w.slice(1)).join(' ');
     return {id:item.id,priceRef:p.id,name:p.nickname||lookup||'Subscription',currency:p.currency,amountMinor:intOrNull(p.unit_amount),interval:known(p.recurring?.interval,['day','week','month','year']),intervalCount:p.recurring?.interval_count??1,quantity:item.quantity??1,periodStart:intOrNull(item.current_period_start??sub.current_period_start),periodEnd:intOrNull(item.current_period_end??sub.current_period_end)};
    })});
  }
  const invoices:BillingInvoice[]=[];
  for(const inv of await list('/invoices',{customer:customerRef},250)){
   if(ref(inv.customer)!==customerRef||inv.livemode!==mode)throw fail();
   const sub=ref(inv.parent?.subscription_details?.subscription??inv.subscription);
   const lines=inv.lines?.has_more?await list('/invoices/'+encodeURIComponent(inv.id)+'/lines',{},250):inv.lines?.data;
   if(!Array.isArray(lines)||lines.length>250)throw fail();
   const normalized:BillingInvoiceLine[]=lines.map((line:any)=>({id:line.id,priceRef:ref(line.pricing?.price_details?.price??line.price),subscriptionRef:ref(line.parent?.subscription_item_details?.subscription??line.subscription)??sub,subscriptionItemRef:ref(line.parent?.subscription_item_details?.subscription_item??line.subscription_item),currency:line.currency,amountMinor:line.amount,quantity:intOrNull(line.quantity),periodStart:intOrNull(line.period?.start),periodEnd:intOrNull(line.period?.end)}));
   invoices.push({id:inv.id,subscriptionRef:sub,status:known(inv.status,['draft','open','paid','void','uncollectible']),currency:inv.currency,totalMinor:inv.total,amountDueMinor:inv.amount_due,amountPaidMinor:inv.amount_paid,amountRemainingMinor:inv.amount_remaining,periodStart:intOrNull(inv.period_start),periodEnd:intOrNull(inv.period_end),createdAt:inv.created,pdfUrl:inv.invoice_pdf??null,hostedUrl:inv.hosted_invoice_url??null,lines:normalized});
  }
  return {subscriptions,invoices};
 }};
}
