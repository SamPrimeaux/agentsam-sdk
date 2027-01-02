/** Merchant subscription checkout. Stripe owns prices, subscriptions and payment
 * state; D1 owns the account binding and the single outstanding attempt.
 * No activation on a redirect and no dependency on customer-supplied IDs.
 */
const response = (value, status = 200) => Response.json(value, { status, headers: { 'cache-control': 'private, no-store' } });
const fail = (error, status = 503) => response({ error }, status);
const terminal = new Set(['canceled', 'incomplete_expired']);
const REPLAY_WINDOW = 20 * 60 * 60; // shorter than Stripe's minimum idempotency retention
const MAX_PLANS = 12;
const now = () => Math.floor(Date.now() / 1000);

export function subscriptionConfig(env) {
  const mode = env.AGENTSAM_SUBSCRIPTION_CHECKOUT_MODE;
  if (mode !== 'test' || typeof env.STRIPE_SECRET_KEY !== 'string') return null;
  if (!new RegExp('^(sk|rk)_' + mode + '_').test(env.STRIPE_SECRET_KEY)) return null;
  let plans;
  try { plans = JSON.parse(env.AGENTSAM_SUBSCRIPTION_CATALOG || 'null'); } catch { return null; }
  if (!Array.isArray(plans) || !plans.length || plans.length > MAX_PLANS) return null;
  const seen = new Set();
  for (const p of plans) {
    if (!p || typeof p.id !== 'string' || !/^[a-z0-9_-]{1,40}$/.test(p.id) || seen.has(p.id) ||
        typeof p.price !== 'string' || !/^price_[a-zA-Z0-9]+$/.test(p.price) ||
        (p.coupon != null && (typeof p.coupon !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(p.coupon))) ||
        (p.trial_days != null && (!Number.isInteger(p.trial_days) || p.trial_days < 1 || p.trial_days > 30))) return null;
    seen.add(p.id);
  }
  return { mode, plans };
}

async function scope(stripe, mode) {
  const account = await stripe.accounts.retrieve();
  if (!/^acct_[a-zA-Z0-9]+$/.test(account?.id || '')) throw new Error('stripe_account_unavailable');
  return [account.id, mode];
}
const where = "account_id=? AND provider='stripe' AND provider_account_id=? AND mode=?";
const readLink = (db, args) => db.prepare('SELECT * FROM agentsam_billing_customer_links WHERE ' + where).bind(...args).first();
const run = (db, sql, ...args) => db.prepare(sql).bind(...args).run();

async function resolveCustomer(stripe, db, args, create) {
  const [accountId] = args;
  let link = await readLink(db, args);
  if (link?.customer_id) {
    const customer = await stripe.customers.retrieve(link.customer_id);
    if (customer.deleted || customer.metadata?.agentsam_account_id !== accountId) throw new Error('billing_customer_ownership_mismatch');
    return customer.id;
  }
  // Adopt only an unambiguous pre-existing ownership link, never an email match.
  const result = await stripe.customers.search({ query: `metadata['agentsam_account_id']:'${accountId}'`, limit: 2 });
  if (result.has_more || result.data?.length > 1) throw new Error('billing_customer_ambiguous');
  let customer = result.data?.[0];
  if (!customer && !create) return null;
  await run(db, "INSERT OR IGNORE INTO agentsam_billing_customer_links(account_id,provider,provider_account_id,mode) VALUES (?,'stripe',?,?)", ...args);
  if (!customer) {
    await run(db, 'UPDATE agentsam_billing_customer_links SET customer_create_started=COALESCE(customer_create_started,?) WHERE ' + where, now(), ...args);
    link = await readLink(db, args);
    if (link.customer_id) return link.customer_id;
    if (now() - link.customer_create_started >= REPLAY_WINDOW) throw new Error('billing_customer_reconciliation_required');
    const account = await db.prepare('SELECT email, display_name FROM accounts WHERE id=?').bind(accountId).first();
    if (!account) throw new Error('billing_account_missing');
    customer = await stripe.customers.create({ email: account.email || undefined, name: account.display_name || undefined,
      metadata: { agentsam_account_id: accountId } }, { idempotencyKey: `agentsam-customer-${accountId}` });
  }
  await run(db, 'UPDATE agentsam_billing_customer_links SET customer_id=? WHERE ' + where + ' AND customer_id IS NULL', customer.id, ...args);
  const saved = await readLink(db,args);
  if (saved?.customer_id !== customer.id) throw new Error('billing_customer_conflict');
  return saved.customer_id;
}

