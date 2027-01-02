import { createCreditLedger, type Database, type PaymentNamespace } from './ledger.js';
import { createBillingStore } from './billing.js';
import { recordProcessorPayoutFact } from './reconciliation.js';
import { verifyStripeEvent, type StripeEvent } from './webhooks.js';

/**
 * Checkout Sessions that sell credits must set, on the server:
 *   metadata.agentsam_account_id, metadata.agentsam_credit_intent_id
 *   payment_intent_data.metadata.agentsam_account_id
 */
/** Events this handler acts on; subscribe the Stripe webhook endpoint to exactly these. */
export const STRIPE_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.closed',
  'payout.created',
  'payout.updated',
  'payout.paid',
  'payout.failed',
  'payout.canceled',
  'customer.subscription.created','customer.subscription.updated','customer.subscription.deleted',
  'customer.subscription.paused','customer.subscription.resumed',
  'invoice.created','invoice.finalized','invoice.updated','invoice.paid','invoice.payment_failed','invoice.voided','invoice.marked_uncollectible',
] as const;

type Outcome = 'processed' | 'ignored';

async function apply(event: StripeEvent, db: Database, namespace: PaymentNamespace): Promise<Outcome> {
  if(event.account) return 'ignored';
  if(typeof event.livemode !== 'boolean' || event.livemode !== (namespace.environment==='live')) throw new Error('payment_environment_mismatch');
  const ledger=createCreditLedger(db,{environment:namespace.environment});
  const object=event.data.object;
  if(event.type.startsWith('payout.') && STRIPE_WEBHOOK_EVENTS.includes(event.type as typeof STRIPE_WEBHOOK_EVENTS[number])){
    await recordProcessorPayoutFact(db,{...namespace,eventRef:event.id,payoutRef:object.id,currency:object.currency,amountMinor:object.amount,status:object.status,occurredAt:event.created??0});
    return 'processed';
  }
  if((event.type.startsWith('customer.subscription.')||event.type.startsWith('invoice.'))&&STRIPE_WEBHOOK_EVENTS.includes(event.type as typeof STRIPE_WEBHOOK_EVENTS[number])){
    const customer=typeof object.customer==='string'?object.customer:null;
    if(!customer)return 'ignored';
    await createBillingStore(db).enqueueCustomer(namespace,customer);
    return 'processed';
  }
  if(event.type.startsWith('checkout.session.') && object.mode==='subscription'){
    if(typeof object.customer==='string')await createBillingStore(db).enqueueCustomer(namespace,object.customer);
    return 'processed';
  }
  const paymentRef=typeof object.payment_intent==='string'?object.payment_intent:null;
  if(event.type==='checkout.session.completed'||event.type==='checkout.session.async_payment_succeeded'){
    const intentId=object.metadata?.agentsam_credit_intent_id;
    if(object.payment_status!=='paid') return 'ignored';
    if(!intentId){
      if(object.metadata?.agentsam_credit_cents) throw new Error('legacy_checkout_requires_reconciliation');
      return 'ignored';
    }
    const accountId=object.metadata?.agentsam_account_id;
    if(!paymentRef||object.mode!=='payment'||object.client_reference_id!==accountId) throw new Error('purchase_evidence_invalid');
    await ledger.grantPurchase({...namespace,accountId,intentId,checkoutRef:object.id,paymentRef,
      paid:{amount:object.amount_total,currency:object.currency}});
    return 'processed';
  }
  if(!paymentRef) return 'ignored';
  const base={...namespace,paymentRef,eventRef:event.id};
  if(event.type==='charge.refunded'){
    await ledger.recordPaymentFact({...base,kind:'refund_total',amount:{amount:object.amount_refunded,currency:object.currency}});
    return 'processed';
  }
  if(event.type==='charge.dispute.created'||event.type==='charge.dispute.closed'){
    const kind=event.type==='charge.dispute.created'?'dispute_open':object.status==='won'?'dispute_won':object.status==='lost'?'dispute_lost':null;
    if(!kind) return 'ignored';
    await ledger.recordPaymentFact({...base,kind,disputeRef:object.id,amount:{amount:object.amount,currency:object.currency}});
    return 'processed';
  }
  return 'ignored';
}

export async function handleStripeWebhook(request: Request, env: { secret: string | undefined; db: Database; namespace?: PaymentNamespace }): Promise<Response> {
  if (!env.secret || !env.namespace || env.namespace.provider!=='stripe') return Response.json({ error: 'webhook_not_configured' }, { status: 503 });
  if (request.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405 });
  const raw = await request.text();
  const event = await verifyStripeEvent(raw, request.headers.get('stripe-signature'), env.secret);
  if (!event) return Response.json({ error: 'invalid_signature' }, { status: 400 });

  // Identifiers only: the payload carries customer details that have no reason to be kept.
  const object = event.data.object;
  const account = null;
  const dedupe = JSON.stringify([env.namespace.providerAccountRef,env.namespace.environment,event.account??null,event.id]);
  await env.db
    .prepare(
      `INSERT OR IGNORE INTO agentsam_webhook_events
         (account_id, provider, event_type, provider_event_id, provider_object_id, dedupe_key, signature_valid)
       VALUES (?, 'stripe', ?, ?, ?, ?, 1)`,
    )
    .bind(account, event.type, event.id, typeof object.id === 'string' ? object.id : null, dedupe)
    .run();
  const seen = await env.db
    .prepare("SELECT status FROM agentsam_webhook_events WHERE provider = 'stripe' AND dedupe_key = ?")
    .bind(dedupe)
    .first<{ status: string }>();
  if (seen?.status === 'processed' || seen?.status === 'ignored') return Response.json({ received: true, duplicate: true });

  const mark = (status: string, error: string | null) =>
    env.db
      .prepare(
        `UPDATE agentsam_webhook_events
            SET status = ?, error_code = ?, processed_at_unix = unixepoch(),
                attempt_count = attempt_count + (CASE WHEN status = 'failed' THEN 1 ELSE 0 END)
          WHERE provider = 'stripe' AND dedupe_key = ?`,
      )
      .bind(status, error, dedupe)
      .run();

  let outcome: Outcome;
  try {
    outcome = await apply(event, env.db, env.namespace);
  } catch {
    // Marked failed, not done: the next delivery retries it.
    await mark('failed', 'processing_failed');
    return Response.json({ error: 'processing_failed' }, { status: 500 });
  }
  await mark(outcome, null);
  return Response.json({ received: true });
}
