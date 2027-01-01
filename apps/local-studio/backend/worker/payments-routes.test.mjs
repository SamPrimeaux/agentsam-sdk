import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import * as payments from '../../../../packages/agentsam-payments/dist/index.js';
import { handlePaymentsRoutes } from './payments-routes.js';
import { handleStripeAppRoutes } from './stripe-app-routes.js';
import { createLinkCode, readLinkCode } from './stripe-app-link.js';
import { encodeForm } from './stripe-rest.js';

const ORIGIN = 'https://studio.example.com';
const APP_SECRET = 'absec_fixture_only';

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT, display_name TEXT);
    INSERT INTO accounts VALUES ('acc_owner','owner@example.com','Sample Owner');
    CREATE TABLE agentsam_plugins (id TEXT PRIMARY KEY, plugin_key TEXT UNIQUE);
    INSERT INTO agentsam_plugins VALUES ('plg_stripe','stripe');
    CREATE TABLE agentsam_plugin_installations (id TEXT PRIMARY KEY DEFAULT (lower(hex(randomblob(8)))), account_id TEXT, plugin_id TEXT,
      instance_key TEXT, installation_kind TEXT, enabled INTEGER DEFAULT 1, setup_status TEXT, resource_scope_json TEXT, config_json TEXT,
      composer_visible INTEGER, settings_visible INTEGER, UNIQUE(account_id,plugin_id,instance_key));
    CREATE TABLE agentsam_model_catalog (model_key TEXT, provider TEXT, is_active INTEGER, show_in_picker INTEGER, tier TEXT);
    INSERT INTO agentsam_model_catalog VALUES ('sample-lite','openai',1,1,'lite'),('sample-heavy','openai',1,1,'heavy');
    CREATE TABLE agentsam_model_pricing (model_key TEXT, provider TEXT, pricing_kind TEXT, input_rate_per_mtok REAL, output_rate_per_mtok REAL,
      cache_read_rate_per_mtok REAL, effective_from INTEGER, is_active INTEGER);
    INSERT INTO agentsam_model_pricing VALUES ('sample-lite','openai','standard',1,5,0.1,1,1),('sample-heavy','openai','standard',5,30,1,1,1);
    CREATE TABLE agentsam_usage_events (account_id TEXT, source_client TEXT, usage_kind TEXT, provider TEXT, model_key TEXT, provider_request_id TEXT,
      event_type TEXT, input_tokens INTEGER, cached_input_tokens INTEGER, output_tokens INTEGER, total_tokens INTEGER, cost_usd REAL,
      cost_basis TEXT, status TEXT, ref_table TEXT, ref_id TEXT);
  `);
  sqlite.exec(readFileSync(new URL('../../../../packages/agentsam-payments/migrations/0001_payments.sql', import.meta.url), 'utf8'));
  const prepare = sql => {
    const statement = sqlite.prepare(sql);
    const bound = (...v) => ({
      run: async () => ({ meta: { changes: Number(statement.run(...v).changes) } }),
      first: async () => statement.get(...v) ?? null,
    });
    return { bind: bound, ...bound() };
  };
  return { prepare, sqlite };
}

/** Records every outbound call; answers like Stripe or OpenAI. */
function network(overrides = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = new URL(url);
    calls.push({ method: init.method, path: u.pathname, search: u.searchParams, body: init.body, headers: init.headers });
    if (u.hostname === 'api.openai.com') {
      return overrides.openai?.() ?? Response.json({ id: 'resp_1', usage: { input_tokens: 1000, output_tokens: 1000 },
        output: [{ content: [{ type: 'output_text', text: 'Two disputes need a reply.' }] }] });
    }
    if (u.pathname === '/v1/customers/search') return Response.json({ data: overrides.customer ? [{ id: overrides.customer }] : [] });
    if (u.pathname === '/v1/customers') return Response.json({ id: 'cus_new' });
    if (u.pathname === '/v1/prices') return Response.json({ data: [overrides.price ?? { id: 'price_1', type: 'one_time', currency: 'usd', unit_amount: 2000 }] });
    if (u.pathname === '/v1/checkout/sessions') return Response.json({ url: 'https://checkout.stripe.com/c/pay/sample' });
    if (u.pathname === '/v1/invoices') return Response.json({ data: [] });
    if (u.pathname === '/v1/subscriptions') return Response.json({ data: [{ status: 'active', created: 5, items: { data: [{ current_period_end: 9,
      price: { lookup_key: 'agentsam_grow_monthly', unit_amount: 5000, currency: 'usd', recurring: { interval: 'month' } } }] } }] });
    return Response.json({ error: { code: 'resource_missing' } }, { status: 404 });
  };
  return { calls, fetchImpl };
}

const env = db => ({ DB: db, STRIPE_SECRET_KEY: 'sk_fixture', STRIPE_WEBHOOK_SECRET: 'whsec_fixture', STRIPE_APP_SIGNING_SECRET: APP_SECRET, OPENAI_API_KEY: 'fixture' });

const billing = (path, { db = database(), method = 'GET', body, origin = ORIGIN, account = 'acc_owner', net = network(), environment } = {}) =>
  handlePaymentsRoutes(new Request(ORIGIN + path, { method, body: body && JSON.stringify(body), headers: method === 'POST' && origin ? { origin } : {} }),
    environment ?? env(db), { payments, resolveAccountId: async () => account, fetchImpl: net.fetchImpl });

const signed = (action, body, { secret = APP_SECRET, account = 'acct_123' } = {}) => {
  const raw = JSON.stringify({ action, ...body, user_id: 'usr_1', account_id: account });
  const t = Math.floor(Date.now() / 1000);
  return new Request(`${ORIGIN}/api/stripe-app/${action}`, { method: 'POST', body: raw,
    headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}` } });
};
const app = (db, action, body, options = {}) =>
  handleStripeAppRoutes(signed(action, body, options), env(db), { payments, fetchImpl: (options.net ?? network()).fetchImpl });