export async function merchantCustomer(stripe, env, accountId, create = false) {
  const config = subscriptionConfig(env);
  if (!config) return undefined; // legacy non-subscription installations unchanged
  return resolveCustomer(stripe, env.DB, [accountId, ...await scope(stripe,config.mode)], create);
}

async function subscriptionHistory(stripe, customer) {
  if (!customer) return { any: false, blocked: false };
  // Iterate rather than ignore older nonterminal subscriptions.
  let starting_after;
  let any = false;
  do {
    const page = await stripe.subscriptions.list({ customer, status:'all', limit:100, ...(starting_after ? {starting_after} : {}) });
    if (!Array.isArray(page.data)) throw new Error('subscription_history_unavailable');
    any ||= page.data.length > 0;
    if (page.data.some(s => !terminal.has(s.status))) return {any:true, blocked:true};
    if (!page.has_more) return {any, blocked:false};
    starting_after = page.data.at(-1)?.id;
    if (!starting_after) throw new Error('subscription_history_unavailable');
  } while (true);
}

async function offer(stripe, configured, eligible, mode) {
  const price = await stripe.prices.retrieve(configured.price, { expand:['product'] });
  const product = price.product;
  if (!price.active || price.livemode !== (mode==='live') || price.type !== 'recurring' || price.currency !== 'usd' ||
      !Number.isSafeInteger(price.unit_amount) || price.unit_amount <= 0 || price.billing_scheme !== 'per_unit' ||
      price.recurring?.usage_type !== 'licensed' || price.recurring.interval !== 'month' || price.recurring.interval_count !== 1 ||
      price.custom_unit_amount || price.transform_quantity || typeof product !== 'object' || !product.active || !product.name) throw new Error('subscription_price_invalid');
  let intro = null;
  if (eligible && configured.coupon) {
    const coupon = await stripe.coupons.retrieve(configured.coupon, { expand: ['applies_to'] });
    if (!coupon.valid || coupon.livemode !== (mode==='live') || coupon.currency !== 'usd' ||
        !Number.isSafeInteger(coupon.amount_off) || coupon.amount_off <= 0 || coupon.amount_off >= price.unit_amount ||
        coupon.duration !== 'repeating' || !Number.isSafeInteger(coupon.duration_in_months) || coupon.duration_in_months < 1 ||
        (coupon.applies_to?.products && !coupon.applies_to.products.includes(product.id))) throw new Error('subscription_coupon_invalid');
    intro = { amount_cents:price.unit_amount-coupon.amount_off, months:coupon.duration_in_months };
  }
  const trial_days = eligible ? configured.trial_days || 0 : 0;
  const quote = JSON.stringify([configured.id,price.id,price.unit_amount,price.currency,trial_days,intro?.amount_cents ?? null,
    intro?.months ?? null, intro ? configured.coupon : null]);
  return { id:configured.id, name:product.name, description:product.description || '', amount_cents:price.unit_amount,
    currency:price.currency, interval:'month', trial_days, intro, quote };
}

