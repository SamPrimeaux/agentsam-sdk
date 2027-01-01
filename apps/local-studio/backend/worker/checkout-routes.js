/**
 * Public pricing/checkout and the signed-in checkout.
 * A signed-out visitor is never sent into /admin: /admin/checkout falls back
 * to the public /checkout with the same query. Shells are data-free pre-renders.
 */
export const CHECKOUT_SHELLS = Object.freeze({
  '/pricing': 'pricing',
  '/checkout': 'checkout',
  '/admin/checkout': 'admin-checkout',
});

export async function serveCheckoutRoute(request, env, { resolveUser, hosts }) {
  const url = new URL(request.url);
  const pathname = url.pathname.length > 1 ? url.pathname.replace(/\/$/, '') : url.pathname;
  if (!Object.hasOwn(CHECKOUT_SHELLS, pathname)) return null;
  // Merchant custom domains own their own /pricing and /checkout.
  if (!hosts.includes(url.hostname)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;

  if (pathname === '/admin/checkout' && !(await resolveUser())) {
    return new Response(null, { status: 302, headers: {
      location: new URL('/checkout' + url.search, url.origin).toString(),
      'cache-control': 'private, no-store',
    } });
  }
  const asset = new URL('/studio-public-shell/' + CHECKOUT_SHELLS[pathname] + '/', url);
  const shell = await env.ASSETS.fetch(new Request(asset, { method: 'GET' }));
  if (!shell.ok) {
    return Response.json({ ok: false, error: 'checkout_shell_unavailable' }, { status: 503 });
  }
  const headers = new Headers(shell.headers);
  headers.set('content-type', 'text/html; charset=utf-8');
  headers.set('cache-control', 'private, no-store');
  headers.delete('content-length');
  return new Response(request.method === 'HEAD' ? null : shell.body, { status: 200, headers });
}
