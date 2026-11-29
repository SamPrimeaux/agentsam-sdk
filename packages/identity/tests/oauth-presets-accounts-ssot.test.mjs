import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { resolveOAuthCredentialLane } from '../src/oauth/credentials.js';
import { resolveGoogleExchangeSecret } from '../src/oauth/goaude.js';
import { IdentityProviders } from '../src/contracts/provider.js';
import { loadIdentityProviders, normalizeProviderTemplateId } from '../../../src/features/resolve.js';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATION = path.join(PKG, 'src/migrations/0001_identity_core.sql');

describe('identity OAuth presets + accounts SSOT', () => {
  it('migration declares accounts as SSOT before account_identities', () => {
    const sql = fs.readFileSync(MIGRATION, 'utf8');
    assert.match(sql, /CREATE TABLE IF NOT EXISTS accounts/);
    assert.match(sql, /account_identities[`']?\s+is IdP linkage only/i);
    assert.match(sql, /never the account SSOT/i);
    const accountsAt = sql.indexOf('CREATE TABLE IF NOT EXISTS accounts');
    const identitiesAt = sql.indexOf('CREATE TABLE IF NOT EXISTS account_identities');
    assert.ok(accountsAt >= 0 && identitiesAt > accountsAt);
  });

  it('provider catalog includes google_desktop + cloudflare', () => {
    const providers = loadIdentityProviders();
    const ids = providers.map((p) => p.id);
    assert.ok(ids.includes('google_desktop'));
    assert.ok(ids.includes('cloudflare'));
    assert.ok(IdentityProviders.includes('google_desktop'));
    assert.equal(normalizeProviderTemplateId('google-desktop'), 'google_desktop');
  });

  it('resolves google_desktop and cloudflare credential lanes', () => {
    const desktop = resolveOAuthCredentialLane(
      { GOOGLE_DESKTOP_CLIENT_ID: 'desk.apps.googleusercontent.com' },
      'google_desktop',
    );
    assert.equal(desktop?.lane, 'byok_google_desktop');
    assert.equal(desktop?.provider, 'google_desktop');

    const cf = resolveOAuthCredentialLane(
      { CLOUDFLARE_OAUTH_CLIENT_ID: 'cf-client' },
      'cloudflare',
    );
    assert.equal(cf?.lane, 'byok_cloudflare');
    assert.equal(cf?.clientSecret, '');
  });

  it('AgentSam Desktop identity and CLI Google Cloud use only their matching secrets', () => {
    const env = {
      GOOGLE_AGENT_DESKTOP_CLIENT_ID: 'agent.apps.googleusercontent.com',
      GOOGLE_AGENT_DESKTOP_CLIENT_SECRET: 'agent-secret',
      GOOGLE_DESKTOP_CLIENT_ID: 'cli.apps.googleusercontent.com',
      GOOGLE_DESKTOP_CLIENT_SECRET: 'cli-secret',
      GOOGLE_CLIENT_ID: 'web.apps.googleusercontent.com',
      GOOGLE_CLIENT_SECRET: 'web-secret',
    };
    const agent = resolveGoogleExchangeSecret(env, 'agent.apps.googleusercontent.com');
    assert.equal(agent.mode, 'agent_desktop_public_pkce');
    assert.equal(agent.clientSecret, 'agent-secret');
    const cli = resolveGoogleExchangeSecret(env, 'cli.apps.googleusercontent.com');
    assert.equal(cli.mode, 'desktop_public_pkce');
    assert.equal(cli.clientSecret, 'cli-secret');
    assert.equal(resolveGoogleExchangeSecret(env, 'web.apps.googleusercontent.com').mode, 'unknown_client');
  });

  it('desktop exchange secret resolution prefers public PKCE', () => {
    const resolved = resolveGoogleExchangeSecret(
      { GOOGLE_DESKTOP_CLIENT_ID: 'desk.apps.googleusercontent.com' },
      'desk.apps.googleusercontent.com',
    );
    assert.equal(resolved.mode, 'desktop_public_pkce');
    assert.equal(resolved.clientSecret, null);
  });

  it('rejects a client id shared by both desktop credential lanes', () => {
    const resolved = resolveGoogleExchangeSecret({
      GOOGLE_AGENT_DESKTOP_CLIENT_ID: 'same.apps.googleusercontent.com',
      GOOGLE_AGENT_DESKTOP_CLIENT_SECRET: 'agent-secret',
      GOOGLE_DESKTOP_CLIENT_ID: 'same.apps.googleusercontent.com',
      GOOGLE_DESKTOP_CLIENT_SECRET: 'cli-secret',
    }, 'same.apps.googleusercontent.com');
    assert.equal(resolved.mode, 'ambiguous_client');
    assert.equal(resolved.clientSecret, null);
  });
});