const validSession = (s, customer) => s?.mode === 'subscription' && s.customer === customer && typeof s.id === 'string';
async function createCheckout(stripe, env, accountId, config, merchant, body, origin) {
  if (!body || typeof body.plan !== 'string' || typeof body.quote !== 'string' || body.quote.length > 1000) return fail('invalid_plan_request',400);
  const configured = config.plans.find(p=>p.id===body.plan);
  if (!configured) return fail('unknown_plan',400);
  const args = [accountId,...merchant];
  const db = env.DB;
  const customer = await resolveCustomer(stripe,db,args,true);
  const history = await subscriptionHistory(stripe,customer);
  if (history.blocked) return fail('subscription_exists_manage_in_portal',409);
  const selected = await offer(stripe,configured,!history.any,config.mode);
  if (selected.quote !== body.quote) return fail('subscription_quote_changed',409);
  let link = await readLink(db,args);
  if (link.attempt_id && link.checkout_session_id) {
    const previous = await stripe.checkout.sessions.retrieve(link.checkout_session_id);
    if (!validSession(previous,customer)) return fail('checkout_reconciliation_required');
    if (previous.status === 'open') {
      if (link.attempt_quote !== selected.quote || typeof previous.url !== 'string') return fail('checkout_already_open',409);
      return response({checkout_url:previous.url});
    }
    // A completed checkout may still be awaiting payment; never create another
    // until Stripe exposes a terminal subscription or the old session expires.
    if (previous.status !== 'expired' && !(previous.status==='complete' && history.any && !history.blocked)) return fail('checkout_reconciliation_required',409);
    await run(db,'UPDATE agentsam_billing_customer_links SET attempt_id=NULL,attempt_quote=NULL,attempt_created=NULL,checkout_session_id=NULL WHERE '+where+' AND attempt_id=?',...args,link.attempt_id);
  }
  const attemptId=crypto.randomUUID();
  await run(db,'UPDATE agentsam_billing_customer_links SET attempt_id=?,attempt_quote=?,attempt_created=? WHERE '+where+' AND attempt_id IS NULL',
    attemptId,selected.quote,now(),...args);
  link=await readLink(db,args);
  if (!link?.attempt_id || link.attempt_quote!==selected.quote) return fail('checkout_already_open',409);
  if (now()-link.attempt_created>=REPLAY_WINDOW) return fail('checkout_reconciliation_required',409);
  // Recover an uncertain create using the exact same stored idempotency key.
  const session=await stripe.checkout.sessions.create({
    mode:'subscription', customer, client_reference_id:accountId,
    line_items:[{price:configured.price,quantity:1}],
    ...(selected.intro ? {discounts:[{coupon:configured.coupon}]} : {}),
    subscription_data:{ ...(selected.trial_days ? {trial_period_days:selected.trial_days} : {}) },
    success_url:`${origin}/admin/settings/billing?checkout=returned`,
    cancel_url:`${origin}/admin/settings/billing?checkout=cancelled`,
  },{idempotencyKey:`agentsam-subscription-${link.attempt_id}`});
  if (!validSession(session,customer) || session.status!=='open' || typeof session.url!=='string') return fail('checkout_reconciliation_required',409);
  await run(db,'UPDATE agentsam_billing_customer_links SET checkout_session_id=? WHERE '+where+' AND attempt_id=?',session.id,...args,link.attempt_id);
  return response({checkout_url:session.url});
}

export async function handleSubscriptionBilling(request, env, stripe, accountId, webhookReady = Boolean(env.STRIPE_WEBHOOK_SECRET)) {
  const url = new URL(request.url);
  if (!['/api/billing/plans','/api/billing/subscriptions/checkout'].includes(url.pathname)) return null;
  const config = subscriptionConfig(env);
  if (!config || !webhookReady) return fail('subscription_checkout_not_configured');
  const merchant=await scope(stripe,config.mode);
  if (url.pathname==='/api/billing/plans') {
    const customer=await resolveCustomer(stripe,env.DB,[accountId,...merchant],false);
    const history=await subscriptionHistory(stripe,customer);
    const plans=await Promise.all(config.plans.map(plan=>offer(stripe,plan,!history.any,config.mode)));
    return response({plans,checkout_enabled:!history.blocked,mode:config.mode,manage_existing:history.blocked});
  }
  return createCheckout(stripe,env,accountId,config,merchant,await request.json().catch(()=>null),url.origin);
}

const refId = value => typeof value === 'string' ? value : typeof value?.id === 'string' ? value.id : null;
const invoiceSub = invoice => invoice?.parent?.type === 'subscription_details'
  ? refId(invoice.parent.subscription_details?.subscription) : null;
const riskEvents = new Set(['charge.refunded','charge.dispute.created','radar.early_fraud_warning.created']);
const lifecycleEvents = new Set(['customer.subscription.created','customer.subscription.updated','customer.subscription.deleted',
  'customer.subscription.paused','customer.subscription.resumed','invoice.paid','invoice.payment_failed','invoice.payment_action_required',
  'checkout.session.completed','checkout.session.async_payment_succeeded']);
