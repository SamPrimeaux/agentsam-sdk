import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { handleCloudflareRuntimeRoute, loadCloudflareWorkers } from '../backend/worker/cloudflare-runtime.js';

const require = createRequire(new URL('../package.json', import.meta.url));
const React = require('react');
const { createRoot } = require('react-dom/client');
const { JSDOM } = require('jsdom');
const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL('../frontend/src/components/runtime/WorkersResourcePage.tsx', import.meta.url))],
  tsconfig: fileURLToPath(new URL('../frontend/tsconfig.json', import.meta.url)),
  bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic',
  packages: 'external', define: { 'import.meta.env.DEV': 'false' },
}).outputFiles[0].text;
const module = { exports: {} };
new Function('require', 'module', 'exports', compiled)(require, module, module.exports);
const { WorkersResourcePage } = module.exports;
const h = React.createElement;
const accountId = 'a'.repeat(32);
const worker = { id: 'w1', name: 'hello-world', observability: { enabled: true } };
const provider = (result, result_info = null) => Response.json({ success: true, result, result_info });

test('Workers page uses the authenticated runtime route for inventory, controlled detail and account repair', async () => {
  const dom = new JSDOM('<main></main>', { url: 'https://studio.fixture.net/admin/build?view=workers' });
  const previous = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch, act: globalThis.IS_REACT_ACT_ENVIRONMENT };
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let mode = 'connected';
  let selectedId;
  const calls = [];
  const upstreamCalls = [];
  function Harness() {
    const [selected, setSelected] = React.useState();
    return h(WorkersResourcePage, { returnTo: '/admin/build?view=workers', selectedWorker: selected,
      onSelectWorker: (value) => { selectedId = value; setSelected(value); } });
  }
  const root = createRoot(dom.window.document.querySelector('main'));
  const content = () => dom.window.document.body.textContent;
  const button = label => [...dom.window.document.querySelectorAll('button')].find(item => item.textContent.trim() === label);
  globalThis.fetch = async (path, init = {}) => {
    const url = new URL(path, dom.window.location.origin);
    calls.push(url.pathname + url.search);
    assert.equal(init.credentials, 'same-origin');
    if (url.pathname === '/api/connections/cloudflare/select') {
      assert.equal(init.method, 'POST');
      assert.deepEqual(JSON.parse(init.body), { account_id: accountId, connection_id: accountId });
      mode = 'connected';
      return Response.json({ ok: true });
    }
    assert.equal(url.pathname, '/api/runtime/cloudflare/workers');
    return handleCloudflareRuntimeRoute(new Request(url), {}, {
      sessionAccount: async () => mode === 'signed-out' ? null : 'owner',
      loadWorkers: (_env, owner, options) => loadCloudflareWorkers({}, owner, { ...options,
        resolveCredential: async () => mode === 'choose'
          ? { status: 'configuration_required', accounts: [{ accountIdentifier: accountId, accountLabel: 'Fixture Cloudflare account' }] }
          : { status: 'ready', accountId, accountLabel: 'Fixture Cloudflare account', bearerToken: 'fixture-never-to-ui' },
        loadPermissionCatalog: async () => null,
        assessAuthorization: () => ({ status: 'authorized' }),
        fetchImpl: async (input, init) => {
          const path = new URL(input);
          upstreamCalls.push(path.pathname);
          assert.ok(path.pathname.startsWith('/client/v4/accounts/' + accountId + '/'));
          assert.ok(['GET', 'POST'].includes(init.method ?? 'GET'));
          if (path.pathname.endsWith('/workers/workers')) return provider([worker], { total_count: 1, total_pages: 1 });
          if (path.pathname.endsWith('/workers/workers/w1')) return provider(worker);
          if (path.pathname.endsWith('/workers/scripts/hello-world/deployments')) return provider({ deployments: [{ id: 'dep1', versions: [{ version_id: 'v1', percentage: 100 }] }] });
          if (path.pathname.endsWith('/workers/observability/issues')) return provider([{ id: 'i1', service: 'hello-world', status: 'active', count: 3 }]);
          assert.fail('Unexpected upstream path ' + path.pathname);
        },
      }),
    });
  };
  try {
    await React.act(async () => root.render(h(Harness)));
    assert.match(content(), /Fixture Cloudflare account/);
    assert.match(content(), /Worker inventory/);
    assert.match(content(), /hello-world/);
    await React.act(async () => button('Inspect hello-world').click());
    assert.equal(selectedId, worker.id);
    assert.match(content(), /Deployments/);
    assert.match(content(), /dep1/);
    assert.match(content(), /v1 · 100%/);
    assert.match(content(), /Observability issues/);
    assert.match(content(), /i1/);
    assert.doesNotMatch(content(), /fixture-never-to-ui/);
    assert.deepEqual(calls, ['/api/runtime/cloudflare/workers?page=1', '/api/runtime/cloudflare/workers?worker=w1']);
    assert.equal(upstreamCalls.length, 4);

    mode = 'signed-out';
    await React.act(async () => button('All Workers').click());
    assert.equal(selectedId, undefined);
    assert.match(content(), /Sign in again/);
    assert.doesNotMatch(content(), /hello-world|dep1/);
    mode = 'choose';
    await React.act(async () => button('Try again').click());
    await React.act(async () => button('Fixture Cloudflare account').click());
    assert.match(content(), /hello-world/);
    assert.ok(calls.includes('/api/connections/cloudflare/select'));
  } finally {
    await React.act(async () => root.unmount());
    dom.window.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.fetch = previous.fetch;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.act;
  }
});
