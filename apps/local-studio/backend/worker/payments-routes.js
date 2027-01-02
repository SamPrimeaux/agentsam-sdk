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
import { createStripeApi } from './stripe-rest.js';
import { createLinkCode } from './stripe-app-link.js';

export const CREDIT_UNIT_CENTS = 4;
const STRIPE_PACK_LOOKUPS=Object.freeze({
 'topup-8':'agentsam_api_credits_200','topup-20':'agentsam_api_credits_500',
 'topup-40':'agentsam_api_credits_1000','topup-80':'agentsam_api_credits_2000',
});

const ACCOUNT_ID = /^[A-Za-z0-9_-]{3,128}$/;

const json = (data, status = 200) => Response.json(data, { status, headers: { 'cache-control': 'private, no-store' } });

async function findCustomer(stripe, env, payments, accountId, namespace) {
  const store=payments.createBillingStore(env.DB);
  const existing=await store.customer(accountId,namespace);
  if(existing)return existing.customer_ref;
  // The provider account must be authenticated before accepting legacy metadata.
  if((await stripe.get('/account')).id!==namespace.providerAccountRef) throw new Error('payment_account_mismatch');
  const result=await stripe.get('/customers/search',{query:`metadata['agentsam_account_id']:'${accountId}'`,limit:2});
  const candidates=result.data||[];
  if(result.has_more||candidates.length>1)throw new Error('ambiguous_billing_customer');
  if(!candidates.length)return null;
  const customer=candidates[0];
  if(customer.metadata?.agentsam_account_id!==accountId||customer.livemode!==(namespace.environment==='live'))throw new Error('customer_ownership_mismatch');
  return (await store.bindCustomer(accountId,namespace,customer.id)).customer_ref;
}
async function ensureCustomer(stripe, env, payments, accountId, namespace) {
  const existing=await findCustomer(stripe,env,payments,accountId,namespace);
  if(existing)return existing;
  const account=await env.DB.prepare('SELECT email, display_name FROM accounts WHERE id=? LIMIT 1').bind(accountId).first();
  if(!account)throw new Error('billing_account_not_found');
  const created=await stripe.post('/customers',{email:account.email||undefined,name:account.display_name||undefined,metadata:{agentsam_account_id:accountId}},
    {idempotencyKey:`agentsam-customer-${accountId}`});
  if(created.livemode!==(namespace.environment==='live')||created.metadata?.agentsam_account_id!==accountId)throw new Error('customer_creation_mismatch');
  return (await payments.createBillingStore(env.DB).bindCustomer(accountId,namespace,created.id)).customer_ref;
}
async function billingSnapshot(stripe,env,payments,accountId,namespace){
  const store=payments.createBillingStore(env.DB);
  const customer=await findCustomer(stripe,env,payments,accountId,namespace);
  if(!customer)return {subscriptions:[],invoices:[],observedAt:null};
  let existing=await store.current(accountId,namespace);
  if(!existing||Math.floor(Date.now()/1000)-existing.observedAt>=60){
    await store.refresh(accountId,payments.createStripeBillingAdapter(stripe,namespace));
    existing=await store.current(accountId,namespace);
  }
  if(!existing)throw new Error('billing_snapshot_unavailable');
  return existing;
}
function subscriptionSummary(snapshot){
 return snapshot.subscriptions.flatMap(sub=>sub.items.map(item=>({
  subscription_id:sub.id,plan_id:item.price_key||item.price_ref,plan_display_name:item.name,status:sub.status,
  amount_cents:item.amount_minor,currency:item.currency,billing_period:item.interval,current_period_end:item.period_end,
  updated_at:(sub.status==='canceled'?0:1e10)+sub.created_at,quantity:item.quantity,price_key:item.price_key
 })));
}

