import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveStudioGoalsCliAccount } from './studio-goals-auth.js';

const request = (token = 'fixture') => new Request('https://agentsam.inneranimalmedia.com/api/agent-control/v1/runs', {
  headers: { authorization: `Bearer ${token}` },
});

function fixture({ activeAccount = true } = {}) {
  const env = {
    IAM_OAUTH_ISSUER: 'https://issuer.example',
    DB: {
      prepare(sql) {
        assert.match(sql, /SELECT id FROM accounts/);
        return { bind(id) { return { async first() { return activeAccount ? { id } : null; } }; } };
      },
    },
  };
  const fetchImpl = async (url, init) => {
    assert.equal(String(url), 'https://issuer.example/api/sdk/context');
    assert.equal(init.headers.authorization, 'Bearer fixture');
    assert.equal(init.redirect, 'manual');
    return Response.json({
      auth_type: 'agentsam_api_key',
      owner_account_id: 'account_fixture',
      tokenPermissions: ['account:read', 'agentsam:context', 'models:invoke'],
    });
  };
  return { env, fetchImpl };
}

test('AgentSam account OAuth sessions remain authorized for the control plane', async () => {
  const { env } = fixture();
  const fetchImpl = async () => Response.json({ auth_type: 'agentsam_browser_oauth', owner_account_id: 'account_fixture' });
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, fetchImpl), 'account_fixture');
});

test('scoped AgentSam API keys with context and model-invocation grants can use the control plane', async () => {
  const { env, fetchImpl } = fixture();
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, fetchImpl), 'account_fixture');
});

test('API keys without both required grants and unrelated OAuth clients are rejected', async () => {
  const { env } = fixture();
  for (const permissions of [
    ['account:read'],
    ['agentsam:context'],
    ['models:invoke'],
    ['account:read', 'terminal:exec:local'],
  ]) {
    const fetchImpl = async () => Response.json({
      auth_type: 'agentsam_api_key', owner_account_id: 'account_fixture', tokenPermissions: permissions,
    });
    assert.equal(await resolveStudioGoalsCliAccount(request(), env, fetchImpl), null);
  }
  const foreign = async () => Response.json({ auth_type: 'mcp_oauth', owner_account_id: 'account_fixture', tokenPermissions: ['*'] });
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, foreign), null);
});

test('inactive account records remain denied even with valid token permissions', async () => {
  const { env, fetchImpl } = fixture({ activeAccount: false });
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, fetchImpl), null);
});


test('CLI account resolution rejects redirects without following them', async () => {
  const { env } = fixture();
  let calls = 0;
  const fetchImpl = async (_url, init) => {
    calls += 1;
    assert.equal(init.redirect, 'manual');
    return new Response(null, {
      status: 302,
      headers: { location: 'https://attacker.example/collect' },
    });
  };
  assert.equal(await resolveStudioGoalsCliAccount(request(), env, fetchImpl), null);
  assert.equal(calls, 1);
});
