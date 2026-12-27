import test from 'node:test';
import assert from 'node:assert/strict';
import {sealVaultRow, openVaultRow, mintVaultMasterKeyV1, classifyVaultRow} from '../src/index.js';

const identity={accountId:'acct',service:'provider',name:'secret'};
const aad='acct:provider:secret';
function row(sealed) {
  return {account_id:'acct',service_name:'provider',secret_name:'secret',
    secret_value_encrypted:sealed.ciphertext,metadata_json:JSON.stringify({crypto_format:sealed.format})};
}
test('legacy writes remain v2 and are readable with an opt-in KMS adapter',async()=>{
  const env={VAULT_MASTER_KEY:mintVaultMasterKeyV1()};
  const sealed=await sealVaultRow(env,{...identity,value:'fixture'});
  assert.equal(sealed.format,'v2-aad');
  const adapter={shouldWrite:async()=>false,open:async()=>{throw Error('KMS must not be used for legacy');}};
  assert.equal((await openVaultRow({...env,ASRUST_VAULT_CUSTODY:adapter},row(sealed),aad,{accountId:'acct'})).value,'fixture');
});
test('KMS writer is account scoped, and an unavailable KMS never falls back to legacy',async()=>{
  const env={VAULT_MASTER_KEY:mintVaultMasterKeyV1(),ASRUST_VAULT_CUSTODY:{
    shouldWrite:async id=>id==='acct',
    seal:async()=>{throw Error('fixture outage');}
  }};
  await assert.rejects(sealVaultRow(env,{...identity,value:'fixture'}),/fixture outage/);
  const sealed=await sealVaultRow(env,{...identity,accountId:'other',value:'fixture'});
  assert.equal(sealed.format,'v2-aad');
});
test('KMS prefix and metadata fail closed, use context and never decrypt during an audit',async()=>{
  let opens=0;
  const adapter={shouldWrite:async()=>true,seal:async()=> 'asrust:v1:fixture',open:async()=>{opens++;return 'fixture';}};
  const env={VAULT_MASTER_KEY:mintVaultMasterKeyV1(),ASRUST_VAULT_CUSTODY:adapter};
  const sealed=await sealVaultRow(env,{...identity,value:'fixture'});
  assert.equal(sealed.format,'asrust-v1');
  assert.equal((await classifyVaultRow(env,row(sealed),aad)).status,'custody_probe_required');
  assert.equal(opens,0);
  await assert.rejects(openVaultRow(env,row(sealed),aad,{accountId:'other'}),/vault_kms_context_invalid/);
  await assert.rejects(openVaultRow(env,{...row(sealed),metadata_json:'{"crypto_format":"v2-aad"}'},aad,{accountId:'acct'}),/vault_kms_payload_invalid/);
  const legacy=await sealVaultRow({VAULT_MASTER_KEY:env.VAULT_MASTER_KEY},{...identity,value:'fixture'});
  await assert.rejects(openVaultRow(env,{...row(sealed),secret_value_encrypted:legacy.ciphertext},aad,{accountId:'acct'}),/vault_kms_payload_invalid/);
  await assert.rejects(openVaultRow({VAULT_MASTER_KEY:env.VAULT_MASTER_KEY},row(sealed),aad,{accountId:'acct'}),/vault_kms_unavailable/);
  assert.equal((await openVaultRow(env,row(sealed),aad,{accountId:'acct'})).value,'fixture');
  assert.equal(opens,1);
});
