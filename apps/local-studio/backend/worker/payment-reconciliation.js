// Existing scheduled host owns the bounded reconciliation drain. No new provider queue/binding.
import { stripePaymentNamespace } from './payments-routes.js';
import { createStripeApi } from './stripe-rest.js';
export async function drainPaymentReconciliation(env,payments,{fetchImpl=fetch,limit=2}={}){
 const namespace=stripePaymentNamespace(env);
 if(!env.DB||!namespace)return {processed:0};
 const db=env.DB;
 const adapter=payments.createStripeReconciliationAdapter(createStripeApi(env.STRIPE_SECRET_KEY,fetchImpl),namespace);
 let processed=0;
 for(let i=0;i<Math.min(3,limit);i++){
  const row=await db.prepare(`SELECT q.grant_id,q.revision,q.attempts,g.payment_ref,g.account_id
   FROM financial_reconciliation_queue q JOIN agentsam_credit_grants g ON g.id=q.grant_id
   WHERE g.provider=? AND g.provider_account_ref=? AND g.environment=? AND q.due_at<=unixepoch()
   AND (q.lease_until IS NULL OR q.lease_until<=unixepoch()) ORDER BY q.due_at,q.grant_id LIMIT 1`)
   .bind(namespace.provider,namespace.providerAccountRef,namespace.environment).first();
  if(!row)break;
  const lease=crypto.randomUUID();
  const claimed=await db.prepare(`UPDATE financial_reconciliation_queue SET lease_token=?,lease_until=unixepoch()+120
    WHERE grant_id=? AND revision=? AND due_at<=unixepoch() AND (lease_until IS NULL OR lease_until<=unixepoch())`).bind(lease,row.grant_id,row.revision).run();
  if(claimed.meta.changes!==1)continue;
  let error=null,delay=86400;
  try{
   await payments.reconcileProviderPayment(db,adapter,row.payment_ref);
   const position=await payments.createPaymentReconciliation(db).position(row.account_id,{...namespace,paymentRef:row.payment_ref});
   delay=position?.status==='matched'?86400:Math.min(3600,60*2**Math.min(row.attempts,6));
   processed++;
  }catch{
   error='provider_reconciliation_failed';
   delay=Math.min(3600,60*2**Math.min(row.attempts,6));
  }
  await db.prepare(`UPDATE financial_reconciliation_queue SET lease_token=NULL,lease_until=NULL,
    due_at=CASE WHEN revision=? THEN unixepoch()+? ELSE due_at END,
    attempts=CASE WHEN revision=? THEN attempts+1 ELSE attempts END,
    last_error=CASE WHEN revision=? THEN ? ELSE last_error END WHERE grant_id=? AND lease_token=?`)
   .bind(row.revision,delay,row.revision,row.revision,error,row.grant_id,lease).run();
 }
 return {processed};
}
