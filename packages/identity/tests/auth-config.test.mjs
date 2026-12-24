import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENTSAM_AUTH_CONTRACT,
  PLATFORM_ACCOUNT_ISSUER,
  buildApiAuthorizationHeaders,
  resolveApiKey,
  resolveBridgeKey,
  resolveIamOrigin,
  CANONICAL_AGENTSAM_HOST_ORIGIN,
  CANONICAL_AGENTSAM_LOGIN_URL,
  CANONICAL_AGENTSAM_SIGNUP_URL,
  resolveAgentsamHostOrigin,
  buildAgentsamLoginUrl,
  buildAgentsamSignupUrl,
} from '../src/contracts/auth-config.js';

describe('auth configuration contract', () => {
  it('prefers canonical IAM_OAUTH_ISSUER over IAM_ORIGIN', () => {
    assert.equal(
      resolveIamOrigin({
        IAM_ORIGIN: 'https://legacy.example.test/',
        IAM_OAUTH_ISSUER: 'https://canonical.example.test/',
      }),
      'https://canonical.example.test',
    );
  });

  it('accepts IAM_ORIGIN as migration-only fallback', () => {
    assert.equal(resolveIamOrigin({ IAM_ORIGIN: 'https://legacy.example.test/' }), 'https://legacy.example.test');
  });

  it('falls back to the canonical platform account issuer when env is unset', () => {
    assert.equal(resolveIamOrigin({}), PLATFORM_ACCOUNT_ISSUER);
  });

  it('resolves only AGENTSAM_API_KEY for delegated account API auth', () => {
    assert.equal(resolveApiKey({ AGENTSAM_API_KEY: 'aak_new' }), 'aak_new');
    assert.equal(resolveApiKey({ AGENTSAM_SDK_KEY: 'sdk_old' }), '');
    assert.equal(AGENTSAM_AUTH_CONTRACT.apiKey.durableStore, 'agentsam_api_credentials');
  });

  it('never aliases bridge machine trust to an account API key', () => {
    assert.equal(
      resolveBridgeKey({ AGENTSAM_BRIDGE_KEY: 'bridge_machine', AGENTSAM_API_KEY: 'aak_user' }),
      'bridge_machine',
    );
    assert.equal(resolveBridgeKey({ AGENTSAM_API_KEY: 'aak_user' }), '');
    assert.equal(AGENTSAM_AUTH_CONTRACT.bridge.userAuth, false);
  });

  it('builds Bearer authorization only for aak_ API keys', () => {
    assert.deepEqual(buildApiAuthorizationHeaders('aak_abc', { Accept: 'application/json' }), {
      Accept: 'application/json',
      Authorization: 'Bearer aak_abc',
    });
    assert.throws(() => buildApiAuthorizationHeaders('bridge_machine'), /AGENTSAM_API_KEY_required/);
  });
});

describe('canonical AgentSam host (Sam decision 2026-12-24)', () => {
  it('defaults to the canonical hosted installation, no host picking', () => {
    assert.equal(resolveAgentsamHostOrigin({}), 'https://agentsam.inneranimalmedia.com');
    assert.equal(CANONICAL_AGENTSAM_HOST_ORIGIN, 'https://agentsam.inneranimalmedia.com');
    assert.equal(buildAgentsamLoginUrl(), 'https://agentsam.inneranimalmedia.com/auth/login?next=/agentsam');
    assert.equal(buildAgentsamSignupUrl(), 'https://agentsam.inneranimalmedia.com/auth/signup?next=/agentsam');
    assert.equal(CANONICAL_AGENTSAM_LOGIN_URL, buildAgentsamLoginUrl());
    assert.equal(new URL(CANONICAL_AGENTSAM_SIGNUP_URL).searchParams.get('next'), '/agentsam');
  });

  it('self-host override wins via explicit host or AGENTSAM_HOST_ORIGIN', () => {
    assert.equal(resolveAgentsamHostOrigin({ AGENTSAM_HOST_ORIGIN: 'https://studio.example.test/' }), 'https://studio.example.test');
    assert.equal(resolveAgentsamHostOrigin({ AGENTSAM_HOST_ORIGIN: 'https://env.example.test' }, 'https://flag.example.test'), 'https://flag.example.test');
    assert.equal(buildAgentsamLoginUrl({ hostOrigin: 'https://studio.example.test' }), 'https://studio.example.test/auth/login?next=/agentsam');
    assert.equal(buildAgentsamSignupUrl({ env: { AGENTSAM_HOST_ORIGIN: 'https://studio.example.test' } }), 'https://studio.example.test/auth/signup?next=/agentsam');
  });

  it('invalid override and open-redirect next fail closed', () => {
    assert.throws(() => resolveAgentsamHostOrigin({ AGENTSAM_HOST_ORIGIN: 'not a url' }), /agentsam_host_origin_invalid/);
    assert.throws(() => buildAgentsamLoginUrl({ next: '//evil.example.test' }), /agentsam_auth_next_invalid/);
  });
});
