import { checkedCurrency,checkedNamespace,checkedText,createCreditLedger,type CreditPaymentFact,type Database,type PaymentNamespace,type PaymentReference } from './ledger.js';
import { PaymentError } from './types.js';
export type ProcessorMovementKind='capture'|'refund'|'dispute_debit'|'dispute_credit'|'payout'|'adjustment';
export interface ProcessorMovement extends PaymentNamespace {
 movementRef:string; paymentRef?:string; kind:ProcessorMovementKind; currency:string;
 grossMinor:number; feeMinor:number; netMinor:number; occurredAt:number;
}
export interface PaymentReconciliation {
 grant_id:string; account_id:string; currency:string; capture_minor:number; refund_minor:number;
 settled_capture_minor:number; settled_refund_minor:number; fee_minor:number; net_minor:number; status:'pending'|'matched'|'review';
}
const invalid=()=>new PaymentError('invalid_request','Invalid or conflicting processor evidence.');
const signed=(n:number)=>{if(!Number.isSafeInteger(n)||Math.abs(n)>1_000_000_000_000)throw invalid();return n};
export function createPaymentReconciliation(db:Database){
 return {
  async recordMovement(input:ProcessorMovement):Promise<boolean>{
   const ns=checkedNamespace(input),ref=checkedText(input.movementRef),payment=input.paymentRef==null?null:checkedText(input.paymentRef);
   const currency=checkedCurrency(input.currency),gross=signed(input.grossMinor),fee=signed(input.feeMinor),net=signed(input.netMinor);
   if(gross-fee!==net||!Number.isSafeInteger(input.occurredAt)||input.occurredAt<=0||
    !['capture','refund','dispute_debit','dispute_credit','payout','adjustment'].includes(input.kind)||
    (input.kind==='capture'&&(!payment||gross<=0))||(input.kind==='refund'&&(!payment||gross>=0)))throw invalid();
   const result=await db.prepare('INSERT INTO financial_provider_movements(provider,provider_account_ref,environment,movement_ref,payment_ref,kind,currency,gross_minor,fee_minor,net_minor,occurred_at) VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(provider,provider_account_ref,environment,movement_ref) DO NOTHING')
    .bind(...ns,ref,payment,input.kind,currency,gross,fee,net,input.occurredAt).run();
   const row=await db.prepare('SELECT payment_ref,kind,currency,gross_minor,fee_minor,net_minor,occurred_at FROM financial_provider_movements WHERE provider=? AND provider_account_ref=? AND environment=? AND movement_ref=?')
    .bind(...ns,ref).first<Record<string,unknown>>();
   if(!row||row.payment_ref!==payment||row.kind!==input.kind||row.currency!==currency||row.gross_minor!==gross||row.fee_minor!==fee||row.net_minor!==net||row.occurred_at!==input.occurredAt)throw invalid();
   return result.meta.changes===1;
  },
  async position(accountId:string,ref:PaymentReference):Promise<PaymentReconciliation|null>{
   return db.prepare('SELECT * FROM financial_payment_reconciliation WHERE account_id=? AND provider=? AND provider_account_ref=? AND environment=? AND payment_ref=?')
    .bind(checkedText(accountId,128),...checkedNamespace(ref),checkedText(ref.paymentRef)).first<PaymentReconciliation>();
  },
  /** Every recognition and journal entry commits atomically. Overlapping or excess
   * evidence is retained for review, never forced into a matching balance. */
  async recognize(ref:PaymentReference):Promise<number>{
   const ns=checkedNamespace(ref),payment=checkedText(ref.paymentRef);
   const result=await db.prepare(`INSERT INTO financial_settlement_recognitions(movement_id,grant_id)
    SELECT m.id,g.id FROM financial_provider_movements m JOIN agentsam_credit_grants g USING(provider,provider_account_ref,environment,payment_ref,currency)
    WHERE m.provider=? AND m.provider_account_ref=? AND m.environment=? AND m.payment_ref=? AND m.kind IN ('capture','refund')
    AND NOT EXISTS(SELECT 1 FROM financial_settlement_recognitions r WHERE r.movement_id=m.id)
    AND (SELECT SUM(abs(m2.gross_minor)) FROM financial_provider_movements m2 WHERE m2.provider=m.provider AND m2.provider_account_ref=m.provider_account_ref AND m2.environment=m.environment AND m2.payment_ref=m.payment_ref AND m2.currency=m.currency AND m2.kind=m.kind)
    <=COALESCE((SELECT SUM(t.amount_minor) FROM financial_payment_transactions t WHERE t.grant_id=g.id AND t.kind=m.kind),0)
    ORDER BY m.occurred_at,m.id`).bind(...ns,payment).run();
   return result.meta.changes;
  },
 };
}
export interface ProcessorReconciliationAdapter {
 readonly namespace:PaymentNamespace;
 readPaymentEvidence(paymentRef:string):Promise<{movements:ProcessorMovement[];facts:CreditPaymentFact[]}>;
}
export async function reconcileProviderPayment(db:Database,adapter:ProcessorReconciliationAdapter,paymentRef:string){
 const core=createPaymentReconciliation(db),ns=checkedNamespace(adapter.namespace),ref=checkedText(paymentRef);
 const {movements,facts}=await adapter.readPaymentEvidence(ref);
 const ledger=createCreditLedger(db,{environment:adapter.namespace.environment});
 for(const evidence of [...facts,...movements])if(JSON.stringify(checkedNamespace(evidence))!==JSON.stringify(ns)||evidence.paymentRef!==ref)throw invalid();
 for(const fact of facts){
  await ledger.recordPaymentFact(fact);
 }
 for(const movement of movements){
  await core.recordMovement(movement);
 }
 return core.recognize({...adapter.namespace,paymentRef:ref});
}


export interface ProcessorPayoutFact extends PaymentNamespace {
 eventRef:string;payoutRef:string;currency:string;amountMinor:number;
 status:'pending'|'in_transit'|'paid'|'failed'|'canceled';occurredAt:number;
}
/** Observed processor payout state; no claim that a bank transfer arrived. */
export async function recordProcessorPayoutFact(db:Database,input:ProcessorPayoutFact):Promise<boolean>{
 const ns=checkedNamespace(input),event=checkedText(input.eventRef),payout=checkedText(input.payoutRef),currency=checkedCurrency(input.currency),amount=signed(input.amountMinor);
 if(amount<=0||!Number.isSafeInteger(input.occurredAt)||input.occurredAt<=0||!['pending','in_transit','paid','failed','canceled'].includes(input.status))throw invalid();
 const result=await db.prepare('INSERT INTO financial_provider_payout_facts(provider,provider_account_ref,environment,event_ref,payout_ref,currency,amount_minor,status,occurred_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(provider,provider_account_ref,environment,event_ref) DO NOTHING')
 .bind(...ns,event,payout,currency,amount,input.status,input.occurredAt).run();
 const row=await db.prepare('SELECT payout_ref,currency,amount_minor,status,occurred_at FROM financial_provider_payout_facts WHERE provider=? AND provider_account_ref=? AND environment=? AND event_ref=?')
 .bind(...ns,event).first<Record<string,unknown>>();
 if(!row||row.payout_ref!==payout||row.currency!==currency||row.amount_minor!==amount||row.status!==input.status||row.occurred_at!==input.occurredAt)throw invalid();
 return result.meta.changes===1;
}
