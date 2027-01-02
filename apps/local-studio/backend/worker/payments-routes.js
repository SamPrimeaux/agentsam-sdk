/**
 * Billing and prepaid AI credits for the signed-in account, plus the Stripe
 * webhook that grants them.
 *
 * Money rules: prices are read from Stripe by lookup key and checked here, the
 * browser only names a pack, and credits are granted by the signed webhook,
 * never by the return URL.
 *
 * `payments` is @inneranimalmedia/agentsam-payments, passed in by the host.
 */
import { createStripe, stripeFailure } from './stripe-client.js';
import { createLinkCode } from './stripe-app-link.js';
import { billingWebhookCandidates, billingWebhookReady, billingStripeAccountMatches } from './stripe-billing-operations.js';
import { handleSubscriptionBilling, merchantCustomer, subscriptionConfig, reconcileSubscriptionEvent } from './subscription-billing.js';

export const CREDIT_UNIT_CENTS = 4;
export const CREDIT_PACKS = Object.freeze([
  { id: 'topup-8', lookupKey: 'agentsam_api_credits_200', amountCents: 800 },
  { id: 'topup-20', lookupKey: 'agentsam_api_credits_500', amountCents: 2000 },
  { id: 'topup-40', lookupKey: 'agentsam_api_credits_1000', amountCents: 4000 },
  { id: 'topup-80', lookupKey: 'agentsam_api_credits_2000', amountCents: 8000 },
]);

const ACCOUNT_ID = /^[A-Za-z0-9_-]{3,128}$/;

const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });

async function findCustomer(stripe, accountId, env) {
  const linked = await merchantCustomer(stripe, env, accountId);
  if (linked !== undefined) return linked;
  const found = await stripe.customers.search({ query: `metadata['agentsam_account_id']:'${accountId}'`, limit: 1 });
  return found.data?.[0]?.id || null;
}

async function ensureCustomer(stripe, env, accountId) {
  const linked = await merchantCustomer(stripe, env, accountId, true);
  if (linked !== undefined) return linked;
  const existing = await findCustomer(stripe, accountId, env);
  if (existing) return existing;
  const account = await env.DB.prepare('SELECT email, display_name FROM accounts WHERE id=? LIMIT 1').bind(accountId).first();
  const created = await stripe.customers.create({
    email: account?.email || undefined,
    name: account?.display_name || undefined,
    metadata: { agentsam_account_id: accountId },
  }, { idempotencyKey: `agentsam-customer-${accountId}` });
  return created.id;
}

const planName = price => price?.nickname
  || String(price?.lookup_key || '').replace(/_(monthly|yearly)$/, '').split('_').filter(Boolean)
    .map(word => (word === 'agentsam' ? 'AgentSam' : word[0].toUpperCase() + word.slice(1))).join(' ')
  || 'Subscription';

async function subscriptions(stripe, customer) {
  if (!customer) return [];
  const list = await stripe.subscriptions.list({ customer, status: 'all', limit: 10 });
  return (list.data || []).filter(row => row.status !== 'incomplete_expired').map(row => {
    const item = row.items?.data?.[0];
    const price = item?.price;
    return {
      plan_id: price?.lookup_key || price?.id || '',
      plan_display_name: planName(price),
      status: row.status,
      amount_cents: price?.unit_amount ?? null,
      currency: price?.currency ?? null,
      billing_period: price?.recurring?.interval ?? null,
      current_period_end: item?.current_period_end ?? row.current_period_end ?? null,
      // Live subscriptions sort above cancelled ones in the settings panel.
      updated_at: (row.status === 'canceled' ? 0 : 1e10) + (row.created || 0),
    };
  });
}

async function invoices(stripe, customer) {
  if (!customer) return [];
  const list = await stripe.invoices.list({ customer, limit: 24 });
  return (list.data || []).filter(row => row.status !== 'draft').map(row => ({
    id: row.id, status: row.status, amount_paid: row.amount_paid, amount_due: row.amount_due, currency: row.currency,
    period_start: row.period_start, period_end: row.period_end,
    invoice_pdf: row.invoice_pdf, hosted_invoice_url: row.hosted_invoice_url,
  }));
}

async function creditCheckout(stripe, env, accountId, origin, packId) {
  const pack = CREDIT_PACKS.find(item => item.id === packId);
  if (!pack) return json({ error: 'unknown_credit_pack' }, 400);
  const found = await stripe.prices.list({ lookup_keys: [pack.lookupKey], active: true, limit: 1 });
  const price = found.data?.[0];
  // Charge exactly what the page advertised, or nothing.
  if (!price || price.type !== 'one_time' || price.currency !== 'usd' || price.unit_amount !== pack.amountCents) {
    return json({ error: 'credit_price_mismatch' }, 503);
  }
  const customer = await ensureCustomer(stripe, env, accountId);
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    customer,
    client_reference_id: accountId,
    line_items: [{ price: price.id, quantity: 1 }],
    metadata: { agentsam_account_id: accountId, agentsam_credit_cents: String(pack.amountCents) },
    payment_intent_data: { metadata: { agentsam_account_id: accountId } },
    invoice_creation: { enabled: true },
    success_url: `${origin}/admin/settings/usage?credits=success`,
    cancel_url: `${origin}/admin/settings/usage?credits=cancelled`,
  });
  return json({ checkout_url: session.url });
}

