import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryVaultKeyStore, createVaultKeyManager, mintVaultMasterKeyV1 } from '../src/index.js';

test('provider-managed keys are envelope protected, policy checked and rotatable', async () => {
  const store = createMemoryVaultKeyStore();
  const manager = createVaultKeyManager({ store, rootKey: mintVaultMasterKeyV1() });
  const key = await manager.createKey({ accountId: 'acct_1', name: 'service-api', actor: 'account:acct_1' });
  assert.equal(key.custody_mode, 'provider_managed');
  const sealed = await manager.encrypt({ keyId: key.id, principal: 'account:acct_1', plaintext: 'service-secret', aad: 'service-api' });
  assert.equal(await manager.decrypt({ keyId: key.id, principal: 'account:acct_1', ciphertext: sealed.ciphertext, aad: 'service-api' }), 'service-secret');
  await assert.rejects(() => manager.encrypt({ keyId: key.id, principal: 'account:other', plaintext: 'nope' }), /vault_key_policy_denied/);
  const rotated = await manager.rotateKey({ keyId: key.id, principal: 'account:acct_1' });
  assert.equal(rotated.active_version, 2);
  assert.equal((await store.listAudit()).filter((row) => row.key_id === key.id).length, 4);
});

test('HYOK never receives local key material and delegates lifecycle to custody', async () => {
  const calls = [];
  const store = createMemoryVaultKeyStore();
  const manager = createVaultKeyManager({
    store,
    rootKey: mintVaultMasterKeyV1(),
    custodyAdapters: {
      hyok: {
        async createKey(input) { calls.push(['create', input]); return { externalRef: 'xks://customer/key-1' }; },
        async encrypt() { return 'external-ciphertext'; },
        async decrypt() { return 'external-plaintext'; },
        async rotateKey() { calls.push(['rotate']); return { externalRef: 'xks://customer/key-2' }; },
        async revokeKey() { calls.push(['revoke']); },
      },
    },
  });
  const key = await manager.createKey({ accountId: 'acct_2', name: 'sovereign', custodyMode: 'hyok' });
  const sealed = await manager.encrypt({ keyId: key.id, principal: 'account:acct_2', plaintext: 'never-local' });
  assert.equal(sealed.ciphertext, 'external-ciphertext');
  assert.equal(await manager.decrypt({ keyId: key.id, principal: 'account:acct_2', ciphertext: sealed.ciphertext }), 'external-plaintext');
  await manager.rotateKey({ keyId: key.id, principal: 'account:acct_2' });
  await manager.revokeKey({ keyId: key.id, principal: 'account:acct_2' });
  assert.deepEqual(calls.map(([name]) => name), ['create', 'rotate', 'revoke']);
});
