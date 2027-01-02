import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encryptVaultSecret,
  importVaultMasterKey,
  mintVaultMasterKeyV1,
} from '@inneranimalmedia/agentsam-vault';
import { createAccountProviderCredentialResolver } from './provider-credential-runtime.js';

function makeDb(rows) {
  const updates = [];
  return {
    updates,
    prepare(sql) {
      return {
        bind(...args) {
          return {
            async all() {
              if (!sql.includes('FROM user_secrets')) return { results: [] };
              let found = rows.filter((row) => row.account_id === args[0]
                && String(row.service_name).toLowerCase() === String(args[1]).toLowerCase()
                && row.kind === args[2] && row.is_active === 1);
              if (sql.includes('AND id = ?')) found = found.filter((row) => row.id === args[3]);
              if (sql.includes('AND secret_name = ?')) found = found.filter((row) => row.secret_name === args.at(-1));
              return { results: found.slice(0, 3) };
            },
            async first() {
              if (!sql.includes('FROM user_secrets')) return null;
              return rows.find((row) => row.id === args[0] && row.account_id === args[1]
                && String(row.service_name).toLowerCase() === String(args[2]).toLowerCase()
                && row.is_active === 1) || null;
            },
            async run() { updates.push({ sql, args }); return { meta: { changes: 1 } }; },
          };
        },
      };
    },
  };
}

async function vaultRow({ accountId, id, secretName, provider = 'completeful', value, key }) {
  const aad = `${accountId}:${provider}:${secretName}`;
  return {
    id,
    account_id: accountId,
    secret_name: secretName,
    service_name: provider,
    secret_type: 'api_key',
    kind: 'provider_key',
    is_active: 1,
    expires_at: null,
    scopes_json: '[]',
    metadata_json: JSON.stringify({ key_version: 1, aad_bound: true, last4: value.slice(-4) }),
    secret_value_encrypted: await encryptVaultSecret(await importVaultMasterKey(key), value, aad),
  };
}

test('provider resolver decrypts only the authenticated account credential and records use', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [await vaultRow({ accountId: 'acct_a', id: 'usec_a', secretName: 'capp', value: 'capp_test_account_a', key: masterKey })];
  const DB = makeDb(rows);
  const resolver = createAccountProviderCredentialResolver({ DB, VAULT_MASTER_KEY: masterKey }, 'acct_a');
  const result = await resolver.resolve({
    provider: 'Completeful', accountId: 'acct_a', kind: 'provider_api_key',
    capability: 'commerce.catalog.read', allowEnvironmentFallback: false,
  });
  assert.equal(result.value, 'capp_test_account_a');
  assert.equal(result.source, 'vault');
  assert.equal(result.credentialId, 'usec_a');
  assert.ok(DB.updates.some((update) => update.sql.includes('usage_count')));
});

test('provider resolver cannot unwrap another account credential', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [await vaultRow({ accountId: 'acct_a', id: 'usec_a', secretName: 'capp', value: 'capp_test_account_a', key: masterKey })];
  const resolver = createAccountProviderCredentialResolver({ DB: makeDb(rows), VAULT_MASTER_KEY: masterKey }, 'acct_b');
  const result = await resolver.resolve({
    provider: 'completeful', accountId: 'acct_b', credentialId: 'usec_a',
    kind: 'provider_api_key', allowEnvironmentFallback: false,
  });
  assert.equal(result, null);
});

test('provider resolver requires explicit connection selection when multiple keys exist', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [
    await vaultRow({ accountId: 'acct_a', id: 'usec_a', secretName: 'capp-primary', value: 'capp_test_primary', key: masterKey }),
    await vaultRow({ accountId: 'acct_a', id: 'usec_b', secretName: 'capp-secondary', value: 'capp_test_secondary', key: masterKey }),
  ];
  const resolver = createAccountProviderCredentialResolver({ DB: makeDb(rows), VAULT_MASTER_KEY: masterKey }, 'acct_a');
  await assert.rejects(
    () => resolver.resolve({ provider: 'completeful', kind: 'provider_api_key', allowEnvironmentFallback: false }),
    /provider_connection_required/,
  );
  const selected = await resolver.resolve({
    provider: 'completeful', kind: 'provider_api_key', connectionId: 'usec_b', allowEnvironmentFallback: false,
  });
  assert.equal(selected.value, 'capp_test_secondary');
  assert.equal(selected.connectionId, 'usec_b');
});

test('Vault denies a webhook signing secret even when mislabeled as an API key', async () => {
  const masterKey = mintVaultMasterKeyV1();
  const rows = [await vaultRow({ accountId: 'acct_a', id: 'usec_wrong', secretName: 'wrong', provider: 'openai', value: ['whsec', 'fixture_only'].join('_'), key: masterKey })];
  const DB = makeDb(rows);
  const resolver = createAccountProviderCredentialResolver({ DB, VAULT_MASTER_KEY: masterKey }, 'acct_a');
  await assert.rejects(resolver.resolve({ provider: 'openai', kind: 'provider_api_key' }), { code: 'provider_credential_wrong_kind' });
  assert.ok(!DB.updates.some((update) => update.sql.includes('usage_count')));
});
