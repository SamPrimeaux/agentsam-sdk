import assert from 'node:assert/strict';
import test from 'node:test';
import { serveCheckoutRoute } from './checkout-routes.js';

const env = { ASSETS: { fetch: async request => new Response(new URL(request.url).pathname) } };
const hosts = ['studio.example'];
const call = (path, userId, host = 'studio.example') =>
  serveCheckoutRoute(new Request(`https://${host}${path}`), env, { resolveUser: async () => userId, hosts });

test('signed-out visitors get the public pages', async () => {
  assert.equal(await (await call('/pricing', null)).text(), '/studio-public-shell/pricing/');
  assert.equal(await (await call('/checkout?plan=grow', null)).text(), '/studio-public-shell/checkout/');
});

test('signed-out /admin/checkout falls back to public checkout and keeps the plan', async () => {
  const response = await call('/admin/checkout?plan=grow', null);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), 'https://studio.example/checkout?plan=grow');
});

test('signed-in accounts get the account checkout', async () => {
  assert.equal(await (await call('/admin/checkout', 'au_test')).text(), '/studio-public-shell/admin-checkout/');
});

test('merchant domains and other paths are left alone', async () => {
  assert.equal(await call('/checkout', null, 'shop.example'), null);
  assert.equal(await call('/admin/settings', null), null);
});
