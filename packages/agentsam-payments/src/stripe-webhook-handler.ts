import { createCreditLedger, type Database } from './ledger.js';
import { verifyStripeEvent, type StripeEvent } from './webhooks.js';

/**
 * Checkout Sessions that sell credits must set, on the server:
 *   metadata.agentsam_account_id, metadata.agentsam_credit_cents
 *   payment_intent_data.metadata.agentsam_account_id
 */
async function apply(event: StripeEvent, db: Database): Promise<void> {
  // Connected accounts control their own metadata; it can never mint credits.
  if (event.account) return;
  const ledger = createCreditLedger(db);
  const object = event.data.object;
  const paymentId = typeof object.payment_intent === 'string' ? object.payment_intent : null;
  if (!paymentId) return;

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const account = object.metadata?.agentsam_account_id;
    const cents = Number(object.metadata?.agentsam_credit_cents);
    if (object.payment_status !== 'paid' || !account || !Number.isSafeInteger(cents) || cents <= 0) return;
    await ledger.grantPurchase(account, paymentId, cents);
    return;
  }

  if (event.type === 'charge.refunded') {
    // A refund can arrive before its purchase. Fail so Stripe sends it again.
    if (object.metadata?.agentsam_account_id && !(await ledger.purchased(paymentId))) {
      throw new Error('refund_before_purchase');
    }
    if (object.amount_refunded > 0) await ledger.reverseRefund(paymentId, object.amount_refunded, object.amount);
    return;
  }

  if (event.type === 'charge.dispute.created') {
    await ledger.reverseRefund(paymentId, 1, 1);
  }
}

export async function handleStripeWebhook(request: Request, env: { secret: string | undefined; db: Database }): Promise<Response> {
  if (!env.secret) return Response.json({ error: 'webhook_not_configured' }, { status: 503 });
  const raw = await request.text();
  const event = await verifyStripeEvent(raw, request.headers.get('stripe-signature'), env.secret);
  if (!event) return Response.json({ error: 'invalid_signature' }, { status: 400 });

  await env.db
    .prepare("INSERT OR IGNORE INTO agentsam_payment_events (provider, event_id, event_type) VALUES ('stripe', ?, ?)")
    .bind(event.id, event.type)
    .run();
  const seen = await env.db
    .prepare("SELECT processed_at FROM agentsam_payment_events WHERE provider = 'stripe' AND event_id = ?")
    .bind(event.id)
    .first<{ processed_at: number | null }>();
  if (seen?.processed_at) return Response.json({ received: true, duplicate: true });

  try {
    await apply(event, env.db);
  } catch {
    // Left unprocessed on purpose: the next delivery retries it.
    return Response.json({ error: 'processing_failed' }, { status: 500 });
  }
  await env.db
    .prepare("UPDATE agentsam_payment_events SET processed_at = unixepoch() WHERE provider = 'stripe' AND event_id = ?")
    .bind(event.id)
    .run();
  return Response.json({ received: true });
}
