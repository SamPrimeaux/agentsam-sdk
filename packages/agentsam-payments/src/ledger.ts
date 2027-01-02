import { PaymentError, type Money } from './types.js';

export type PaymentEnvironment = 'live' | 'test';
/** Processor account namespace, not a payment method or an AgentSam owner. */
export interface PaymentNamespace { provider: string; providerAccountRef: string; environment: PaymentEnvironment }
export interface PaymentReference extends PaymentNamespace { paymentRef: string }
export interface BoundStatement {
  run(): Promise<{ meta: { changes: number } }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
}
export interface Database {
  prepare(sql: string): { bind(...values: unknown[]): BoundStatement };
  batch?(statements: BoundStatement[]): Promise<Array<{meta:{changes:number}}>>;
}

export const MAX_CREDIT_UNITS = 1_000_000_000;
export function checkedText(value: string, max=250): string {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length>max) throw new PaymentError('invalid_request','Invalid financial reference.');
  return value;
}
export function checkedMinor(value: number, max=MAX_CREDIT_UNITS, allowZero=false): number {
  if (!Number.isSafeInteger(value) || value < (allowZero?0:1) || value>max) throw new PaymentError('invalid_request','Invalid fixed-point integer amount.');
  return value;
}
export function checkedCurrency(value: string): string {
  if (typeof value!=='string'||!/^[A-Za-z]{3}$/.test(value)) throw new PaymentError('invalid_request','Currency must be a three-letter code.');
  return value.toUpperCase();
}
export function checkedNamespace(ns: PaymentNamespace): [string,string,PaymentEnvironment] {
  const provider=checkedText(ns.provider,80), merchant=checkedText(ns.providerAccountRef,200);
  if (ns.environment!=='live'&&ns.environment!=='test') throw new PaymentError('invalid_request','Invalid payment environment.');
  return [provider,merchant,ns.environment];
}
const id = (prefix:string) => prefix+'_'+crypto.randomUUID().replaceAll('-','');
const conflict = () => new PaymentError('invalid_request','Financial idempotency conflict; reconcile the existing record.');
const epoch = () => Math.floor(Date.now()/1000);

export interface CreditPurchaseIntentInput extends PaymentNamespace {
  accountId:string; requestKey:string; packRef:string; price:Money; creditUnits:number;
}
export interface CreditPurchaseIntent {
  id:string; account_id:string; request_key:string; provider:string; provider_account_ref:string; environment:PaymentEnvironment;
  pack_ref:string; currency:string; amount_minor:number; credit_units:number; checkout_ref:string|null; created_at:number;
}
export interface CreditGrantInput extends PaymentReference {
  accountId:string; intentId:string; checkoutRef:string; paid:Money;
}
export type CreditFactKind='refund_total'|'dispute_open'|'dispute_won'|'dispute_lost';
export interface CreditPaymentFact extends PaymentReference {
  eventRef:string; kind:CreditFactKind; disputeRef?:string; amount:Money;
}
export interface CreditBalance {
  account_id:string; environment:PaymentEnvironment; granted_units:number; held_units:number;
  reserved_units:number; settled_units:number; available_units:number; conflict_count:number;
}

