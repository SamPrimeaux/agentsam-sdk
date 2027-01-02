import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {writeVaultSecret} from "./vault-secret-write.js";
function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE agentsam_service_registry(service_name TEXT PRIMARY KEY,kind TEXT,metadata_json TEXT); CREATE TABLE user_secrets(id TEXT PRIMARY KEY,account_id TEXT,secret_name TEXT,service_name TEXT,secret_value_encrypted TEXT,secret_type TEXT,kind TEXT,description TEXT,is_active INTEGER,created_at INTEGER,updated_at INTEGER,metadata_json TEXT,UNIQUE(account_id,secret_name,service_name));");
  for (const service of ["google","gemini","cloudflare","cloudflare_r2"]) sqlite.prepare("INSERT INTO agentsam_service_registry VALUES (?,'ai_provider','{}')").run(service);
  const env={DB:{prepare(sql){const stmt=sqlite.prepare(sql);return {bind(...args){return {first(){return stmt.get(...args)||null;},run(){return {meta:{changes:stmt.run(...args).changes}};}};}};}}};
  const auditEvents=[];
  const deps={json:(body,status=200)=>({body,status}), sealVaultRow:async(_env,{value})=>({ciphertext:"sealed:"+value,keyVersion:1,format:"test"}),audit:async(_env,event)=>auditEvents.push(event),last4:v=>v.slice(-4),vaultAction:{replace:(service,name)=>service+":"+name},STUDIO_VAULT_ACTOR:"test"};
  const calls=[];
  const save=(body,owner="a",confirm=async(action)=>{calls.push(action);})=>writeVaultSecret(env,owner,body,confirm,deps);
  const row=(id)=>sqlite.prepare("SELECT * FROM user_secrets WHERE id=?").get(id);
  return {sqlite,save,row,calls,auditEvents};
}
const key=(service,value="fixture-value-one")=>({service_name:service,secret_name:"default",value});
test("exact registry IDs and accounts are independent even with the same label",async()=>{
  const f=fixture();
  const a=await f.save(key("google")), b=await f.save(key("gemini","fixture-value-two"));
  const c=await f.save(key("google"),"b");
  const d=await f.save(key("cloudflare")), e=await f.save(key("cloudflare_r2"));
  assert.equal(new Set([a,b,c,d,e].map(r=>r.body.id)).size,5);
  assert.equal(f.row(a.body.id).service_name,"google");
  assert.equal(f.row(b.body.id).service_name,"gemini");
  assert.equal((await f.save(key("cf"))).status,400);
  assert.equal((await f.save(key("google","fixture-overwrite"))).status,409);
  assert.equal(f.row(a.body.id).secret_value_encrypted,"sealed:fixture-value-one");
  assert.equal(f.calls.length,0);
});
test("rotation is exact, owner-approved, and compare-and-swap protected",async()=>{
  const f=fixture();
  const a=await f.save(key("google")), b=await f.save(key("gemini"));
  const rotate={...key("google","fixture-rotated"),replace_id:a.body.id};
  assert.equal((await f.save({...rotate,replace_id:b.body.id})).status,409);
  assert.equal((await f.save(rotate,"b")).status,409);
  assert.equal((await f.save(rotate,"a",async()=>({body:{error:"denied"},status:403}))).status,403);
  assert.equal((await f.save(rotate)).status,200);
  assert.deepEqual(f.calls,["google:default"]);
  assert.equal(f.row(b.body.id).secret_value_encrypted,"sealed:fixture-value-one");
  const race=await f.save(rotate,"a",async()=>{f.sqlite.prepare("UPDATE user_secrets SET secret_value_encrypted=? WHERE id=?").run("sealed:race-winner",a.body.id);});
  assert.equal(race.status,409);
  assert.equal(f.row(a.body.id).secret_value_encrypted,"sealed:race-winner");
  f.sqlite.prepare("UPDATE user_secrets SET is_active=0 WHERE id=?").run(a.body.id);
  assert.equal((await f.save(rotate)).status,409);
});
test("concurrent create never overwrites a stored credential",async()=>{
  const f=fixture();
  const results=await Promise.all([f.save(key("google")),f.save(key("google","fixture-value-two"))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  assert.equal(f.sqlite.prepare("SELECT count(*) AS n FROM user_secrets").get().n,1);
});
test("runtime-managed credentials and crypto downgrade cannot rotate through the generic screen",async()=>{
  const f=fixture();
  const a=await f.save(key("google"));
  f.sqlite.prepare("UPDATE user_secrets SET metadata_json=? WHERE id=?").run(JSON.stringify({purpose:"webhook"}),a.body.id);
  assert.equal((await f.save({...key("google"),replace_id:a.body.id})).body.error,"vault_secret_managed_rotation_required");
  f.sqlite.prepare("UPDATE user_secrets SET metadata_json='{}',secret_value_encrypted='asrust:v1:fixture' WHERE id=?").run(a.body.id);
  assert.equal((await f.save({...key("google"),replace_id:a.body.id})).status,409);
  assert.equal(f.row(a.body.id).secret_value_encrypted,"asrust:v1:fixture");
});