export function stripePaymentNamespace(env) {
  const account=env.STRIPE_PLATFORM_ACCOUNT_ID;
  const key=env.STRIPE_SECRET_KEY || '';
  const mode=/^(?:sk|rk)_(live|test)_/.exec(key)?.[1];
  return typeof account==='string' && /^acct_[A-Za-z0-9]+$/.test(account) && mode
    ? {provider:'stripe',providerAccountRef:account,environment:mode} : null;
}

async function creditCheckout(stripe, env, payments, accountId, origin, packId, requestId) {
  const billing=payments.createBillingStore(env.DB);
  const pack=typeof packId==='string'?await billing.price(packId):null;
  if (!pack||pack.kind!=='credit_pack'||!pack.credit_units||!STRIPE_PACK_LOOKUPS[pack.price_key]) return json({ error: 'unknown_credit_pack' }, 400);
  if(typeof requestId!=='string'||!/^[A-Za-z0-9-]{8,128}$/.test(requestId)) return json({error:'invalid_request_id'},400);
  const namespace=stripePaymentNamespace(env);
  if(!namespace) return json({error:'credit_checkout_not_configured'},503);
  const merchant=await stripe.get('/account');
  if(merchant.id!==namespace.providerAccountRef) return json({error:'payment_account_mismatch'},503);
  const found = await stripe.get('/prices', { lookup_keys: [STRIPE_PACK_LOOKUPS[pack.price_key]], active: true, limit: 1 });
  const price = found.data?.[0];
  // Charge exactly what the page advertised, or nothing.
  if (!price || price.type !== 'one_time' || price.currency?.toUpperCase() !== pack.currency || price.unit_amount !== pack.amount_minor) {
    return json({ error: 'credit_price_mismatch' }, 503);
  }
  await billing.bindPrice(namespace,pack.price_key,price.id,{currency:price.currency,amountMinor:price.unit_amount,interval:'once',intervalCount:1});
  const ledger=payments.createCreditLedger(env.DB,{environment:namespace.environment});
  const intent=await ledger.createPurchaseIntent({...namespace,accountId,requestKey:requestId,packRef:pack.price_key,
    price:{amount:pack.amount_minor,currency:pack.currency},creditUnits:pack.credit_units});
  if(intent.checkout_ref){
    const existing=await stripe.get('/checkout/sessions/'+encodeURIComponent(intent.checkout_ref));
    return existing.status==='open'&&existing.url?json({checkout_url:existing.url}):json({error:'checkout_already_closed'},409);
  }
  // The processor's idempotency cache is finite. An unresolved old intent must
  // be reconciled instead of risking a second charge after the cache expires.
  if(Math.floor(Date.now()/1000)-intent.created_at>23*3600) return json({error:'checkout_reconciliation_required'},409);
  const customer = await ensureCustomer(stripe,env,payments,accountId,namespace);
  const session = await stripe.post('/checkout/sessions', {
    mode: 'payment',
    customer,
    client_reference_id: accountId,
    line_items: [{ price: price.id, quantity: 1 }],
    metadata: { agentsam_account_id: accountId, agentsam_credit_intent_id: intent.id },
    payment_intent_data: { metadata: { agentsam_account_id: accountId, agentsam_credit_intent_id: intent.id } },
    invoice_creation: { enabled: true },
    success_url: `${origin}/admin/settings/usage?credits=success`,
    cancel_url: `${origin}/admin/settings/usage?credits=cancelled`,
  }, {idempotencyKey: "credit:"+intent.id});
  await ledger.bindCheckout(accountId,intent.id,session.id);
  return json({ checkout_url: session.url });
}

