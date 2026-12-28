import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIssuerSigningKey, importIssuerSigningKey } from '@inneranimalmedia/agentsam-identity/oauth/issuer-keys';
import { handleAccessExternalEvaluation, deploymentConfig, signDecision } from './access-external-evaluation.js';

const team = await importIssuerSigningKey(await generateIssuerSigningKey({ kid: 'team' }));
const ours = await importIssuerSigningKey(await generateIssuerSigningKey({ kid: 'ours' }));
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

async function accessToken(payload, signer = team) {
  const body = `${b64({ alg: 'RS256', kid: 'team' })}.${b64(payload)}`;
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, signer.signingKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString('base64url')}`;
}
const owners = new Set(['owner@example.test']);
const env = { VAULT_MASTER_KEY: 'x', DB: { prepare: () => ({ bind: (host, account, email) => ({ first: async () => (host === 'machine.example.test' && account === 'owner-account' && owners.has(email) ? { ok: 1 } : null) }) }) } };
const deps = {
  config: { teamDomain: 'team.example.test', machineRouteHostname: 'machine.example.test', ownerAccountId: 'owner-account', registrantAccountId: 'acct' },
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
  assert.equal(deploymentConfig(), null);
  assert.equal(deploymentConfig({ AGENTSAM_ACCESS_EXTERNAL_EVALUATION: '{bad' }), null);
  assert.equal((await handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/keys'), env)).status, 404);
  assert.equal(typeof signDecision, 'function');
});

test('an explicit evaluator configuration scopes the verified team and machine to a single account', async () => {
  const config = { team_domain: 'team.cloudflareaccess.com', machine_route_hostname: 'custom.example.test', owner_account_id: 'acct-123' };
  const from = value => deploymentConfig({ AGENTSAM_ACCESS_EXTERNAL_EVALUATION: JSON.stringify(value) });
  assert.equal(from({ ...config, owner_account_id: '' }), null);
  assert.equal(from({ ...config, team_domain: 'team.cloudflareaccess.com.evil.test' }), null);
  assert.equal(from({ ...config, machine_route_hostname: 'https://custom.example.test' }), null);
  assert.equal(from(config).ownerAccountId, 'acct-123');
  const response = await handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/evaluate', {
    method: 'POST', body: JSON.stringify({ token: await accessToken({ exp: exp(), nonce: 'different-account', identity: { email: 'owner@example.test' } }) }),
  }), env, { ...deps, config: { ...deps.config, ownerAccountId: 'wrong-account' } });
  assert.equal((await decision(response)).success, false);
});
