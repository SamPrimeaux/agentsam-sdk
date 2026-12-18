import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { sealVaultSecret, openVaultRow, mintVaultMasterKeyV1, encryptVaultSecret, importVaultMasterKey, sealLegacyIamOauthToken, classifyVaultRow } from '../src/index.js';

test('v2 key ID roundtrip, invalid key, AAD swap, and corrupt format fail closed', async () => {
  const key = mintVaultMasterKeyV1(), other = mintVaultMasterKeyV1();
  const aad = 'acct:service:name';
  const blob = await sealVaultSecret(key, 'fixture', aad);
  assert.match(blob, /^v2:k1-[0-9a-f]{16}:/);
  const row = {secret_value_encrypted: blob};
  assert.deepEqual(await openVaultRow({VAULT_MASTER_KEY:key}, row, aad), {value:'fixture',format:'v2-aad'});
  await assert.rejects(openVaultRow({VAULT_MASTER_KEY:other}, row, aad), {code:'vault_kid_mismatch'});
  await assert.rejects(openVaultRow({VAULT_MASTER_KEY:key}, row, 'other:service:name'), {code:'vault_decrypt_failed'});
  await assert.rejects(openVaultRow({VAULT_MASTER_KEY:key}, {...row,secret_value_encrypted:'v2:bad'}, aad));
  assert.equal((await classifyVaultRow({VAULT_MASTER_KEY:key},row,aad)).status,'canonical_verified');
});

test('authorized legacy reads re-seal with CAS using real SQLite; stale rows cannot clobber new ciphertext', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('CREATE TABLE user_secrets(id TEXT PRIMARY KEY, account_id TEXT, service_name TEXT, secret_name TEXT, is_active INT, secret_value_encrypted TEXT, metadata_json TEXT, updated_at INT)');
  const db = {prepare:sql=>({bind:(...args)=>({run:async()=>sqlite.prepare(sql).run(...args)})})};
  const key = mintVaultMasterKeyV1(), env = {VAULT_MASTER_KEY:key}, aad = 'acct:service:name';
  for (const legacy of [false,true]) {
    const id = legacy?'legacy':'aad', ciphertext = legacy?await sealLegacyIamOauthToken(key,'fixture'):await encryptVaultSecret(await importVaultMasterKey(key),'fixture',aad);
    sqlite.prepare('INSERT INTO user_secrets VALUES (?,?,?,?,?,?,?,0)').run(id,'acct','service','name',1,ciphertext,JSON.stringify({crypto_format:legacy?'hkdf-noaad':'v1-aad',purpose:'fixture'}));
    const row = sqlite.prepare('SELECT * FROM user_secrets WHERE id=?').get(id);
    assert.equal((await openVaultRow(env,row,aad,{db,accountId:'acct'})).value,'fixture');
    const upgraded = sqlite.prepare('SELECT * FROM user_secrets WHERE id=?').get(id);
    assert.match(upgraded.secret_value_encrypted,/^v2:/);
    assert.equal(JSON.parse(upgraded.metadata_json).purpose,'fixture');
    assert.equal((await openVaultRow(env,upgraded,aad)).value,'fixture');
    await openVaultRow(env,row,aad,{db,accountId:'acct'});
    assert.equal(sqlite.prepare('SELECT secret_value_encrypted FROM user_secrets WHERE id=?').get(id).secret_value_encrypted,upgraded.secret_value_encrypted);
  }
  sqlite.close();
});
