import test from 'node:test';
import assert from 'node:assert/strict';
import { withAsrustVaultCustody, parseVaultCustodyProfile, provisionCanaryCustody } from './asrust-vault-host.js';
import { sealVaultRow, mintVaultMasterKeyV1 } from '@inneranimalmedia/agentsam-vault';
const profile={version:1,accountId:'acct_fixture',keyId:'canary',credential:'brk_fixture',writeEnabled:true,
  writeTarget:{service:'openai',name:'agentsam-kms-canary-fixture'}};
const env={VAULT_MASTER_KEY:mintVaultMasterKeyV1(),ASRUST_VAULT_PROFILE:JSON.stringify(profile)};
const target={accountId:profile.accountId,...profile.writeTarget,value:'disposable fixture'};
test('configured but missing private codec refuses only designated writes; legacy persists',async()=>{
  const host=withAsrustVaultCustody(env,null);
  await assert.rejects(sealVaultRow(host,target),/vault_kms_unavailable/);
  assert.equal((await sealVaultRow(host,{...target,name:'real-provider'})).format,'v2-aad');
  assert.equal((await sealVaultRow(host,{...target,accountId:'other'})).format,'v2-aad');
  await assert.rejects(provisionCanaryCustody(host,'other'),/vault_kms_profile_unavailable/);
  await assert.rejects(provisionCanaryCustody(host,profile.accountId),/vault_kms_unavailable/);
});
test('profile is exact and invalid configuration fails closed',async()=>{
  assert.equal(parseVaultCustodyProfile(undefined),null);
  assert.throws(()=>parseVaultCustodyProfile(JSON.stringify({...profile,writeTarget:{service:'openai',name:'real'}})),/vault_kms_profile_invalid/);
  const host=withAsrustVaultCustody({...env,ASRUST_VAULT_PROFILE:'broken'},null);
  await assert.rejects(sealVaultRow(host,target),/vault_kms_profile_invalid/);
  const unconfigured=withAsrustVaultCustody({VAULT_MASTER_KEY:env.VAULT_MASTER_KEY},null);
  assert.equal((await sealVaultRow(unconfigured,target)).format,'v2-aad');
});
