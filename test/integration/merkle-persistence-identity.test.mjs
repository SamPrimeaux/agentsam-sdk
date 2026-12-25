import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { resolveMerklePersistenceIdentity, verifyMerkleStorageAccount, authorizeMerkleStorage, runMerklePersist } from '../../src/commands/merkle-persist.js';

async function gitFixture(t, remote = null) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'agentsam-merkle-identity-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  if (remote) execFileSync('git', ['-C', root, 'remote', 'add', 'origin', remote]);
  return root;
}

test('Merkle persistence identity uses authenticated session + Git provider identity', async (t) => {
  const root = await gitFixture(t, 'git@github.com:SamPrimeaux/agentsam-sdk.git');
  const identity = resolveMerklePersistenceIdentity(root, {
    session: { account_id: 'au_test' },
    projectConfig: { repository: { id: 'local:should-not-win' } },
  });
  assert.deepEqual(identity, {
    accountId: 'au_test',
    repositoryId: 'github:samprimeaux/agentsam-sdk',
    repositoryIdentitySource: 'git',
  });
});

test('local repositories fall back to committed project identity', async (t) => {
  const root = await gitFixture(t);
  const identity = resolveMerklePersistenceIdentity(root, {
    session: { account_id: 'au_test' },
    projectConfig: { repository: { id: 'local:fixture-repository' } },
  });
  assert.equal(identity.repositoryId, 'local:fixture-repository');
  assert.equal(identity.repositoryIdentitySource, 'project_manifest');
});

test('Merkle persistence refuses unauthenticated ownership', async (t) => {
  const root = await gitFixture(t, 'https://github.com/SamPrimeaux/agentsam-sdk.git');
  assert.throws(() => resolveMerklePersistenceIdentity(root, { session: null }), /agentsam_login_required_for_merkle_persistence/);
});

test('Merkle persistence CLI has no account/repository ownership env shortcuts', async () => {
  const source = await fs.readFile(new URL('../../src/commands/merkle-persist.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /AGENTSAM_ACCOUNT_ID|AGENTSAM_REPOSITORY_ID|--account-id|--repository-id/);
});

test('remote storage requires live account match, no cached identity fallback', async () => {
  await assert.rejects(verifyMerkleStorageAccount('acct_a', '.', { contextLoader: async () => ({ authenticated: false, account_id: 'acct_a' }) }), /unverified/);
  await assert.rejects(verifyMerkleStorageAccount('acct_a', '.', { contextLoader: async () => ({ authenticated: true, account_id: 'acct_b' }) }), /mismatch/);
  assert.deepEqual(await verifyMerkleStorageAccount('acct_a', '.', { contextLoader: async () => ({ authenticated: true, account_id: 'acct_a' }) }), { account_id: 'acct_a' });
  await assert.rejects(runMerklePersist(['missing.json']), /explicit_wrangler_config_required/);
  await assert.rejects(runMerklePersist(['missing.json','--wrangler-config','explicit.json']), /explicit_storage_account_required/);
});

test('private operator policy matches both account and physical storage destination', async (t) => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'agentsam-merkle-policy-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const policyPath = path.join(dir,'policy.json');
  const wrangler = { config_path: '/customer/wrangler.json', environment: null, storage_bucket: 'customer', database_name: 'customer-db' };
  assert.throws(() => authorizeMerkleStorage('a',wrangler,{policyPath}), /private_storage_policy_required/);
  await fs.writeFile(policyPath, JSON.stringify({ schema: 'agentsam.merkle.storage.v1', destinations: [{ account_id: 'a', ...wrangler }] }), { mode: 0o600 });
  authorizeMerkleStorage('a',wrangler,{policyPath});
  assert.throws(() => authorizeMerkleStorage('b',wrangler,{policyPath}), /destination_not_authorized/);
  assert.throws(() => authorizeMerkleStorage('a',{...wrangler,storage_bucket:'platform'},{policyPath}), /destination_not_authorized/);
});
