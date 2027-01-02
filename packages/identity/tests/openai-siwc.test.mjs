import test from 'node:test';
import assert from 'node:assert/strict';
import { openAIWebCredentials, openAIAuthorizationUrl, openAINonce, openAITransactionKey, openAIStateCookie, openAIReadBinding, exchangeOpenAIIdentity, OPENAI_ISSUER } from '../src/providers/openai/oauth.js';
import { pkceChallenge, pkceVerifier } from '../src/oauth/pkce.js';

const env = { AGENTSAM_OPENAI_OAUTH_CLIENT_ID: 'oaiapp_test', AGENTSAM_OPENAI_OAUTH_CLIENT_SECRET: 'test secret', AGENTSAM_OPENAI_OAUTH_REDIRECT_URI: 'https://app.example.com/api/oauth/openai/callback' };
const creds = openAIWebCredentials(env);
const issuer = OPENAI_ISSUER;
const doc = { issuer, authorization_endpoint: issuer + '/api/accounts/authorize', token_endpoint: issuer + '/api/accounts/oauth/token', jwks_uri: issuer + '/.well-known/jwks.json', id_token_signing_alg_values_supported: ['RS256'], code_challenge_methods_supported: ['S256'], token_endpoint_auth_methods_supported: ['client_secret_basic'] };
const json = body => Response.json(body);
const verifier = pkceVerifier();
const keyPair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1,0,1]), hash: 'SHA-256' }, true, ['sign','verify']);
const key = { ...await crypto.subtle.exportKey('jwk', keyPair.publicKey), kid: 'key1', alg: 'RS256', use: 'sig' };
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now()/1000);
async function signed(overrides = {}) {
  const body = { iss: issuer, aud: creds.clientId, sub: 'subject-1', nonce: await openAINonce(verifier), email: 'test@example.com', email_verified: true, iat: now, exp: now + 60, ...overrides };
  const input = part({ alg: 'RS256', kid: 'key1' }) + '.' + part(body);
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keyPair.privateKey, new TextEncoder().encode(input));
  return input + '.' + Buffer.from(sig).toString('base64url');
}
function fetcher(token, override = doc) {
  return async (url, init) => {
    assert.equal(init.redirect, 'error');
    if (url.endsWith('/openid-configuration')) return json(override);
    if (url.endsWith('/jwks.json')) return json({ keys: [key] });
    if (url.endsWith('/oauth/token')) {
      assert.equal(init.headers.Authorization, 'Basic ' + btoa('oaiapp_test:test+secret'));
      assert.equal(init.body.get('code_verifier'), verifier);
      assert.equal(init.body.get('redirect_uri'), creds.redirectUri);
      assert.equal(init.body.has('client_secret'), false);
      return json({ id_token: token, access_token: 'not-stored', refresh_token: 'not-stored' });
    }
    throw new Error('unexpected URL');
  };
}
test('configuration fails closed, does not mistake API keys or callback variants for registration', () => {
  assert.equal(openAIWebCredentials({ OPENAI_API_KEY: 'foo' }), null);
  assert.equal(openAIWebCredentials({ ...env, AGENTSAM_OPENAI_OAUTH_REDIRECT_URI: creds.redirectUri + '?next=bad' }), null);
});
test('identity-only authorization and independent browser cookie', async () => {
  const challenge = await pkceChallenge(verifier), nonce = await openAINonce(verifier), binding = 'a'.repeat(43);
  const u = new URL(await openAIAuthorizationUrl(creds, { state: 'state', codeChallenge: challenge, nonce }, fetcher()));
  assert.equal(u.searchParams.get('scope'), 'openid email profile');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(u.searchParams.has('client_secret'), false);
  assert.notEqual(binding, nonce);
  const state = 'openai_' + 'a'.repeat(48);
  const cookie = openAIStateCookie(binding, 600, state).split(';')[0];
  assert.equal(openAIReadBinding(new Request(creds.redirectUri, { headers: { cookie } }), state), binding);
  assert.equal(openAIReadBinding(new Request(creds.redirectUri), state), '');
  assert.equal(openAIReadBinding(new Request(creds.redirectUri, { headers: { cookie: cookie + '; ' + cookie } }), state), '');
  assert.notEqual(await openAITransactionKey(creds, 'app1', state, binding), await openAITransactionKey(creds, 'app2', state, binding));
  assert.notEqual(await openAITransactionKey(creds, 'app1', state, binding, 'session1'), await openAITransactionKey(creds, 'app1', state, binding, 'session2'));
});
test('signature, issuer, registered audience and nonce validated; token credentials discarded', async () => {
  const token = await signed();
  const result = await exchangeOpenAIIdentity(creds, { code: 'code', codeVerifier: verifier }, fetcher(token));
  assert.deepEqual(Object.keys(result).sort(), ['email','name','subject']);
  assert.equal(result.email, 'test@example.com');
  for (const override of [{ iss: 'https://wrong.example' }, { aud: 'oaiapp_wrong' }, { nonce: 'bad' }, { exp: now-1 }]) {
    await assert.rejects(exchangeOpenAIIdentity(creds, { code: 'code', codeVerifier: verifier }, fetcher(await signed(override))));
  }
  const noVerifiedEmail = await exchangeOpenAIIdentity(creds, { code: 'code', codeVerifier: verifier }, fetcher(await signed({ email_verified: false })));
  assert.equal(noVerifiedEmail.email, null);
  const tampered = token.slice(0,-10) + 'AAAAAAAAAA';
  await assert.rejects(exchangeOpenAIIdentity(creds, { code: 'code', codeVerifier: verifier }, fetcher(tampered)));
});
test('discovery refuses external endpoint redirects', async () => {
  await assert.rejects(openAIAuthorizationUrl(creds, { state: 's', codeChallenge: 'c', nonce: 'n' }, fetcher('', { ...doc, token_endpoint: 'https://evil.example/token' })));
});

import { resolveOpenAIAccount } from '../src/providers/openai/account.js';
test('verified email alone cannot claim an account; explicit linking preserves account authority', async () => {
  const user = { id: 'au_test', status: 'active', account_status: 'active', email: 'test@example.com' };
  let linked = null;
  const adapter = {
    findUserByProvider: async () => linked ? { ...user, openai_account_id: linked } : null,
    findUserById: async id => id === user.id ? user : null,
    findOpenAIEmailConflict: async () => true,
    findOpenAIPersonalAccount: async () => 'acct_canonical',
    upsertProviderIdentity: async ({ accountId }) => { linked = accountId; },
    createUser: async () => { throw Error('unexpected signup'); },
  };
  const profile = { subject: 'immutable', email: user.email, name: 'Test' };
  await assert.rejects(resolveOpenAIAccount(adapter, profile), { code: 'openai_explicit_link_required' });
  assert.equal(linked, null);
  const result = await resolveOpenAIAccount(adapter, profile, { linkUserId: user.id });
  assert.equal(result.accountId, 'acct_canonical');
  await assert.rejects(resolveOpenAIAccount(adapter, profile, { linkUserId: 'other' }), { code: 'openai_identity_conflict' });
  assert.equal((await resolveOpenAIAccount(adapter, profile)).user.id, user.id);
});
