// Opt-in integration against the actual private, locally-built ASRust Worker.
// No deploy, no network service, no real account or credentials. Requires an
// explicit checkout and installed generated protobuf / Miniflare dependencies.
import assert from 'node:assert/strict';
import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createAsrustVaultCustody, sealVaultRow, openVaultRow, mintVaultMasterKeyV1 } from '../../packages/agentsam-vault/src/index.js';
import { withAsrustVaultCustody, provisionCanaryCustody } from '../../apps/local-studio/backend/worker/asrust-vault-host.js';
const checkout=process.env.ASRUST_CHECKOUT;
if (!checkout) throw Error('ASRUST_CHECKOUT required (build locally first)');
const root=resolve(checkout);
const imports=async p=>import(pathToFileURL(p).href);
const miniflareRoot=resolve(process.env.ASRUST_MINIFLARE_CHECKOUT || root);
const {Miniflare,convertV4MiniflareOptions}=await imports(join(miniflareRoot,'node_modules/miniflare/dist/src/index.js'));
const protobuf=await imports(join(root,'packages/asrust-proto-ts/node_modules/@bufbuild/protobuf/dist/esm/index.js'));
const schemas=await imports(join(root,'packages/asrust-proto-ts/dist/gen/agentsam/asrust/kms/v1/kms_pb.js'));
const dir=await mkdtemp(join(tmpdir(),'agentsam-vault-asrust-'));
process.chdir(root);
const mf=new Miniflare(convertV4MiniflareOptions({
 modules:[{type:'ESModule',path:'build/index.js'},{type:'CompiledWasm',path:'build/index_bg.wasm'}],
 compatibilityDate:'2026-09-27',d1Databases:{DB:'vault-fixture'},resourcePersistencePath:dir,
 bindings:{ASRUST_KMS_ROOTS:JSON.stringify({active:'fixture',keys:{fixture:randomBytes(32).toString('base64')}})}
}));
try {
 const db=await mf.getD1Database('DB');
 const ddl=[
  'CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT)',
  'CREATE TABLE code_repositories(id TEXT,account_id TEXT,is_active INTEGER)',
  'CREATE TABLE terminal_instances(id TEXT,account_id TEXT)',
  'CREATE TABLE terminal_connections(id TEXT,instance_id TEXT,account_id TEXT)',
  'CREATE TABLE agentsam_agent_run(id TEXT,account_id TEXT,status TEXT,cancel_requested INTEGER)',
  'CREATE TABLE agentsam_api_credentials(id TEXT PRIMARY KEY,account_id TEXT,credential_hash TEXT,prefix TEXT,authority_type TEXT,client_type TEXT,subject_type TEXT,subject_id TEXT,scopes_json TEXT,created_at_unix INTEGER,expires_at_unix INTEGER,revoked_at_unix INTEGER,parent_credential_id TEXT,agent_run_id TEXT,delegation_max_ttl_seconds INTEGER,last_used_at_unix INTEGER)',
  'CREATE TABLE secret_audit_log(id TEXT PRIMARY KEY,secret_id TEXT,secret_source TEXT,tenant_id TEXT,account_id TEXT,event_type TEXT,triggered_by TEXT,notes TEXT,created_at INTEGER DEFAULT(unixepoch()))',
  "INSERT INTO accounts VALUES ('acct_fixture','active'),('acct_other','active')",
  await readFile(join(root,'migrations/0001_asrust_kms_keys.sql'),'utf8'),
 ];
 await db.batch(ddl.map(x=>db.prepare(x)));
 const token='brk_'+randomBytes(24).toString('hex');
 const restricted='brk_'+randomBytes(24).toString('hex');
 for (const [id,secret,scopes] of [['fixture',token,['kms.keys.create','kms.encrypt','kms.decrypt']],['restricted',restricted,['kms.*']]]) {
  await db.prepare("INSERT INTO agentsam_api_credentials(id,account_id,credential_hash,prefix,authority_type,client_type,subject_type,subject_id,scopes_json,created_at_unix) VALUES (?,'acct_fixture',?,'brk_fixture','service','cli','account','acct_fixture',?,unixepoch())").bind(id,createHash('sha256').update(secret).digest('hex'),JSON.stringify(scopes)).run();
 }
 let credential=token; let writeEnabled=true; let calls=0;
 const custody=createAsrustVaultCustody({
  binding:{fetch:(url,init)=>{calls++;return mf.dispatchFetch(url,init);}},protobuf,schemas,
  profileForAccount:accountId=>({accountId,keyId:'vault_fixture',credential,writeEnabled}),
 });
 const env={ASRUST_VAULT_CUSTODY:custody,VAULT_MASTER_KEY:mintVaultMasterKeyV1()};
 const rowIdentity={accountId:'acct_fixture',service:'provider',name:'token'};
 assert.ok((await custody.provision('acct_fixture')).receiptId);
 const legacy=await sealVaultRow({VAULT_MASTER_KEY:env.VAULT_MASTER_KEY},{...rowIdentity,value:'legacy fixture'});
 const sealed=await sealVaultRow(env,{...rowIdentity,value:'kms fixture'});
 assert.equal(sealed.format,'asrust-v1');assert.doesNotMatch(sealed.ciphertext,/kms fixture/);
 const row={account_id:rowIdentity.accountId,service_name:rowIdentity.service,secret_name:rowIdentity.name,
  secret_value_encrypted:sealed.ciphertext,metadata_json:JSON.stringify({crypto_format:sealed.format})};
 const aad='acct_fixture:provider:token';
 assert.equal((await openVaultRow(env,row,aad,{accountId:'acct_fixture'})).value,'kms fixture');
 assert.equal((await openVaultRow(env,{...row,secret_value_encrypted:legacy.ciphertext,metadata_json:'{"crypto_format":"v2-aad"}'},aad,{accountId:'acct_fixture'})).value,'legacy fixture');
 await assert.rejects(openVaultRow(env,{...row,secret_name:'different'},'acct_fixture:provider:different',{accountId:'acct_fixture'}),/vault_kms_operation_failed/);
 let before=calls; credential=restricted;
 await assert.rejects(sealVaultRow(env,{...rowIdentity,value:'not accepted'}),/vault_kms_authority_denied/);
 assert.equal(calls,before+1); // auth check only; no plaintext crosses the binding
 credential=token;
 await assert.rejects(sealVaultRow(env,{...rowIdentity,accountId:'acct_other',value:'not accepted'}),/vault_kms_authority_denied/);
 writeEnabled=false;
 assert.equal((await openVaultRow(env,row,aad,{accountId:'acct_fixture'})).value,'kms fixture');
 const count=await db.prepare("SELECT COUNT(*) n FROM secret_audit_log WHERE secret_source='asrust_kms'").first();
 assert.ok(count.n>=3);
 const target={service:'openai',name:'agentsam-kms-canary-fixture'};
 const host=withAsrustVaultCustody({
   ASRUST:{fetch:(url,init)=>mf.dispatchFetch(url,init)},VAULT_MASTER_KEY:env.VAULT_MASTER_KEY,
   ASRUST_VAULT_PROFILE:JSON.stringify({version:1,accountId:'acct_fixture',keyId:'vault_canary',
     credential:token,writeEnabled:true,writeTarget:target}),
 },{protobuf,schemas});
 assert.ok((await provisionCanaryCustody(host,'acct_fixture')).receiptId);
 const canary=await sealVaultRow(host,{accountId:'acct_fixture',...target,value:'canary fixture'});
 assert.equal(canary.format,'asrust-v1');
 assert.equal((await sealVaultRow(host,{accountId:'acct_fixture',...target,name:'ordinary',value:'legacy fixture'})).format,'v2-aad');
 assert.equal((await sealVaultRow(host,{accountId:'acct_other',...target,value:'other fixture'})).format,'v2-aad');
 assert.equal((await openVaultRow(host,{account_id:'acct_fixture',service_name:target.service,
   secret_name:target.name,secret_value_encrypted:canary.ciphertext,metadata_json:'{"crypto_format":"asrust-v1"}'},
   'acct_fixture:'+target.service+':'+target.name,{accountId:'acct_fixture'})).value,'canary fixture');
 await assert.rejects(provisionCanaryCustody(host,'acct_other'),/vault_kms_profile_unavailable/);
 console.log('PASS actual private ASRust binding: scoped provisioning, encrypt/decrypt, legacy coexistence, AAD, cross-account and wildcard rejection, read after write opt-out.');
} finally { await mf.dispose(); await rm(dir,{recursive:true,force:true}); }
