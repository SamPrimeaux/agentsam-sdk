import assert from 'node:assert/strict';
import test from 'node:test';
import { createAgentSamRcMcpDispatch } from './rc-mcp-dispatch.js';

test('canonical RC product handles OAuth/DCR before legacy MCP dispatch', async () => {
  const calls = [];
  const dispatch = createAgentSamRcMcpDispatch({
    productContext: { loginPath: '/login' },
    productHandler: async (request, _env, context) => {
      const pathname = new URL(request.url).pathname;
      calls.push({ lane: 'product', pathname, loginPath: context.loginPath });
      if (pathname === '/oauth/mcp/register') return Response.json({ client_id: 'agentsam_dcr_fixture' }, { status: 201 });
      return null;
    },
    legacyDispatch: async (request) => {
      const pathname = new URL(request.url).pathname;
      calls.push({ lane: 'legacy', pathname });
      return Response.json({ client_id: 'mcpc_legacy_fixture' }, { status: 201 });
    },
  });

  const registered = await dispatch(new Request('https://agentsam.example.test/oauth/mcp/register'), {}, {});
  assert.equal(registered.status, 201);
  assert.equal((await registered.json()).client_id, 'agentsam_dcr_fixture');

  const fallback = await dispatch(new Request('https://agentsam.example.test/legacy/mcp/health'), {}, {});
  assert.equal(fallback.status, 201);
  assert.equal((await fallback.json()).client_id, 'mcpc_legacy_fixture');
  assert.deepEqual(calls, [
    { lane: 'product', pathname: '/oauth/mcp/register', loginPath: '/login' },
    { lane: 'product', pathname: '/legacy/mcp/health', loginPath: '/login' },
    { lane: 'legacy', pathname: '/legacy/mcp/health' },
  ]);
});