test('form encoding matches what Stripe expects', () => {
  assert.equal(decodeURIComponent(encodeForm({ line_items: [{ price: 'p', quantity: 1 }], metadata: { a: 'b' }, skip: undefined }).toString()),
    'line_items[0][price]=p&line_items[0][quantity]=1&metadata[a]=b');
});

test('unrelated paths fall through', async () => {
  assert.equal(await billing('/api/billing-other'), null);
  assert.equal(await handleStripeAppRoutes(new Request(`${ORIGIN}/api/other`), {}, { payments }), null);
});

test('signed-out and cross-site requests never reach Stripe', async () => {
  const net = network();
  assert.equal((await billing('/api/billing', { account: null, net })).status, 401);
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', origin: 'https://evil.example.net', body: { pack: 'topup-20' }, net })).status, 403);
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', origin: null, body: { pack: 'topup-20' }, net })).status, 403);
  assert.equal((await billing('/api/billing/credits/checkout', { net })).status, 405);
  assert.equal(net.calls.length, 0);
});

test('without a key billing reads as not configured, and checkout needs the webhook secret', async () => {
  const db = database();
  assert.equal((await billing('/api/billing', { environment: { DB: db } })).status, 404);
  const net = network();
  const res = await billing('/api/billing/credits/checkout', { method: 'POST', body: { pack: 'topup-20' }, net, environment: { DB: db, STRIPE_SECRET_KEY: 'sk' } });
  assert.equal(res.status, 503);
  assert.equal(net.calls.length, 0);
});

test('checkout takes its price and account from the server', async () => {
  const net = network();
  const res = await billing('/api/billing/credits/checkout', { method: 'POST', net, body: { pack: 'topup-20', amount: 1, account: 'someone' } });
  assert.deepEqual(await res.json(), { checkout_url: 'https://checkout.stripe.com/c/pay/sample' });
  const session = new URLSearchParams(net.calls.find(c => c.path === '/v1/checkout/sessions').body);
  assert.equal(session.get('metadata[agentsam_account_id]'), 'acc_owner');
  assert.equal(session.get('metadata[agentsam_credit_cents]'), '2000');
  assert.equal(session.get('payment_intent_data[metadata][agentsam_account_id]'), 'acc_owner');
  assert.equal(session.get('line_items[0][price]'), 'price_1');
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', body: { pack: 'free' } })).status, 400);
});

test('a price that differs from the advertised pack is never charged', async () => {
  const net = network({ price: { id: 'price_x', type: 'one_time', currency: 'usd', unit_amount: 9999 } });
  assert.equal((await billing('/api/billing/credits/checkout', { method: 'POST', net, body: { pack: 'topup-20' } })).status, 503);
  assert.ok(!net.calls.some(c => c.path === '/v1/checkout/sessions'));
});

test('subscriptions are listed only for the account customer', async () => {
  const none = await (await billing('/api/billing')).json();
  assert.deepEqual(none.subscriptions, []);
  const net = network({ customer: 'cus_1' });
  const some = await (await billing('/api/billing', { net })).json();
  assert.equal(some.subscriptions[0].plan_display_name, 'AgentSam Grow');
  assert.match(net.calls[0].search.get('query'), /'acc_owner'/);
});

