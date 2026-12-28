import assert from 'node:assert/strict';
import test from 'node:test';
import { loadCloudflareTunnels, handleCloudflareTunnelsRoute } from './cloudflare-tunnels.js';

const accountId = 'a'.repeat(32);
const otherAccount = 'b'.repeat(32);
const tunnelId = '11111111-1111-1111-1111-111111111111';
const otherTunnel = '22222222-2222-2222-2222-222222222222';
const connectorId = '33333333-3333-3333-3333-333333333333';
const routeId = '44444444-4444-4444-4444-444444444444';
const authToken = 'owner-oauth-token';
const credential = { status: 'ready', source: 'oauth_connection', accountId,
  accountLabel: 'Authorized account', bearerToken: authToken, grantedScopes: ['argotunnel.read'] };
const options = {
  resolveCredential: async () => credential,
  loadPermissionCatalog: async () => null,
  assessAuthorization: () => ({ status: 'authorized' }),
};
const provider = (result, result_info = null) => Response.json({ success: true, result, result_info });
const denied = (status) => Response.json({ success: false, errors: [{ code: 1000, message: 'raw upstream error ' + authToken }] }, { status });
const activeTunnel = { id: tunnelId, account_tag: accountId, name: 'Tunnel A', status: 'healthy',
  config_src: 'cloudflare', conns_active_at: '2026-12-22T00:00:00Z',
  connections: [{ origin_ip: '10.0.0.1', id: connectorId }],
  tunnel_secret: 'never-return-secret', metadata: { secret: 'never-return-secret' } };

test('inventory uses selected session OAuth account and read-only client, returns a page and safe metadata', async () => {
  let resolution;
  const response = await loadCloudflareTunnels({ CLOUDFLARE_API_TOKEN: 'platform-token', CLOUDFLARE_ACCOUNT_ID: otherAccount }, 'tenant-a', {
    ...options, page: 2,
    resolveCredential: async (opts) => { resolution = opts; return credential; },
    fetchImpl: async (url, init) => {
      const path = new URL(url);
      assert.equal(path.pathname, '/client/v4/accounts/' + accountId + '/cfd_tunnel');
      assert.equal(path.searchParams.get('page'), '2');
      assert.equal(path.searchParams.get('is_deleted'), 'false');
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers.Authorization, 'Bearer ' + authToken);
      return provider([activeTunnel, { id: otherTunnel, account_tag: otherAccount }, { id: otherTunnel, deleted_at: '2020-01-01' }], { page: 2, per_page: 50, total_count: 150 });
    },
  });
  assert.equal(resolution.ownerId, 'tenant-a');
  assert.equal(resolution.authMode, 'oauth');
  assert.equal(resolution.capabilityId, 'cloudflare.tunnels');
  assert.equal(response.inventory.state, 'ready');
  assert.equal(response.inventory.tunnels.length, 1);
  assert.equal(response.inventory.next_page, 3);
  assert.equal(response.inventory.tunnels[0].connection_count, 1);
  assert.equal(response.inventory.tunnels[0].status, 'healthy');
  const raw = JSON.stringify(response);
  assert.doesNotMatch(raw, /never-return-secret|origin_ip|owner-oauth-token|platform-token|10\.0\.0\.1/);
});

test('selected tunnel details expose only scoped connector and CIDR route metadata', async () => {
  const requests = [];
  const response = await loadCloudflareTunnels({}, 'tenant-a', {
    ...options, tunnelId, fetchImpl: async (url, init) => {
      const path = new URL(url);
      assert.equal(init.method, 'GET');
      assert.equal(init.redirect, 'error');
      assert.ok(path.pathname.startsWith('/client/v4/accounts/' + accountId + '/'));
      requests.push(path.pathname);
      if (path.pathname.endsWith('/connections')) return provider([{
        id: connectorId, arch: 'linux_arm64', version: '2026.1',
        conns: [{ colo_name: 'DFW', origin_ip: '10.0.0.1', is_pending_reconnect: true }],
        token: 'never-return-secret',
      }]);
      if (path.pathname.endsWith('/teamnet/routes')) {
        assert.equal(path.searchParams.get('tunnel_id'), tunnelId);
        return provider([
          { id: routeId, tunnel_id: tunnelId, network: '10.20.0.0/16', virtual_network_name: 'Private' },
          { id: otherTunnel, tunnel_id: otherTunnel, network: '192.0.2.0/24' },
        ]);
      }
      return provider(activeTunnel);
    },
  });
  assert.equal(requests.length, 3);
  assert.equal(response.detail.state, 'ready');
  assert.deepEqual(response.detail.connectors.rows[0].locations, ['DFW']);
  assert.equal(response.detail.connectors.rows[0].pending_reconnect, 1);
  assert.equal(response.detail.routes.rows.length, 1);
  assert.equal(response.detail.routes.rows[0].network, '10.20.0.0/16');
  assert.doesNotMatch(JSON.stringify(response), /never-return-secret|10\.0\.0\.1|192\.0\.2\.0/);
});

test('foreign tunnel result fails closed before connector and route calls', async () => {
  let requests = 0;
  const response = await loadCloudflareTunnels({}, 'tenant-a', {
    ...options, tunnelId, fetchImpl: async () => { requests++; return provider({ ...activeTunnel, account_tag: otherAccount }); },
  });
  assert.equal(requests, 1);
  assert.equal(response.detail.state, 'repair');
  assert.equal(response.detail.repair.kind, 'not_found');
});