export function createCreditLedger(db: Database, options:{environment?:PaymentEnvironment}={}) {
  const environment=options.environment??'live';
  if(environment!=='live'&&environment!=='test') throw new PaymentError('invalid_request','Invalid credit environment.');
  const ns=(value:PaymentNamespace)=>{
    const tuple=checkedNamespace(value);
    if(tuple[2]!==environment) throw new PaymentError('invalid_request','Cross-environment credit operation.');
    return tuple;
  };
  const intentById=(accountId:string,intentId:string)=>db.prepare('SELECT * FROM agentsam_credit_purchase_intents WHERE account_id=? AND id=? AND environment=?')
    .bind(checkedText(accountId,128),checkedText(intentId),environment).first<CreditPurchaseIntent>();
  const position=async(accountId:string):Promise<CreditBalance>=>{
    const row=await db.prepare('SELECT * FROM agentsam_credit_account_balances WHERE account_id=? AND environment=?')
      .bind(checkedText(accountId,128),environment).first<CreditBalance>();
    if(!row) throw new PaymentError('not_found','Credit account not found.');
    for(const [key,value] of Object.entries(row)) if(key.endsWith('_units')||key==='conflict_count') {
      if(!Number.isSafeInteger(value)) throw new PaymentError('provider_error','Credit balance exceeds safe integer range.');
    }
    return row;
  };
  const purchased=(ref:PaymentReference)=>db.prepare('SELECT * FROM agentsam_credit_grants WHERE provider=? AND provider_account_ref=? AND environment=? AND payment_ref=?')
    .bind(...ns(ref),checkedText(ref.paymentRef)).first<{id:string;account_id:string;intent_id:string;checkout_ref:string;currency:string;paid_minor:number;credit_units:number}>();

  return {
    position,
    balance:async(accountId:string)=>(await position(accountId)).available_units,
    purchased,
    intent: intentById,

    async createPurchaseIntent(input:CreditPurchaseIntentInput):Promise<CreditPurchaseIntent>{
      const namespace=ns(input), account=checkedText(input.accountId,128), key=checkedText(input.requestKey,200);
      const pack=checkedText(input.packRef,120), currency=checkedCurrency(input.price.currency);
      const amount=checkedMinor(input.price.amount), units=checkedMinor(input.creditUnits);
      await db.prepare(`INSERT INTO agentsam_credit_purchase_intents
        (id,account_id,request_key,provider,provider_account_ref,environment,pack_ref,currency,amount_minor,credit_units)
        VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,environment,request_key) DO NOTHING`)
        .bind(id('cpi'),account,key,...namespace,pack,currency,amount,units).run();
      const row=await db.prepare('SELECT * FROM agentsam_credit_purchase_intents WHERE account_id=? AND environment=? AND request_key=?')
        .bind(account,environment,key).first<CreditPurchaseIntent>();
      if(!row || row.provider!==namespace[0] || row.provider_account_ref!==namespace[1] || row.environment!==environment
        || row.pack_ref!==pack || row.currency!==currency || row.amount_minor!==amount || row.credit_units!==units) throw conflict();
      return row;
    },

    async bindCheckout(accountId:string,intentId:string,checkoutRef:string):Promise<void>{
      const ref=checkedText(checkoutRef);
      await db.prepare('UPDATE agentsam_credit_purchase_intents SET checkout_ref=? WHERE account_id=? AND id=? AND environment=? AND checkout_ref IS NULL')
        .bind(ref,checkedText(accountId,128),checkedText(intentId),environment).run();
      const row=await intentById(accountId,intentId);
      if(!row || row.checkout_ref!==ref) throw conflict();
    },

    /** Only a durable, matching purchase intent can mint entitlements. */
    async grantPurchase(input:CreditGrantInput):Promise<boolean>{
      const namespace=ns(input), account=checkedText(input.accountId,128), intentId=checkedText(input.intentId);
      const checkout=checkedText(input.checkoutRef), payment=checkedText(input.paymentRef);
      const intent=await intentById(account,intentId);
      const amount=checkedMinor(input.paid.amount), currency=checkedCurrency(input.paid.currency);
      if(!intent || intent.provider!==namespace[0] || intent.provider_account_ref!==namespace[1] ||
         intent.currency!==currency || intent.amount_minor!==amount || intent.checkout_ref!==checkout) throw conflict();
      const result=await db.prepare(`INSERT INTO agentsam_credit_grants
         (id,account_id,intent_id,provider,provider_account_ref,environment,payment_ref,checkout_ref,currency,paid_minor,credit_units)
         VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`)
        .bind(id('cgr'),account,intentId,...namespace,payment,checkout,currency,amount,intent.credit_units).run();
      const row=await purchased(input);
      if(!row || row.account_id!==account || row.intent_id!==intentId || row.checkout_ref!==checkout || row.currency!==currency ||
         row.paid_minor!==amount || row.credit_units!==intent.credit_units) throw conflict();
      return result.meta.changes===1;
    },

    /** Persist provider evidence even when the related purchase is not yet known. */
    async recordPaymentFact(input:CreditPaymentFact):Promise<boolean>{
      const namespace=ns(input), event=checkedText(input.eventRef), payment=checkedText(input.paymentRef);
      const kind=input.kind;
      if(!['refund_total','dispute_open','dispute_won','dispute_lost'].includes(kind)) throw conflict();
      const dispute=kind==='refund_total'?null:checkedText(input.disputeRef||'');
      const amount=checkedMinor(input.amount.amount,MAX_CREDIT_UNITS,kind==='refund_total');
      const currency=checkedCurrency(input.amount.currency);
      const result=await db.prepare(`INSERT INTO agentsam_credit_payment_facts
        (provider,provider_account_ref,environment,event_ref,payment_ref,kind,dispute_ref,currency,amount_minor)
        VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(provider,provider_account_ref,environment,event_ref) DO NOTHING`)
        .bind(...namespace,event,payment,kind,dispute,currency,amount).run();
      const existing=await db.prepare('SELECT payment_ref,kind,dispute_ref,currency,amount_minor FROM agentsam_credit_payment_facts WHERE provider=? AND provider_account_ref=? AND environment=? AND event_ref=?')
        .bind(...namespace,event).first<{payment_ref:string;kind:string;dispute_ref:string|null;currency:string;amount_minor:number}>();
      if(!existing||existing.payment_ref!==payment||existing.kind!==kind||existing.dispute_ref!==dispute||existing.currency!==currency||existing.amount_minor!==amount) throw conflict();
      return result.meta.changes===1;
    },

    /** Atomically reserve available service units. References belong to the account and environment. */
    async spend(accountId:string,ref:string,units:number,reviewAfter=epoch()+900):Promise<'spent'|'duplicate'|'insufficient'>{
      const account=checkedText(accountId,128), key=checkedText(ref), amount=checkedMinor(units);
      if(!Number.isSafeInteger(reviewAfter)||reviewAfter<=epoch()) throw conflict();
      const prior=await db.prepare('SELECT reserved_units FROM agentsam_credit_reservations WHERE account_id=? AND environment=? AND ref=?')
        .bind(account,environment,key).first<{reserved_units:number}>();
      if(prior){if(prior.reserved_units!==amount) throw conflict();return 'duplicate';}
      const result=await db.prepare(`INSERT INTO agentsam_credit_reservations(account_id,environment,ref,reserved_units,review_after)
        SELECT ?1,?2,?3,?4,?5 WHERE EXISTS(SELECT 1 FROM agentsam_credit_account_balances
        WHERE account_id=?1 AND environment=?2 AND available_units>=?4 AND conflict_count=0)
        AND NOT EXISTS(SELECT 1 FROM agentsam_credit_reservations WHERE account_id=?1 AND environment=?2 AND ref=?3)
        ON CONFLICT(account_id,environment,ref) DO NOTHING`)
        .bind(account,environment,key,amount,reviewAfter).run();
      if(result.meta.changes===1) return 'spent';
      const existing=await db.prepare('SELECT reserved_units FROM agentsam_credit_reservations WHERE account_id=? AND environment=? AND ref=?')
        .bind(account,environment,key).first<{reserved_units:number}>();
      if(existing){if(existing.reserved_units!==amount) throw conflict();return 'duplicate';}
      return 'insufficient';
    },

    /** Exact settlement, including zero and full reservation. No expiry-based release. */
    async settle(accountId:string,ref:string,units:number):Promise<boolean>{
      const account=checkedText(accountId,128), key=checkedText(ref), amount=checkedMinor(units,MAX_CREDIT_UNITS,true);
      const result=await db.prepare(`INSERT INTO agentsam_credit_settlements(account_id,environment,ref,used_units)
        VALUES(?,?,?,?) ON CONFLICT(account_id,environment,ref) DO NOTHING`)
        .bind(account,environment,key,amount).run();
      const row=await db.prepare('SELECT used_units FROM agentsam_credit_settlements WHERE account_id=? AND environment=? AND ref=?')
        .bind(account,environment,key).first<{used_units:number}>();
      if(!row||row.used_units!==amount) throw conflict();
      return result.meta.changes===1;
    },
  };
}
