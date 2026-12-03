import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CREDENTIAL_AUTHORITY,
  CREDENTIAL_KINDS,
  normalizeCredentialRecord,
  createProviderRegistry,
  createCredentialResolver,
  makeCredentialRef,
  mintVaultMasterKeyV1,
  parseVaultMasterKeyBytes,
  importVaultMasterKey,
} from '../src/index.js';

describe('agentsam-vault contracts', () => {
  it('keeps authority lanes distinct', () => {
    assert.equal(CREDENTIAL_AUTHORITY.vaultMasterKey, 'VAULT_MASTER_KEY');
    assert.equal(CREDENTIAL_AUTHORITY.agentsamApiKey, 'AGENTSAM_API_KEY');
    assert.equal(CREDENTIAL_AUTHORITY.agentsamApiKeyPrefix, 'aak_');
    assert.equal(CREDENTIAL_AUTHORITY.bridgeKey, 'AGENTSAM_BRIDGE_KEY');
  });

  it('rejects plaintext-looking credential_ref', () => {
    assert.throws(() =>
      normalizeCredentialRecord({
        id: 'c1',
        owner_type: 'user',
        owner_id: 'u1',
        kind: CREDENTIAL_KINDS.PROVIDER_API_KEY,
        label: 'OpenAI',
        credential_ref: 'sk-live-abc',
        status: 'active',
        created_at: '1',
        updated_at: '1',
      }),
    );
  });

  it('provider registry drives UI fields', () => {
    const reg = createProviderRegistry();
    assert.ok(reg.get('openai')?.fields?.[0]?.type === 'secret');
    assert.ok(reg.get('meta')?.credential.kind === CREDENTIAL_KINDS.PROVIDER_API_KEY);
    assert.ok(reg.get('meta')?.capabilities.includes('models'));
    assert.equal(reg.get('completeful')?.credential.kind, CREDENTIAL_KINDS.PROVIDER_API_KEY);
    assert.ok(reg.get('completeful')?.capabilities.includes('commerce.catalog.read'));
    assert.ok(reg.listByKind(CREDENTIAL_KINDS.OAUTH_CONNECTION).some((p) => p.id === 'cloudflare'));
  });

  it('resolver prefers vault over env', async () => {
    const resolver = createCredentialResolver({
      env: { OPENAI_API_KEY: 'sk-env' },
      async lookupVaultMeta() {
        return { ref: makeCredentialRef({ id: 'usec_1' }), last4: 'xyz1' };
      },
      async unwrap() {
        return 'sk-vault';
      },
    });
    const hit = await resolver.resolve({ provider: 'openai' });
    assert.equal(hit.source, 'vault');
    assert.equal(hit.value, 'sk-vault');
  });

  it('passes account, connection and capability scope through vault lookup', async () => {
    let lookup = null;
    let unwrapped = null;
    const resolver = createCredentialResolver({
      allowEnvironmentFallback: false,
      env: { COMPLETEFUL_API_KEY: 'must-not-fallback' },
      async lookupVaultMeta(query) {
        lookup = query;
        return { ref: 'usec_account_owned', credentialId: 'usec_account_owned', connectionId: 'usec_account_owned', last4: 'aff6' };
      },
      async unwrap(ref, query) { unwrapped = { ref, query }; return 'capp_test_account_owned'; },
    });
    const hit = await resolver.resolve({
      provider: 'Completeful', accountId: 'acct_1', connectionId: 'usec_account_owned',
      kind: 'provider_api_key', capability: 'commerce.catalog.read',
    });
    assert.equal(lookup.accountId, 'acct_1');
    assert.equal(lookup.provider, 'completeful');
    assert.equal(lookup.connectionId, 'usec_account_owned');
    assert.equal(unwrapped.ref, 'usec_account_owned');
    assert.equal(unwrapped.query.capability, 'commerce.catalog.read');
    assert.equal(hit.source, 'vault');
    assert.equal(hit.connectionId, 'usec_account_owned');
    assert.equal(hit.accountId, 'acct_1');
    assert.equal(hit.value, 'capp_test_account_owned');
  });

  it('does not use environment fallback when disabled per request', async () => {
    const resolver = createCredentialResolver({ env: { OPENAI_API_KEY: 'sk-env' } });
    assert.equal(await resolver.resolve({ provider: 'openai', allowEnvironmentFallback: false }), null);
  });

  it('requires versioned 32-byte VAULT_MASTER_KEY', async () => {
    assert.throws(() => parseVaultMasterKeyBytes('not-a-key'), /INVALID_FORMAT/);
    assert.throws(() => parseVaultMasterKeyBytes('v1.YQ=='), /INVALID_LENGTH/);
    const minted = mintVaultMasterKeyV1();
    assert.match(minted, /^v1\./);
    const bytes = parseVaultMasterKeyBytes(minted);
    assert.equal(bytes.byteLength, 32);
    const key = await importVaultMasterKey(minted);
    assert.ok(key);
  });
});
