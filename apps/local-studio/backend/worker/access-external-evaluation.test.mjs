import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIssuerSigningKey, importIssuerSigningKey } from '@inneranimalmedia/agentsam-identity/oauth/issuer-keys';
import { handleAccessExternalEvaluation, deploymentConfig, signDecision } from './access-external-evaluation.js';

const team = await importIssuerSigningKey(await generateIssuerSigningKey({ kid: 'team' }));
const ours = await importIssuerSigningKey(await generateIssuerSigningKey({ kid: 'ours' }));
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

async function accessToken(payload, signer = team) {
  payload = { iss: 'https://team.example.test', aud: ['test-audience'], ...payload };
  const body = `${b64({ alg: 'RS256', kid: 'team' })}.${b64(payload)}`;
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, signer.signingKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString('base64url')}`;
}
const owners = new Set(['owner@example.test']);
const env = { VAULT_MASTER_KEY: 'x', DB: { prepare: () => ({ bind: (id, host, account, app, email) => ({ first: async () => (id === 'conn' && app === 'app' && host === 'machine.example.test' && account === 'owner-account' && owners.has(email) ? { ok: 1 } : null) }) }) } };
const deps = {
  config: { teamDomain: 'team.example.test', audience: 'test-audience', connectionId: 'conn', applicationId: 'app', machineRouteHostname: 'machine.example.test', ownerAccountId: 'owner-account', registrantAccountId: 'acct' },
  signingKey: async () => ours,
  fetchImpl: async () => Response.json(team.publicJwks),
};
const call = async (token) => handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/evaluate', { method: 'POST', body: JSON.stringify({ token }) }), env, deps);
const decision = async (res) => {
  const [h, p, s] = (await res.json()).token.split('.');
  const key = await crypto.subtle.importKey('jwk', ours.publicJwks.keys[0], { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  assert.equal(await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, Buffer.from(s, 'base64url'), Buffer.from(`${h}.${p}`)), true);
  return JSON.parse(Buffer.from(p, 'base64url'));
};
const exp = () => Math.floor(Date.now() / 1000) + 60;

test('owner is allowed and the nonce is echoed in a signed decision', async () => {
  const out = await decision(await call(await accessToken({ exp: exp(), nonce: 'n1', identity: { email: 'Owner@example.test' } })));
  assert.equal(out.success, true);
  assert.equal(out.nonce, 'n1');
});
test('anyone else gets a signed denial', async () => {
  const out = await decision(await call(await accessToken({ exp: exp(), nonce: 'n2', identity: { email: 'else@example.test' } })));
  assert.equal(out.success, false);
});
test('forged and expired tokens are rejected without a signature', async () => {
  const claims = { exp: exp(), nonce: 'n', identity: { email: 'owner@example.test' } };
  assert.equal((await call(await accessToken(claims, ours))).status, 403);
  assert.equal((await call(await accessToken({ ...claims, exp: 1 }))).status, 403);
  assert.equal((await call('garbage')).status, 403);
});
test('keys endpoint publishes only public material; a portable install has no evaluator by default', async () => {
  const res = await handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/keys'), env, deps);
  const { keys } = await res.json();
  assert.equal(keys[0].kid, 'ours');
  assert.equal('d' in keys[0], false);
  assert.equal(await deploymentConfig(null, 'https://app.example.test'), null);
  assert.equal((await handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/keys'), env, { config: null })).status, 404);
  assert.equal(typeof signDecision, 'function');
});

test('a different account cannot use the same machine route', async () => {
  const response = await handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/evaluate', {
    method: 'POST', body: JSON.stringify({ token: await accessToken({ exp: exp(), nonce: 'different-account', identity: { email: 'owner@example.test' } }) }),
  }), env, { ...deps, config: { ...deps.config, ownerAccountId: 'wrong-account' } });
  assert.equal((await decision(response)).success, false);
});

test('signed tokens for another issuer or audience are rejected', async () => {
  const claims = { exp: exp(), nonce: 'n', identity: { email: 'owner@example.test' } };
  assert.equal((await call(await accessToken({ ...claims, iss: 'https://wrong.example.test' }))).status, 403);
  assert.equal((await call(await accessToken({ ...claims, aud: ['other'] }))).status, 403);
});

test('DB binding must explicitly identify an active Access application and connection', async () => {
  const origin = 'https://app.example.test';
  const manifest = {
    hosts: [{ origin, role: 'production' }], routes: { 'mcp.endpoint': { path: '/mcp' } },
    integrations: { mcp: { plugin_key: 'rc', oauth: { registrant_account_id: 'system' } } },
  };
  const config = { oauth_issuer: origin, oauth_resource: origin + '/mcp', protocol: 'streamable-http',
    scope_source: 'agentsam_tool_capabilities', tool_source: 'v_agentsam_tools_runtime',
    default_scope_policy: 'active_non_mutating_capabilities', execution: { requires_install: true } };
  const access = { enabled: true, team_domain: 'team.cloudflareaccess.com', audience: 'aud',
    connection_id: 'conn', access_application_id: 'app' };
  const fixture = (metadata, connection = true) => ({
    prepare(sql) { return { bind(...args) { return { first: async () => {
      if (sql.includes('identity_oauth_resources')) return { id: 'resource', audience: origin + '/mcp',
        config_json: JSON.stringify(config), metadata_json: JSON.stringify(metadata) };
      assert.deepEqual(args, ['conn', 'app']);
      return connection ? { id: 'conn', account_id: 'owner-account', route_hostname: 'machine.example.test', access_application_id: 'app' } : null;
    } }; } }; },
  });
  assert.equal(await deploymentConfig(fixture({}), origin, manifest), null);
  assert.equal(await deploymentConfig(fixture({ access_external_evaluation: { ...access, team_domain: 'team.cloudflareaccess.com.evil.test' } }), origin, manifest), null);
  assert.equal(await deploymentConfig(fixture({ access_external_evaluation: access }, false), origin, manifest), null);
  assert.equal((await deploymentConfig(fixture({ access_external_evaluation: access }), origin, manifest)).ownerAccountId, 'owner-account');
  assert.equal(await deploymentConfig(fixture({ access_external_evaluation: access }), 'https://other.example.test', manifest), null);
});
