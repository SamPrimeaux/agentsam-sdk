// Shared cron binding; bounded read-only processor syncs, never creates charges.
import { stripePaymentNamespace } from './payments-routes.js';
import { createStripeApi } from './stripe-rest.js';
export async function drainBillingRefresh(env,payments,{fetchImpl=fetch,limit=2}={}){
 const ns=stripePaymentNamespace(env);if(!env.DB||!ns)return {processed:0};
 const db=env.DB,store=payments.createBillingStore(db),adapter=payments.createStripeBillingAdapter(createStripeApi(env.STRIPE_SECRET_KEY,fetchImpl),ns);
 let processed=0;
 for(let i=0;i<Math.min(limit,3);i++){
  const row=await db.prepare(`SELECT q.customer_id,q.revision,q.attempts,c.account_id FROM financial_billing_refresh_queue q JOIN financial_billing_customer_links c ON c.id=q.customer_id
    WHERE c.provider=? AND c.provider_account_ref=? AND c.environment=? AND q.due_at<=unixepoch() AND (q.lease_until IS NULL OR q.lease_until<=unixepoch()) ORDER BY q.due_at,q.customer_id LIMIT 1`).bind(ns.provider,ns.providerAccountRef,ns.environment).first();
  if(!row)break;
  const lease=crypto.randomUUID();
  const claimed=await db.prepare("UPDATE financial_billing_refresh_queue SET lease_token=?,lease_until=unixepoch()+120 WHERE customer_id=? AND revision=? AND (lease_until IS NULL OR lease_until<=unixepoch())").bind(lease,row.customer_id,row.revision).run();
  if(claimed.meta.changes!==1)continue;
  let error=null,delay=600;
  try{await store.refresh(row.account_id,adapter);const current=await store.current(row.account_id,ns);if(!current?.subscriptions.some(s=>!["canceled","expired"].includes(s.status)))delay=3600;processed++}catch{error='billing_refresh_failed';delay=Math.min(3600,60*2**Math.min(row.attempts,6))}
  await db.prepare(`UPDATE financial_billing_refresh_queue SET lease_token=NULL,lease_until=NULL,due_at=CASE WHEN revision=? THEN unixepoch()+? ELSE due_at END,
   attempts=CASE WHEN revision=? THEN CASE WHEN ? IS NULL THEN 0 ELSE attempts+1 END ELSE attempts END,last_error=CASE WHEN revision=? THEN ? ELSE last_error END WHERE customer_id=? AND lease_token=?`)
   .bind(row.revision,delay,row.revision,error,row.revision,error,row.customer_id,lease).run();
 }
 return {processed};
}
