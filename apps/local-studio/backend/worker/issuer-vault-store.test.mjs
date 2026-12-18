import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createHostedIssuerVaultStore } from './issuer-vault-store.js';
import { createHostedConsentStateStore } from '../../../../packages/identity/src/oauth/account-owned-d1-store.js';
import { createIssuerKeyManager } from '../../../../packages/identity/src/oauth/issuer-keys.js';
import { deriveVaultPurposeKey } from '../../../../packages/agentsam-vault/src/crypto/aes-gcm.js';

const issuer='https://issuer.example.test';
const root='v1.'+Buffer.alloc(32,9).toString('base64');
const otherRoot='v1.'+Buffer.alloc(32,8).toString('base64');
function fixture(t) {
  const sqlite=new DatabaseSync(':memory:');
  t.after(()=>sqlite.close());
  sqlite.exec(`
    CREATE TABLE user_secrets (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, secret_name TEXT NOT NULL,
      secret_value_encrypted TEXT NOT NULL, secret_type TEXT, kind TEXT NOT NULL, description TEXT, service_name TEXT,
      is_active INTEGER DEFAULT 1, metadata_json TEXT DEFAULT '{}', updated_at INTEGER DEFAULT 0,
      UNIQUE(account_id, secret_name, service_name));
    CREATE TABLE oauth_state_nonces (id TEXT PRIMARY KEY, user_id TEXT, provider TEXT NOT NULL,
      state_hash TEXT NOT NULL, metadata_json TEXT, expires_at INTEGER NOT NULL, consumed_at INTEGER, created_at INTEGER);
  `);
  const db={prepare(sql) { const st=sqlite.prepare(sql); return {bind(...p) { return {
    async first(){return st.get(...p) ?? null;},
    async run(){const r=st.run(...p);return {success:true,meta:{changes:Number(r.changes)}};},
  };}};}};
  return {sqlite,db};
}
const opts={root,accountId:'system_dcr',deploymentId:'deployment-a',issuer};
test('issuer provisioning is durable, concurrent-safe and encrypted; wrong root fails closed',async t=>{
  const {db,sqlite}=fixture(t);
  const one=await createHostedIssuerVaultStore(db,opts);
  const two=await createHostedIssuerVaultStore(db,opts);
  const a=createIssuerKeyManager({issuer,store:one}), b=createIssuerKeyManager({issuer,store:two});
  const [x,y]=await Promise.all([a.resolve({provisionIfMissing:true}),b.resolve({provisionIfMissing:true})]);
  assert.equal(x.activeKid,y.activeKid);
  assert.equal((await a.resolve()).activeKid,x.activeKid);
  const rows=sqlite.prepare('SELECT * FROM user_secrets').all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].service_name,'agentsam-identity-issuer');
  assert.equal(rows[0].kind,'credential_bundle');
  assert.equal(rows[0].account_id,'system_dcr');
  assert.ok(!rows[0].secret_value_encrypted.includes('privateJwk'));
  assert.ok(!rows[0].secret_value_encrypted.includes(x.activeKid));
  assert.equal(x.signingKey.extractable,false);
  const wrong=await createHostedIssuerVaultStore(db,{...opts,root:otherRoot});
  await assert.rejects(wrong.read());
  const independent=await createHostedIssuerVaultStore(db,{...opts,deploymentId:'deployment-b'});
  assert.equal(await independent.read(),null);
  sqlite.prepare('UPDATE user_secrets SET is_active=0').run();
  await assert.rejects(a.resolve({provisionIfMissing:true}),/issuer_vault_record_invalid/);
});
test('rotation retains the previous public key, requires the expected kid and rejects stale rotation',async t=>{
  const {db}=fixture(t);
  const store=await createHostedIssuerVaultStore(db,opts);
  let now=1000;
  const manager=createIssuerKeyManager({issuer,store,now:()=>now});
  const old=await manager.resolve({provisionIfMissing:true});
  const msg=new TextEncoder().encode('signed-before-rotation');
  const sig=await crypto.subtle.sign('RSASSA-PKCS1-v1_5',old.signingKey,msg);
  const next=await manager.rotate({expectedKid:old.activeKid});
  assert.notEqual(next.activeKid,old.activeKid);
  assert.deepEqual(next.publicJwks.keys.map(k=>k.kid),[next.activeKid,old.activeKid]);
  const prior=next.publicJwks.keys[1];
  assert.equal(prior.d,undefined);
  const verify=await crypto.subtle.importKey('jwk',prior,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
  assert.equal(await crypto.subtle.verify('RSASSA-PKCS1-v1_5',verify,sig,msg),true);
  await assert.rejects(manager.rotate({expectedKid:old.activeKid}),/rotation_conflict/);
  now+=4201;
  assert.deepEqual((await manager.resolve()).publicJwks.keys.map(k=>k.kid),[next.activeKid]);
});
test('consent protection derives nonextractable, purpose/issuer-separated keys',async()=>{
  const get=(context,purpose)=>deriveVaultPurposeKey(root,{context,purpose,algorithm:'HMAC'});
  const a=await get(issuer,'consent'),b=await get(issuer,'consent'),c=await get(issuer+'-other','consent'),d=await get(issuer,'other');
  const msg=new TextEncoder().encode('consent');
  const sig=await crypto.subtle.sign('HMAC',a,msg);
  assert.equal(a.extractable,false);
  assert.equal(await crypto.subtle.verify('HMAC',b,sig,msg),true);
  assert.equal(await crypto.subtle.verify('HMAC',c,sig,msg),false);
  assert.equal(await crypto.subtle.verify('HMAC',d,sig,msg),false);
});
test('hosted consent consumes once, refuses a different actor/issuer and expired state',async t=>{
  const {db}=fixture(t);
  const store=createHostedConsentStateStore(db);
  const row={digest:'fixture-digest',issuer,actorId:'actor-a',now:1000,expiresAt:1060};
  await store.issue(row);
  assert.equal(await store.consume({...row,actorId:'actor-b'}),false);
  assert.equal(await store.consume({...row,issuer:'https://other.example.test'}),false);
  const both=await Promise.all([store.consume(row),store.consume(row)]);
  assert.deepEqual(both.sort(),[false,true]);
  await store.issue({...row,digest:'expired'});
  assert.equal(await store.consume({...row,digest:'expired',now:1060}),false);
});