const PATHS = new Set([
  '/api/billing', '/api/billing/invoices', '/api/billing/portal', '/api/billing/plans', '/api/billing/subscriptions/checkout',
  '/api/billing/credits', '/api/billing/credits/checkout', '/api/billing/stripe-app/link-code',
]);

/** Returns a Response for a billing or Stripe webhook path, otherwise null. */
export async function handlePaymentsRoutes(request, env, { payments, resolveAccountId, fetchImpl = fetch }) {
  const url = new URL(request.url);

  if (url.pathname === '/api/webhooks/stripe') {
    if (!env.DB) return json({ error: 'webhook_database_unavailable' }, 503);
    if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
    const signature = request.headers.get('stripe-signature') || '';
    // Avoid opening Vault credentials for unsigned/malformed public requests;
    // the Stripe SDK still verifies the exact signed body and timestamp.
    if (signature.length > 8192 || !/(?:^|,)t=\d+(?:,|$)/.test(signature) || !/(?:^|,)v1=[a-f0-9]{64}(?:,|$)/i.test(signature)) return json({ error: 'invalid_signature' }, 400);
    try {
      const config = subscriptionConfig(env);
      return await payments.handleStripeWebhook(request, { candidates: await billingWebhookCandidates(env), db: env.DB,
        ...(config ? {reconcileSubscription: async event => {
          const stripe=createStripe(env.STRIPE_SECRET_KEY,fetchImpl);
          if (!await billingStripeAccountMatches(env,stripe)) throw new Error('stripe_billing_account_mismatch');
          return reconcileSubscriptionEvent(stripe,env,event);
        }} : {}) });
    } catch {
      return json({ error: 'webhook_processing_unavailable' }, 503);
    }
  }
  if (!PATHS.has(url.pathname)) return null;

  const write = url.pathname === '/api/billing/portal' || url.pathname.endsWith('/checkout') || url.pathname.endsWith('/link-code');
  if (request.method !== (write ? 'POST' : 'GET')) return json({ error: 'method_not_allowed' }, 405);
  // A write must come from this site's own pages, not a form on someone else's.
  if (write && request.headers.get('origin') !== url.origin) return json({ error: 'origin_not_allowed' }, 403);

  if (!env.DB) return json({ error: 'billing_database_unavailable' }, 503);
  const accountId = await resolveAccountId();
  if (!accountId || !ACCOUNT_ID.test(accountId)) return json({ error: 'authentication_required' }, 401);

  try {
    if (url.pathname === '/api/billing/stripe-app/link-code') {
      if (!env.STRIPE_APP_SIGNING_SECRET) return json({ error: 'stripe_app_not_configured' }, 503);
      return json(await createLinkCode(env.STRIPE_APP_SIGNING_SECRET, accountId));
    }
    if (url.pathname === '/api/billing/credits') {
      const cents = await payments.createCreditLedger(env.DB).balance(accountId);
      return json({
        balance_cents: cents,
        credits: Math.floor(cents / CREDIT_UNIT_CENTS),
        checkout_enabled: Boolean(env.STRIPE_SECRET_KEY && await billingWebhookReady(env)),
        app_linking_enabled: Boolean(env.STRIPE_APP_SIGNING_SECRET),
        packs: CREDIT_PACKS.map(pack => ({ id: pack.id, amount_cents: pack.amountCents, credits: pack.amountCents / CREDIT_UNIT_CENTS })),
      });
    }

    // Without the webhook secret a paid checkout would never grant credits.
    if (!env.STRIPE_SECRET_KEY) return json({ error: 'billing_not_configured' }, 404);
    const stripe = createStripe(env.STRIPE_SECRET_KEY, fetchImpl);
    const isSubscriptionPath = ['/api/billing/plans','/api/billing/subscriptions/checkout'].includes(url.pathname);
    const subscriptionReady = isSubscriptionPath && await billingWebhookReady(env) && await billingStripeAccountMatches(env,stripe);
    const subscriptionResponse = await handleSubscriptionBilling(request, env, stripe, accountId, subscriptionReady);
    if (subscriptionResponse) return subscriptionResponse;

    if (url.pathname === '/api/billing') {
      return json({ currency: 'usd', subscriptions: await subscriptions(stripe, await findCustomer(stripe, accountId, env)) });
    }
    if (url.pathname === '/api/billing/invoices') {
      return json({ invoices: await invoices(stripe, await findCustomer(stripe, accountId, env)) });
    }
    if (url.pathname === '/api/billing/portal') {
      const customer = await ensureCustomer(stripe, env, accountId);
      const session = await stripe.billingPortal.sessions.create({ customer, return_url: `${url.origin}/admin/settings/billing` });
      return json({ portal_url: session.url });
    }
    if (!await billingWebhookReady(env) || !await billingStripeAccountMatches(env, stripe)) return json({ error: 'credit_checkout_not_configured' }, 503);
    const body = await request.json().catch(() => null);
    return await creditCheckout(stripe, env, accountId, url.origin, body?.pack);
  } catch (error) {
    console.warn('billing_request_failed', url.pathname, stripeFailure(error));
    return json({ error: 'billing_request_failed' }, 502);
  }
}
