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