test('link codes expire and cannot be edited', async () => {
  const { code } = await createLinkCode(APP_SECRET, 'acc_owner', 1000);
  assert.equal((await readLinkCode(APP_SECRET, code, 1001)).accountId, 'acc_owner');
  assert.equal(await readLinkCode(APP_SECRET, code, 2000), null);
  assert.equal(await readLinkCode(APP_SECRET, code.replace('acc_owner', 'acc_other'), 1001), null);
  assert.equal(await readLinkCode('another', code, 1001), null);
});

test('app requests need a Stripe signature and answer preflight', async () => {
  const db = database();
  assert.equal((await app(db, 'status', {}, { secret: 'wrong' })).status, 401);
  const preflight = await handleStripeAppRoutes(new Request(`${ORIGIN}/api/stripe-app/ask`, { method: 'OPTIONS' }), env(db), { payments });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.deepEqual(await (await app(db, 'status', {})).json(), { linked: false });
  assert.equal((await app(db, 'ask', { question: 'Hi', request_id: 'req-00000001' })).status, 403);
});

test('a signed request cannot be replayed against another action', async () => {
  const replay = new Request(`${ORIGIN}/api/stripe-app/unlink`, signed('status', {}));
  assert.equal((await handleStripeAppRoutes(replay, env(database()), { payments })).status, 400);
});

test('a code links one Stripe account once', async () => {
  const db = database();
  const { code } = await createLinkCode(APP_SECRET, 'acc_owner');
  assert.deepEqual(await (await app(db, 'link', { code })).json(), { linked: true, balance_cents: 0 });
  assert.equal((await app(db, 'link', { code }, { account: 'acct_attacker' })).status, 400);
  assert.deepEqual(await (await app(db, 'status', {}, { account: 'acct_attacker' })).json(), { linked: false });
  await app(db, 'unlink', {});
  assert.deepEqual(await (await app(db, 'status', {})).json(), { linked: false });
});

test('a question charges cost plus ten percent once, and nothing when the model fails', async () => {
  const db = database();
  const ledger = payments.createCreditLedger(db);
  const { code } = await createLinkCode(APP_SECRET, 'acc_owner');
  await app(db, 'link', { code });
  const question = { question: 'What needs attention?', context: { disputes: 2 }, request_id: 'req-00000001' };

  const empty = network();
  assert.equal((await app(db, 'ask', question, { net: empty })).status, 402);
  assert.equal(empty.calls.length, 0, 'no model call without credits');

  await ledger.grantPurchase('acc_owner', 'pi_1', 800);
  const down = network({ openai: () => new Response('no', { status: 500 }) });
  assert.equal((await app(db, 'ask', question, { net: down })).status, 502);
  assert.equal(await ledger.balance('acc_owner'), 800);

  const net = network();
  const answer = await (await app(db, 'ask', { ...question, request_id: 'req-00000002' }, { net })).json();
  assert.equal(answer.answer, 'Two disputes need a reply.');
  // 1000 in at $1 and 1000 out at $5 per million is $0.006; plus 10% rounds up to 1 cent.
  assert.equal(answer.charged_cents, 1);
  assert.equal(await ledger.balance('acc_owner'), 799);
  assert.equal(JSON.parse(net.calls[0].body).model, 'sample-lite');
  assert.equal((await app(db, 'ask', { ...question, request_id: 'req-00000002' })).status, 409);
  assert.equal(db.sqlite.prepare('SELECT COUNT(*) n FROM agentsam_usage_events').get().n, 1);
});

test('the webhook route grants credits through the shared log', async () => {
  const db = database();
  const raw = JSON.stringify({ id: 'evt_1', type: 'checkout.session.completed', data: { object: { id: 'cs_1', payment_intent: 'pi_9',
    payment_status: 'paid', metadata: { agentsam_account_id: 'acc_owner', agentsam_credit_cents: '2000' } } } });
  const t = Math.floor(Date.now() / 1000);
  const request = new Request(`${ORIGIN}/api/webhooks/stripe`, { method: 'POST', body: raw,
    headers: { 'stripe-signature': `t=${t},v1=${createHmac('sha256', 'whsec_fixture').update(`${t}.${raw}`).digest('hex')}` } });
  assert.equal((await handlePaymentsRoutes(request, env(db), { payments })).status, 200);
  assert.equal((await (await billing('/api/billing/credits', { db })).json()).credits, 500);
});