async function subscriptionCheckout(stripe,env,payments,accountId,namespace,origin,body){
 const requestId=body?.request_id,priceKey=body?.price_key;
 if(typeof requestId!=='string'||!/^[A-Za-z0-9-]{8,128}$/.test(requestId)||typeof priceKey!=='string')return json({error:'invalid_subscription_request'},400);
 if(!env.STRIPE_WEBHOOK_SECRET)return json({error:'subscription_checkout_not_configured'},503);
 const store=payments.createBillingStore(env.DB);
 const price=await store.subscriptionPrice(namespace,priceKey);
 if(!price)return json({error:'subscription_price_unconfigured'},404);
 if((await stripe.get('/account')).id!==namespace.providerAccountRef)return json({error:'payment_account_mismatch'},503);
 const external=await stripe.get('/prices/'+encodeURIComponent(price.provider_price_ref));
 if(external.id!==price.provider_price_ref||external.active!==true||external.type!=='recurring'||external.livemode!==(namespace.environment==='live')||external.currency?.toUpperCase()!==price.currency||external.unit_amount!==price.amount_minor||external.recurring?.interval!==price.interval_unit||external.recurring?.interval_count!==price.interval_count)return json({error:'subscription_price_mismatch'},503);
 const customer=await ensureCustomer(stripe,env,payments,accountId,namespace);
 let open=await store.openSubscriptionCheckout(accountId,namespace);
 if(open?.checkout_ref){
  const existing=await stripe.get('/checkout/sessions/'+encodeURIComponent(open.checkout_ref));
  if(existing.id!==open.checkout_ref||existing.customer!==customer||existing.mode!=='subscription'||existing.metadata?.agentsam_subscription_intent_id!==open.id)return json({error:'checkout_reconciliation_required'},409);
  if(existing.status==='open'&&existing.url)return open.request_key===requestId&&open.price_key===priceKey?json({checkout_url:existing.url}):json({error:'subscription_checkout_in_progress'},409);
  if(existing.status==='complete'||existing.status==='expired'){
   await store.closeSubscriptionCheckout(accountId,namespace,open.id,open.checkout_ref,existing.status==='complete'?'completed':'expired');
   open=null;
  }else return json({error:'checkout_reconciliation_required'},409);
 }
 if(open&&(open.request_key!==requestId||open.price_key!==priceKey))return json({error:'subscription_checkout_in_progress'},409);
 // Always refresh before a new subscription; current active/pending plans use the portal.
 await store.refresh(accountId,payments.createStripeBillingAdapter(stripe,namespace));
 const snapshot=await store.current(accountId,namespace);
 if(snapshot?.subscriptions.some(s=>!['canceled','expired'].includes(s.status)))return json({error:'subscription_already_exists'},409);
 const intent=await store.subscriptionCheckout(accountId,namespace,requestId,priceKey,price.provider_price_ref);
 if(Math.floor(Date.now()/1000)-intent.created_at>23*3600)return json({error:'checkout_reconciliation_required'},409);
 const session=await stripe.post('/checkout/sessions',{mode:'subscription',customer,client_reference_id:accountId,line_items:[{price:price.provider_price_ref,quantity:1}],
  metadata:{agentsam_account_id:accountId,agentsam_subscription_intent_id:intent.id},subscription_data:{metadata:{agentsam_account_id:accountId,agentsam_subscription_intent_id:intent.id}},
  success_url:`${origin}/admin/settings/billing?subscription=success`,cancel_url:`${origin}/admin/settings/billing?subscription=cancelled`},{idempotencyKey:'subscription:'+intent.id});
 if(!session.id||!session.url)return json({error:'checkout_reconciliation_required'},502);
 await store.bindSubscriptionCheckout(accountId,namespace,intent.id,session.id);
 return json({checkout_url:session.url});
}

const PATHS = new Set([
  '/api/billing', '/api/billing/invoices', '/api/billing/portal', '/api/billing/catalog', '/api/billing/subscriptions/checkout',
  '/api/billing/credits', '/api/billing/credits/checkout', '/api/billing/stripe-app/link-code',
]);