async function riskSubscriptions(stripe,event) {
  const object=event.data.object;
  let intent=refId(object.payment_intent);
  if (!intent && event.type!=='charge.refunded' && refId(object.charge)) {
    intent=refId((await stripe.charges.retrieve(refId(object.charge))).payment_intent);
  }
  if (!intent) return [];
  const result=new Set();
  let starting_after;
  do {
    const page=await stripe.invoicePayments.list({payment:{type:'payment_intent',payment_intent:intent},status:'paid',limit:100,
      ...(starting_after?{starting_after}:{})});
    for(const item of page.data) {
      const invoiceId=refId(item.invoice);
      if (!invoiceId) throw new Error('risk_invoice_missing');
      const id=invoiceSub(await stripe.invoices.retrieve(invoiceId));
      if(id)result.add(id);
    }
    if (!page.has_more) break;
    starting_after=page.data.at(-1)?.id;
    if (!starting_after) throw new Error('risk_invoice_page_invalid');
  }while(true);
  return [...result];
}

/** No entitlement is granted from an event body or redirect. Retrieve the current
 * subscription/invoice from Stripe, bind through the previously enrolled Customer,
 * and keep a sticky risk-review hold until an explicit operator policy clears it.
 * The sandbox projection is not yet a production runtime access policy.
 */
export async function reconcileSubscriptionEvent(stripe,env,event) {
  const config=subscriptionConfig(env);
  if (!config || event.account || event.livemode!==false || (!riskEvents.has(event.type)&&!lifecycleEvents.has(event.type))) return false;
  const isRisk=riskEvents.has(event.type);
  const object=event.data.object;
  let ids;
  if(isRisk) ids=await riskSubscriptions(stripe,event);
  else if(event.type.startsWith('customer.subscription.')) ids=[refId(object)];
  else if(event.type.startsWith('invoice.')) ids=[invoiceSub(object)];
  else ids=object.mode==='subscription'?[refId(object.subscription)]:[];
  ids=ids.filter(Boolean);
  if(!ids.length)return false;
  const [merchant,mode]=await scope(stripe,config.mode);
  let handled=false;
  for(const id of ids) {
    const first=await stripe.subscriptions.retrieve(id);
    const customer=refId(first.customer);
    const link=await env.DB.prepare("SELECT account_id FROM agentsam_billing_customer_links WHERE provider='stripe' AND provider_account_id=? AND mode=? AND customer_id=?").bind(merchant,mode,customer).first();
    if(!link)continue;
    const args=[link.account_id,merchant,mode];
    // Risk is sticky and a separate update, so concurrent billing success cannot
    // override it. No subscription entitlement can be awarded via another account.
    if(isRisk) await run(env.DB,'UPDATE agentsam_billing_customer_links SET risk_hold=1,entitlement_state=\'risk_review\' WHERE '+where,...args);
    const allocated=await env.DB.prepare('UPDATE agentsam_billing_customer_links SET reconciliation_revision=reconciliation_revision+1 WHERE '+where+' RETURNING reconciliation_revision').bind(...args).first();
    if(!allocated)throw new Error('billing_customer_link_missing');
    const revision=allocated.reconciliation_revision;
    const sub=await stripe.subscriptions.retrieve(id,{expand:['latest_invoice']});
    if(refId(sub.customer)!==customer || sub.livemode!==false)throw new Error('subscription_ownership_mismatch');
    const allowed=config.plans.some(p=>sub.items?.data?.some(item=>refId(item.price)===p.price));
    let state='inactive';
    if(allowed && sub.status==='trialing')state='trial';
    else if(allowed && sub.status==='active' && sub.collection_method==='charge_automatically' && sub.latest_invoice?.status==='paid')state='paid';
    else if(allowed && ['active','incomplete','past_due','unpaid','paused'].includes(sub.status))state='payment_required';
    // Older deliveries can concern an already canceled subscription after a new
    // subscription exists. Do not replace that new subscription's projection.
    const history=await stripe.subscriptions.list({customer,status:'all',limit:100});
    if(history.has_more)throw new Error('subscription_reconciliation_page_limit');
    const current=history.data.filter(s=>!terminal.has(s.status));
    if(current.some(s=>s.id!==id)) {
      if(isRisk) handled=true; // hold still applies to the account
      continue;
    }
    await run(env.DB,'UPDATE agentsam_billing_customer_links SET subscription_id=?,subscription_status=?,entitlement_state=CASE WHEN risk_hold=1 THEN \'risk_review\' ELSE ? END,reconciled_at=? WHERE '+where+' AND reconciliation_revision=?',
      id,sub.status,state,now(),...args,revision);
    handled=true;
  }
  return handled;
}
