import test from 'node:test';
import assert from 'node:assert/strict';
import { API_PROVIDERS } from '../../src/commands/models.js';
import { providerCredentialSpec } from '../../src/lib/provider-credentials.js';

test('Meta Model API is registered in the credential-scoped model inventory', () => {
  const provider = API_PROVIDERS.find((row) => row.id === 'meta');
  assert.ok(provider);
  assert.equal(provider.credential, 'MODEL_API_KEY');
  assert.equal(providerCredentialSpec('muse')?.provider, 'meta');
  assert.deepEqual(providerCredentialSpec('meta')?.envAliases, ['MUSE_API_KEY']);
});
