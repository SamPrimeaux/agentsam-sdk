import { checkedText,type PaymentNamespace,type CreditPaymentFact } from '../ledger.js';
import { PaymentError } from '../types.js';
import type { ProcessorMovement,ProcessorReconciliationAdapter,ProcessorMovementKind } from '../reconciliation.js';
export interface StripeReadClient {get(path:string,params?:Record<string,unknown>):Promise<any>}
const invalid=()=>new PaymentError('provider_error','Stripe reconciliation evidence is incomplete or inconsistent.');
const ref=(x:any):string|null=>typeof x==='string'?x:typeof x?.id==='string'?x.id:null;
export function createStripeReconciliationAdapter(api:StripeReadClient,namespace:PaymentNamespace):ProcessorReconciliationAdapter {
 if(namespace.provider!=='stripe') throw invalid();
 const mode=namespace.environment==='live';
 async function movement(raw:any,paymentRef:string,kind:ProcessorMovementKind):Promise<ProcessorMovement|null>{
  if(!raw)return null;
  const object=typeof raw==='string'?await api.get('/balance_transactions/'+encodeURIComponent(raw)):raw;
  if(!object?.id||!Number.isSafeInteger(object.amount)||!Number.isSafeInteger(object.fee)||!Number.isSafeInteger(object.net))throw invalid();
  return {...namespace,movementRef:object.id,paymentRef,kind,currency:object.currency,grossMinor:object.amount,feeMinor:object.fee,netMinor:object.net,occurredAt:object.created};
 }
 async function list(path:string,params:Record<string,unknown>){
  const result:any[]=[];let after:string|undefined;
  for(let page=0;page<10;page++){
   const data=await api.get(path,{...params,limit:100,starting_after:after});
   if(!Array.isArray(data.data))throw invalid();
   result.push(...data.data);
   if(!data.has_more)return result;
   const next=ref(data.data.at(-1));
   if(!next||next===after)throw invalid();after=next;
  }
  throw invalid();
 }
 return {namespace,
  async readPaymentEvidence(paymentRef:string){
   const id=checkedText(paymentRef);
   const account=await api.get('/account');
   if(account.id!==namespace.providerAccountRef)throw invalid();
   const pi=await api.get('/payment_intents/'+encodeURIComponent(id),{expand:['latest_charge.balance_transaction']});
   if(pi.id!==id||pi.livemode!==mode||pi.status!=='succeeded')throw invalid();
   const charge=typeof pi.latest_charge==='string'?await api.get('/charges/'+encodeURIComponent(pi.latest_charge),{expand:['balance_transaction']}):pi.latest_charge;
   if(!charge||ref(charge.payment_intent)!==id||charge.livemode!==mode||charge.captured!==true)throw invalid();
   const out:ProcessorMovement[]=[],facts:CreditPaymentFact[]=[];
   let refundTotal=0;
   const capture=await movement(charge.balance_transaction,id,'capture');if(capture)out.push(capture);
   const refunds=await list('/refunds',{payment_intent:id,expand:['data.balance_transaction']});
   for(const refund of refunds){
    if(ref(refund.payment_intent)!==id)throw invalid();
    if(refund.status!=='succeeded')continue;
    if(!Number.isSafeInteger(refund.amount)||refund.amount<=0||refund.currency!==charge.currency)throw invalid();
    refundTotal+=refund.amount;
    const entry=await movement(refund.balance_transaction,id,'refund');if(entry)out.push(entry);
   }
   if(refundTotal>0){
    if(!Number.isSafeInteger(refundTotal)||!Number.isSafeInteger(charge.amount_captured)||refundTotal>charge.amount_captured)throw invalid();
    facts.push({...namespace,paymentRef:id,eventRef:'reconcile:refund:'+id+':'+refundTotal,kind:'refund_total',amount:{amount:refundTotal,currency:charge.currency}});
   }
   const disputes=await list('/disputes',{payment_intent:id});
   for(const dispute of disputes){
    if(ref(dispute.payment_intent)!==id)throw invalid();
    const kind=dispute.status==='won'?'dispute_won':dispute.status==='lost'?'dispute_lost':['needs_response','under_review'].includes(dispute.status)?'dispute_open':null;
    if(kind)facts.push({...namespace,paymentRef:id,eventRef:'reconcile:dispute:'+dispute.id+':'+kind+':'+dispute.amount,kind,disputeRef:dispute.id,amount:{amount:dispute.amount,currency:dispute.currency}});
    if(!Array.isArray(dispute.balance_transactions))continue;
    for(const raw of dispute.balance_transactions){
     const tx=typeof raw==='string'?await api.get('/balance_transactions/'+encodeURIComponent(raw)):raw;
     if(!Number.isSafeInteger(tx?.amount)||tx.amount===0)throw invalid();
     const entry=await movement(tx,id,tx.amount<0?'dispute_debit':'dispute_credit');if(entry)out.push(entry);
    }
   }
   return {movements:out,facts};
  },
 };
}