test('known insufficient capability and missing user grant do not probe provider or fall back to platform token', async () => {
  const noFetch = async () => assert.fail('must not call upstream');
  const denied = await loadCloudflareTunnels({}, 'tenant-a', {
    ...options, fetchImpl: noFetch,
    assessAuthorization: () => ({ status: 'needs_authorization', missing_scopes: ['argotunnel.read'] }),
  });
  assert.equal(denied.connection.repair.kind, 'add_permission');
  assert.equal(denied.connection.repair.connection_id, accountId);
  const disconnected = await loadCloudflareTunnels({ CLOUDFLARE_API_TOKEN: 'platform-token', CLOUDFLARE_ACCOUNT_ID: otherAccount }, 'tenant-b', { fetchImpl: noFetch });
  assert.equal(disconnected.connection.repair.kind, 'connect');
});

test('read-only permission catalog scope supports GET without requesting write scope', async () => {
  const scopes = ['argotunnel.read', 'argotunnel.write', 'teams-connector-cloudflared.read', 'teams-connector-cloudflared.write'];
  const catalog = { capabilities: [{ id: 'cloudflare.tunnels', label: 'Tunnel', scopes }], availableScopes: new Set(scopes) };
  const response = await loadCloudflareTunnels({}, 'tenant-a', {
    resolveCredential: async () => credential,
    loadPermissionCatalog: async () => catalog,
    fetchImpl: async (_url, init) => {
      assert.equal(init.method, 'GET');
      return provider([activeTunnel]);
    },
  });
  assert.equal(response.inventory.state, 'ready');
  const unrelated = await loadCloudflareTunnels({}, 'tenant-a', {
    resolveCredential: async () => ({ ...credential, grantedScopes: ['workers-scripts.read'] }),
    loadPermissionCatalog: async () => catalog,
    fetchImpl: async () => assert.fail('unrelated scope cannot read tunnel'),
  });
  assert.equal(unrelated.connection.repair.kind, 'add_permission');
});

test('multi-account and expired grant produce repair states and expose no tokens', async () => {
  const choose = await loadCloudflareTunnels({}, 'tenant-a', {
    ...options, resolveCredential: async () => ({ status: 'configuration_required', accounts: [{ accountIdentifier: accountId, accountLabel: 'A', token: authToken }] }),
    fetchImpl: async () => assert.fail('must select first'),
  });
  assert.equal(choose.connection.repair.kind, 'choose_account');
  assert.deepEqual(choose.connection.repair.accounts, [{ id: accountId, label: 'A' }]);
  assert.doesNotMatch(JSON.stringify(choose), /owner-oauth-token/);
  const reconnect = await loadCloudflareTunnels({}, 'tenant-a', {
    ...options, resolveCredential: async () => ({ status: 'authorization_required', error: 'cloudflare_reconnect_required' }),
  });
  assert.equal(reconnect.connection.repair.kind, 'reconnect');
});

test('provider partial failures leave detail and successful independent metadata available', async () => {
  const response = await loadCloudflareTunnels({}, 'tenant-a', {
    ...options, tunnelId, fetchImpl: async (url) => {
      const pathname = new URL(url).pathname;
      if (pathname.endsWith('/connections')) return denied(403);
      if (pathname.endsWith('/teamnet/routes')) return provider([]);
      return provider(activeTunnel);
    },
  });
  assert.equal(response.detail.state, 'ready');
  assert.equal(response.detail.connectors.repair.kind, 'add_permission');
  assert.equal(response.detail.routes.state, 'ready');
  assert.doesNotMatch(JSON.stringify(response), /raw upstream error|owner-oauth-token/);
});

test('malformed successful provider inventory is a retry state, not an empty list', async () => {
  const response = await loadCloudflareTunnels({}, 'tenant-a', { ...options, fetchImpl: async () => provider({ unexpected: true }) });
  assert.equal(response.inventory.state, 'repair');
  assert.equal(response.inventory.repair.kind, 'retry');
});

test('HTTP route requires authenticated session, rejects mutations and account override / malformed queries', async () => {
  const endpoint = 'https://studio.test/api/runtime/cloudflare/tunnels';
  const load = async () => assert.fail('must not load');
  assert.equal(await handleCloudflareTunnelsRoute(new Request(endpoint + '/other'), {}, {}), null);
  assert.equal((await handleCloudflareTunnelsRoute(new Request(endpoint, { method: 'POST' }), {}, { load })).status, 405);
  assert.equal((await handleCloudflareTunnelsRoute(new Request(endpoint), {}, { load })).status, 401);
  for (const query of ['?account_id=' + otherAccount, '?tunnel_id=../x', '?page=0', '?page=1&page=2', '?page=1001', '?page=1&tunnel_id=' + tunnelId]) {
    assert.equal((await handleCloudflareTunnelsRoute(new Request(endpoint + query), {}, { sessionAccount: async () => 'tenant-a', load })).status, 400, query);
  }
  const result = await handleCloudflareTunnelsRoute(new Request(endpoint + '?tunnel_id=' + tunnelId), {}, {
    sessionAccount: async () => 'tenant-b',
    load: async (_env, ownerId, options) => {
      assert.equal(ownerId, 'tenant-b');
      assert.equal(options.tunnelId, tunnelId);
      return { ok: true };
    },
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get('cache-control'), 'private, no-store');
});
