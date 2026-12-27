import test from 'node:test';
import assert from 'node:assert/strict';
import { generateIssuerSigningKey, importIssuerSigningKey } from '@inneranimalmedia/agentsam-identity/oauth/issuer-keys';
import { handleAccessExternalEvaluation, manifestConfig, signDecision } from './access-external-evaluation.js';

const team = await importIssuerSigningKey(await generateIssuerSigningKey({ kid: 'team' }));
const ours = await importIssuerSigningKey(await generateIssuerSigningKey({ kid: 'ours' }));
const b64 = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');

async function accessToken(payload, signer = team) {
  const body = `${b64({ alg: 'RS256', kid: 'team' })}.${b64(payload)}`;
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, signer.signingKey, new TextEncoder().encode(body));
  return `${body}.${Buffer.from(sig).toString('base64url')}`;
}
const owners = new Set(['owner@example.test']);
const env = { VAULT_MASTER_KEY: 'x', DB: { prepare: () => ({ bind: (_host, email) => ({ first: async () => (owners.has(email) ? { ok: 1 } : null) }) }) } };
const deps = {
  config: { teamDomain: 'team.example.test', machineRouteHostname: 'machine.example.test', registrantAccountId: 'acct' },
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
test('keys endpoint publishes only public material; shipped manifest is complete', async () => {
  const res = await handleAccessExternalEvaluation(new Request('https://app.example.test/api/access/keys'), env, deps);
  const { keys } = await res.json();
  assert.equal(keys[0].kid, 'ours');
  assert.equal('d' in keys[0], false);
  assert.ok(manifestConfig());
  assert.equal(manifestConfig({}), null);
  assert.equal(typeof signDecision, 'function');
});
