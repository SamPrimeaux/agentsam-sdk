import assert from 'node:assert/strict';
import test from 'node:test';
import app from '../../agentsam.app.json' with { type: 'json' };
import { createAgentSamRcMcpFetch } from './rc-mcp-dispatch.js';
import { handleAgentSamRcProduct } from './rc-product-host.js';

const origin = app.hosts.find(host => host.role === 'production').origin;

test('internal OAuth requests preserve public issuer failures and retired routes without network fallback', async () => {
  const mcpFetch = createAgentSamRcMcpFetch({
    origin, env: {}, productContext: {},
    routes: { oauth: { legacy: { register: '/mcp-oauth/register' } } },
    fetcher: () => assert.fail('unexpected network fallback'),
  });
  for (const [path, status] of [
    ['/.well-known/oauth-authorization-server', 503],
    ['/oauth/mcp/register', 503], ['/oauth/mcp/authorize', 503],
    ['/oauth/mcp/token', 503], ['/mcp-oauth/register', 410],
  ]) {
    const request = new Request(origin + path, { method: /register|token/.test(path) ? 'POST' : 'GET' });
    const internal = await mcpFetch(request);
    const external = await handleAgentSamRcProduct(request, {}, {});
    assert.equal(internal.status, status, path);
    assert.equal(internal.status, external.status, path);
    assert.deepEqual(await internal.json(), await external.json(), path);
  }
});

test('unowned same-worker MCP routes still reach the legacy Local Studio adapter', async () => {
  const calls = [];
  const mcpFetch = createAgentSamRcMcpFetch({
    origin, env: {}, productContext: {},
    routes: { oauth: { legacy: { register: '/legacy/local/register' } } },
    legacyDispatch: async (request, _env, context) => {
      calls.push({ pathname: new URL(request.url).pathname, context });
      return Response.json({ source: 'legacy-local-studio' }, { status: 201 });
    },
    fetcher: () => assert.fail('unowned local route escaped to network fetch'),
  });
  for (const path of ['/legacy/local/register', '/mcp', '/.well-known/oauth-protected-resource/mcp']) {
    const response = await mcpFetch(new Request(origin + path, { method: path.includes('register') ? 'POST' : 'GET' }));
    assert.equal(response.status, 201, path);
    assert.deepEqual(await response.json(), { source: 'legacy-local-studio' }, path);
  }
  assert.deepEqual(calls.map((call) => call.pathname), [
    '/legacy/local/register', '/mcp', '/.well-known/oauth-protected-resource/mcp',
  ]);
});

test('RC issuer failures never fall through to the legacy authorization adapter', async () => {
  let legacyCalls = 0;
  const mcpFetch = createAgentSamRcMcpFetch({
    origin, env: {}, productContext: {},
    legacyDispatch: async () => {
      legacyCalls += 1;
      return Response.json({ ok: true, source: 'legacy' }, { status: 200 });
    },
    fetcher: () => assert.fail('RC issuer failure escaped to network fetch'),
  });
  const response = await mcpFetch(new Request(origin + '/.well-known/oauth-authorization-server'));
  assert.equal(response.status, 503);
  assert.equal(legacyCalls, 0);
});