/** Returns a Response for a billing or Stripe webhook path, otherwise null. */
export async function handlePaymentsRoutes(request, env, { payments, resolveAccountId, fetchImpl = fetch }) {
  const url = new URL(request.url);

  if (url.pathname === '/api/webhooks/stripe') {
    if (!env.DB) return json({ error: 'webhook_database_unavailable' }, 503);
    return payments.handleStripeWebhook(request, { secret: env.STRIPE_WEBHOOK_SECRET, db: env.DB, namespace: stripePaymentNamespace(env) || undefined });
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
      const namespace=stripePaymentNamespace(env);
      const environment=namespace?.environment || "live";
      const ledger=payments.createCreditLedger(env.DB,{environment});
      const position=await ledger.position(accountId);
      const cents=position.available_units;
      return json({
        balance_cents: cents,
        environment,
        held_units:position.held_units,
        reserved_units:position.reserved_units,
        reconciliation_required:position.conflict_count>0,
        credits: Math.floor(cents / CREDIT_UNIT_CENTS),
        checkout_enabled: Boolean(stripePaymentNamespace(env) && env.STRIPE_WEBHOOK_SECRET),
        app_linking_enabled: Boolean(env.STRIPE_APP_SIGNING_SECRET),
        packs: (await payments.createBillingStore(env.DB).prices("credit_pack")).map(pack => ({ id:pack.price_key, amount_cents:pack.amount_minor, currency:pack.currency, credits:pack.credit_units/CREDIT_UNIT_CENTS })),
      });
    }

    // Without the webhook secret a paid checkout would never grant credits.
    if (!env.STRIPE_SECRET_KEY) return json({ error: 'billing_not_configured' }, 404);
    const namespace=stripePaymentNamespace(env);
    if(!namespace)return json({error:'billing_not_configured'},503);
    const stripe = createStripeApi(env.STRIPE_SECRET_KEY, fetchImpl);

    if (url.pathname === '/api/billing') {
      const snapshot=await billingSnapshot(stripe,env,payments,accountId,namespace);
      const subscriptions=subscriptionSummary(snapshot);
      const currencies=[...new Set(subscriptions.map(x=>x.currency).filter(Boolean))];
      return json({currency:currencies.length===1?currencies[0]:null,subscriptions,observed_at:snapshot.observedAt,environment:namespace.environment});
    }
    if (url.pathname === '/api/billing/invoices') {
      const snapshot=await billingSnapshot(stripe,env,payments,accountId,namespace);
      return json({invoices:snapshot.invoices.filter(x=>x.status!=='draft'),observed_at:snapshot.observedAt,environment:namespace.environment});
    }
    if(url.pathname==='/api/billing/catalog'){
      const store=payments.createBillingStore(env.DB),prices=await store.prices('subscription');
      const mapped=[];for(const price of prices)if(await store.subscriptionPrice(namespace,price.price_key))mapped.push(price);
      return json({prices:mapped,environment:namespace.environment,checkout_enabled:Boolean(env.STRIPE_WEBHOOK_SECRET)});
    }
    if(url.pathname==='/api/billing/subscriptions/checkout')return subscriptionCheckout(stripe,env,payments,accountId,namespace,url.origin,await request.json().catch(()=>null));
    if (url.pathname === '/api/billing/portal') {
      if((await stripe.get('/account')).id!==namespace.providerAccountRef)return json({error:'payment_account_mismatch'},503);
      const customer = await ensureCustomer(stripe,env,payments,accountId,namespace);
      const session = await stripe.post('/billing_portal/sessions', { customer, return_url: `${url.origin}/admin/settings/billing` });
      return json({ portal_url: session.url });
    }
    if (!env.STRIPE_WEBHOOK_SECRET) return json({ error: 'credit_checkout_not_configured' }, 503);
    const body = await request.json().catch(() => null);
    return await creditCheckout(stripe, env, payments, accountId, url.origin, body?.pack, body?.request_id);
  } catch (error) {
    console.warn('billing_request_failed', url.pathname, String(error?.code || error?.message || error).slice(0, 120));
    return json({ error: 'billing_request_failed' }, 502);
  }
}
