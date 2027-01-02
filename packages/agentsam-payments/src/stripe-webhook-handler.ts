import { createCreditLedger, type Database } from './ledger.js';
import { verifyStripeEvent, type StripeEvent } from './webhooks.js';

/**
 * Checkout Sessions that sell credits must set, on the server:
 *   metadata.agentsam_account_id, metadata.agentsam_credit_cents
 *   payment_intent_data.metadata.agentsam_account_id
 */
/** Events this handler acts on; subscribe the Stripe webhook endpoint to exactly these. */
export const STRIPE_CREDIT_WEBHOOK_EVENTS = [
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
  'charge.refunded',
  'charge.dispute.created',
  'charge.dispute.closed',
] as const;
export const STRIPE_WEBHOOK_EVENTS = [
  ...STRIPE_CREDIT_WEBHOOK_EVENTS,
  'customer.subscription.created',
  'customer.subscription.updated',
  'customer.subscription.deleted',
  'customer.subscription.paused',
  'customer.subscription.resumed',
  'invoice.paid',
  'invoice.payment_failed',
  'invoice.payment_action_required',
  'radar.early_fraud_warning.created',
] as const;

type Outcome = 'processed' | 'ignored';

async function apply(event: StripeEvent, db: Database): Promise<Outcome> {
  // Connected accounts control their own metadata; it can never mint credits.
  if (event.account) return 'ignored';
  const ledger = createCreditLedger(db);
  const object = event.data.object;
  const paymentId = typeof object.payment_intent === 'string' ? object.payment_intent : null;
  if (!paymentId) return 'ignored';

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    const account = object.metadata?.agentsam_account_id;
    const cents = Number(object.metadata?.agentsam_credit_cents);
    if (object.payment_status !== 'paid' || !account || !Number.isSafeInteger(cents) || cents <= 0) return 'ignored';
    // Metadata says what was meant to be sold; only the amount paid (before tax) can grant it.
    if (object.currency !== 'usd' || object.amount_subtotal !== cents) return 'ignored';
    await ledger.grantPurchase(account, paymentId, cents);
    return 'processed';
  }

  if (event.type === 'charge.refunded') {
    // A refund can arrive before its purchase. Fail so Stripe sends it again.
    if (object.metadata?.agentsam_account_id && !(await ledger.purchased(paymentId))) {
      throw new Error('refund_before_purchase');
    }
    if (object.amount_refunded > 0) await ledger.reverseRefund(paymentId, object.amount_refunded, object.amount);
    return 'processed';
  }

  if (event.type === 'charge.dispute.created') {
    await ledger.reverseDispute(paymentId, object.id);
    return 'processed';
  }

  if (event.type === 'charge.dispute.closed' && object.status === 'won') {
    await ledger.restoreDispute(object.id);
    return 'processed';
  }
  return 'ignored';
}

type SigningCandidate = { secret: string; livemode?: boolean | null; onVerified?: (event: StripeEvent) => Promise<void> };

export async function handleStripeWebhook(request: Request, env: { secret?: string; candidates?: SigningCandidate[]; db: Database; reconcileSubscription?: (event: StripeEvent) => Promise<boolean> }): Promise<Response> {
  const candidates = env.candidates ?? (env.secret ? [{ secret: env.secret }] : []);
  if (!candidates.length) return Response.json({ error: 'webhook_not_configured' }, { status: 503 });
  if (request.method !== 'POST') return Response.json({ error: 'method_not_allowed' }, { status: 405 });
  const raw = await request.text();
  let event: StripeEvent | null = null;
  let matched: SigningCandidate | undefined;
  for (const candidate of candidates) {
    const verified = await verifyStripeEvent(raw, request.headers.get('stripe-signature'), candidate.secret);
    if (verified && (candidate.livemode == null || verified.livemode === candidate.livemode)) {
      event = verified;
      matched = candidate;
      break;
    }
  }
  if (!event) return Response.json({ error: 'invalid_signature' }, { status: 400 });
  const prove = async () => {
    if (matched?.onVerified && !event!.account && STRIPE_WEBHOOK_EVENTS.some(type => type === event!.type)) {
      await matched.onVerified(event!);
    }
  };

  // Identifiers only: the payload carries customer details that have no reason to be kept.
  const object = event.data.object;
  const account = !event.account && typeof object.metadata?.agentsam_account_id === 'string' ? object.metadata.agentsam_account_id : null;
  await env.db
    .prepare(
      `INSERT OR IGNORE INTO agentsam_webhook_events
         (account_id, provider, event_type, provider_event_id, provider_object_id, dedupe_key, signature_valid)
       VALUES (?, 'stripe', ?, ?, ?, ?, 1)`,
    )
    .bind(account, event.type, event.id, typeof object.id === 'string' ? object.id : null, event.id)
    .run();
  const seen = await env.db
    .prepare("SELECT status FROM agentsam_webhook_events WHERE provider = 'stripe' AND dedupe_key = ?")
    .bind(event.id)
    .first<{ status: string }>();
  if (seen?.status === 'processed' || seen?.status === 'ignored') {
    await prove();
    return Response.json({ received: true, duplicate: true });
  }

  const mark = (status: string, error: string | null) =>
    env.db
      .prepare(
        `UPDATE agentsam_webhook_events
            SET status = ?, error_code = ?, processed_at_unix = unixepoch(),
                attempt_count = attempt_count + (CASE WHEN status = 'failed' THEN 1 ELSE 0 END)
          WHERE provider = 'stripe' AND dedupe_key = ?`,
      )
      .bind(status, error, event.id)
      .run();

  let outcome: Outcome;
  try {
    outcome = !event.account && await env.reconcileSubscription?.(event) ? 'processed' : await apply(event, env.db);
  } catch {
    // Marked failed, not done: the next delivery retries it.
    await mark('failed', 'processing_failed');
    return Response.json({ error: 'processing_failed' }, { status: 500 });
  }
  await mark(outcome, null);
  await prove();
  return Response.json({ received: true });
}
