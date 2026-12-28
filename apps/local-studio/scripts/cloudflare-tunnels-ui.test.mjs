import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { handleCloudflareTunnelsRoute, loadCloudflareTunnels } from '../backend/worker/cloudflare-tunnels.js';

const require = createRequire(new URL('../package.json', import.meta.url));
const React = require('react');
const { createRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');
const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL('../frontend/src/components/runtime/CloudflareTunnelsPage.tsx', import.meta.url))],
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  packages: 'external', define: { 'import.meta.env.DEV': 'false' },
}).outputFiles[0].text;
const module = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
const { CloudflareTunnelsPage } = module.exports;
const h = React.createElement;
const accountId = 'a'.repeat(32);
const id = '11111111-1111-1111-1111-111111111111';
const provider = (result, info = null) => Response.json({ success: true, result, result_info: info });
const tunnel = { id, account_tag: accountId, name: 'Internal service', status: 'healthy', config_src: 'cloudflare',
  conns_active_at: '2026-12-24T00:00:00Z', connections: [] };

test('tunnel page uses actual session route for inventory, controlled detail, provider partial failure and account repair', async () => {
  const dom = new JSDOM('<main></main>', { url: 'https://studio.fixture.net/admin/build?view=tunnels' });
  const previous = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let mode = 'connected';
  const calls = [];
  let selectedId;
  function Harness() {
    const [selected, setSelected] = React.useState();
    return h(CloudflareTunnelsPage, { returnTo: '/admin/build?view=tunnels', selectedTunnel: selected,
      onSelectTunnel: (value) => { selectedId = value; setSelected(value); } });
  }
  const root = createRoot(dom.window.document.querySelector('main'));
  const content = () => dom.window.document.body.textContent;
  const button = label => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
  globalThis.fetch = async (path, init = {}) => {
    const url = new URL(path, dom.window.location.origin);
    calls.push(url.pathname + url.search);
    assert.equal(init.credentials, 'same-origin');
    if (url.pathname === '/api/connections/cloudflare/start') {
      assert.equal(init.method, 'GET');
      assert.equal(url.searchParams.get('return_to'), '/admin/build?view=tunnels');
      assert.equal(url.searchParams.get('capabilities'), 'cloudflare.tunnels');
      // Exercise the existing repair request without opening an OAuth window.
      return Response.json({ ok: false, error: 'fixture_authorize_failure' }, { status: 503 });
    }
    if (url.pathname === '/api/connections/cloudflare/select') {
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(init.body), { account_id: accountId, connection_id: accountId });
      mode = 'connected';
      return Response.json({ ok: true });
    }
    assert.equal(url.pathname, '/api/runtime/cloudflare/tunnels');
    assert.equal(init.cache, 'no-store');
    return handleCloudflareTunnelsRoute(new Request(url), {}, {
      sessionAccount: async () => mode === 'signed-out' ? null : 'owner',
      load: (_env, owner, options) => loadCloudflareTunnels({}, owner, { ...options,
        resolveCredential: async () => mode === 'choose' ? { status: 'configuration_required', accounts: [{ accountIdentifier: accountId, accountLabel: 'Preferred CF' }] }
          : mode === 'disconnected' ? { status: 'authorization_required' }
          : { status: 'ready', bearerToken: 'fixture-private-token', accountId, accountLabel: 'Preferred CF', grantedScopes: ['argotunnel.read'] },
        loadPermissionCatalog: async () => null,
        fetchImpl: async (url, init) => {
          assert.equal(init.method, 'GET');
          const path = new URL(url);
          assert.ok(path.pathname.startsWith('/client/v4/accounts/' + accountId + '/'));
          if (path.pathname.endsWith('/connections')) return Response.json({ success: false, errors: [{ message: 'raw fixture upstream failure' }] }, { status: 403 });
          if (path.pathname.endsWith('/teamnet/routes')) return provider([{ id: '22222222-2222-2222-2222-222222222222', tunnel_id: id, network: '10.20.0.0/16' }]);
          if (path.pathname.endsWith('/cfd_tunnel')) return provider([tunnel], { total_count: 1, per_page: 50 });
          if (path.pathname.endsWith(id)) return provider(tunnel);
          assert.fail('unexpected provider request ' + path.pathname);
        },
      }),
    });
  };
  try {
    await React.act(async () => root.render(h(Harness)));
    assert.match(content(), /Preferred CF/);
    assert.match(content(), /Internal service/);
    assert.match(content(), /Healthy/);
    await React.act(async () => button('Inspect').click());
    assert.equal(selectedId, id);
    assert.ok(calls.some(path => path.includes('tunnel_id=' + id)));
    assert.match(content(), /Connectors/);
    assert.match(content(), /Tunnel access required/);
    assert.match(content(), /10\.20\.0\.0\/16/);
    assert.doesNotMatch(content(), /fixture-private-token|raw fixture upstream failure/);

    mode = 'signed-out';
    await React.act(async () => button('All tunnels').click());
    assert.equal(selectedId, undefined);
    assert.match(content(), /Sign in again/);
    mode = 'choose';
    await React.act(async () => button('Try again').click());
    assert.match(content(), /Choose your Cloudflare account/);
    await React.act(async () => button('Preferred CF').click());
    assert.match(content(), /Internal service/);
    assert.ok(calls.includes('/api/connections/cloudflare/select'));
    mode = 'disconnected';
    await React.act(async () => button('Refresh').click());
    assert.match(content(), /Connect Cloudflare/);
    assert.doesNotMatch(content(), /Internal service/);
    await React.act(async () => button('Connect Cloudflare').click());
    assert.match(content(), /Could not complete this action/);
    assert.ok(calls.some(path => path.startsWith('/api/connections/cloudflare/start?')));
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.fetch = previous.fetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});
