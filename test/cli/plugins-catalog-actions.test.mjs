import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeCatalog, renderCatalog, installCatalogPlugin, connectCatalogPlugin, disconnectCatalogPlugin, catalogState,
} from '../../src/commands/plugins-catalog.js';

const body = {
  ok: true,
  platformPlugins: [
    { id: 'plg_a', pluginKey: 'alpha', name: 'Alpha', description: 'first', authType: 'oauth', installed: false, setupStatus: 'not_installed', connectable: true },
    { id: 'plg_b', pluginKey: 'beta', name: 'Beta', authType: 'oauth', installed: true, setupStatus: 'requires_connection' },
    { id: 'plg_c', pluginKey: 'gamma', name: 'Gamma', authType: 'oauth', installed: true, setupStatus: 'connected' },
    { id: 'plg_d', pluginKey: 'delta', name: 'Delta', authType: 'none', installed: true, setupStatus: 'configured' },
  ],
  plugins: [{ id: 'plg_a', pluginKey: 'alpha', name: 'duplicate' }],
};

test('catalog rows carry install/auth state and de-duplicate', () => {
  const rows = normalizeCatalog(body);
  assert.deepEqual(rows.map((r) => [r.plugin_key, r.state]), [['alpha', 'available'], ['beta', 'needs_auth'], ['gamma', 'connected'], ['delta', 'installed']]);
  assert.equal(catalogState({ installed: false, authType: 'oauth' }), 'available');
  const text = renderCatalog(rows);
  assert.match(text, /@alpha\s+Alpha\s+available/);
  assert.match(text, /agentsam plugins install <key>/);
});

function fakeFetch(log, { connectAfter = 1 } = {}) {
  let polls = 0;
  return async (url, init = {}) => {
    const path = new URL(url).pathname;
    log.push(`${init.method || 'GET'} ${path}${init.body ? ' ' + init.body : ''}`);
    assert.equal(init.headers.authorization, 'Bearer tok');
    const reply = (payload, status = 200) => ({ ok: status < 400, status, json: async () => payload });
    if (path === '/api/plugins/install') return reply({ ok: true, pluginId: 'plg_a', status: 'requires_connection' }, 201);
    if (path === '/api/plugins/plg_a/oauth/start') return reply({ ok: true, authorize_url: 'https://auth.example/start', status: 'authorization_required' });
    if (path === '/api/plugins/plg_a/oauth/disconnect') return reply({ ok: true, disconnected: true });
    if (path === '/api/plugins/catalog') {
      polls += 1;
      const connected = polls >= connectAfter;
      return reply({ ok: true, platformPlugins: [{ id: 'plg_a', pluginKey: 'alpha', name: 'Alpha', authType: 'oauth', installed: true, setupStatus: connected ? 'connected' : 'requires_connection' }] });
    }
    return reply({ ok: false, error: 'not_found' }, 404);
  };
}

test('connect installs, starts OAuth, and waits for the catalog to report connected', async () => {
  const log = [];
  const ctx = { token: 'tok', origin: 'https://host.example' };
  const plugin = normalizeCatalog(body)[0];
  const opened = [];
  const result = await connectCatalogPlugin(ctx, plugin, { timeoutMs: 5_000 }, {
    fetchImpl: fakeFetch(log), open: async (url) => opened.push(url), sleep: async () => {},
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 'connected');
  assert.deepEqual(opened, ['https://auth.example/start']);
  assert.match(log[0], /POST \/api\/plugins\/install \{"plugin_key":"alpha"\}/);
  assert.match(log[1], /POST \/api\/plugins\/plg_a\/oauth\/start/);
});

test('install and disconnect use the account routes; failures keep the server error code', async () => {
  const log = [];
  const ctx = { token: 'tok', origin: 'https://host.example' };
  const plugin = normalizeCatalog(body)[0];
  assert.equal((await installCatalogPlugin(ctx, plugin, { fetchImpl: fakeFetch(log) })).status, 'requires_connection');
  assert.equal((await disconnectCatalogPlugin(ctx, { ...plugin, installed: true }, { fetchImpl: fakeFetch(log) })).status, 'disconnected');
  assert.equal((await disconnectCatalogPlugin(ctx, plugin, { fetchImpl: fakeFetch(log) })).status, 'not_connected');
  await assert.rejects(() => installCatalogPlugin(ctx, { ...plugin, plugin_key: 'x' }, { fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({ ok: false, error: 'plugin_catalog_entry_not_found' }) }) }), /plugin_catalog_entry_not_found/);
});
