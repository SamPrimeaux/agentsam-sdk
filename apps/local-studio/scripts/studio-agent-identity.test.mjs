import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { handleStudioAgentIdentity } from '../backend/worker/studio-agent-identity.js';
const origin='https://agentsam.inneranimalmedia.com';
function fixture(){
 const sqlite=new DatabaseSync(':memory:');
 sqlite.exec("PRAGMA foreign_keys=ON");
 sqlite.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT); INSERT INTO accounts VALUES ('acct_a','active'),('acct_b','active'); CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT); INSERT INTO account_memberships VALUES ('acct_a','actor_a','owner','active'),('acct_b','actor_b','owner','active'),('acct_a','actor_member','member','active'); CREATE TABLE agentsam_subagent_profile(id TEXT PRIMARY KEY,user_id TEXT,slug TEXT,display_name TEXT,access_mode TEXT,is_platform_global INTEGER,is_active INTEGER); INSERT INTO agentsam_subagent_profile VALUES ('asp_aaa','acct_a','engineer','Engineer','read_write',0,1),('asp_bbb','acct_b','other','Other','read_write',0,1),('asp_read','acct_a','locked','Locked','read_only',0,1); CREATE TABLE domains(id TEXT PRIMARY KEY,domain_name TEXT,status TEXT,zone_id TEXT,can_send INTEGER,can_receive INTEGER,resend_verified INTEGER); INSERT INTO domains VALUES ('dom_a','example.com','active','zone_a',1,0,1),('dom_b','other.example','active','zone_b',1,1,1),('dom_bad','unverified.example','active','zone_bad',1,0,0); CREATE TABLE account_cloudflare_resources(account_id TEXT,resource_type TEXT,resource_id TEXT); INSERT INTO account_cloudflare_resources VALUES ('acct_a','zone','zone_a'),('acct_b','zone','zone_b'),('acct_a','zone','zone_bad'); CREATE TABLE professional_emails(email TEXT); CREATE TABLE email_templates(id TEXT PRIMARY KEY,name TEXT NOT NULL UNIQUE,category TEXT NOT NULL,subject TEXT NOT NULL,html_content TEXT NOT NULL,text_content TEXT,variables TEXT,is_active INTEGER,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL); CREATE TABLE notifications(id TEXT PRIMARY KEY,recipient_id TEXT,recipient_type TEXT,channel TEXT,subject TEXT,message TEXT,data TEXT,entity_type TEXT,entity_id TEXT,status TEXT);");
 sqlite.exec(readFileSync(new URL('../backend/migrations/1428_agent_identity_mail.sql',import.meta.url),'utf8'));
 sqlite.exec(`
  CREATE TABLE email_domain_providers(
   id TEXT PRIMARY KEY,account_id TEXT,domain_id TEXT,provider TEXT,
   verification_status TEXT,can_send INTEGER,can_receive INTEGER,status TEXT,region TEXT
  );
  INSERT INTO email_domain_providers VALUES
   ('edp_a','acct_a','dom_a','resend','verified',1,0,'active','us-east-1'),
   ('edp_b','acct_b','dom_b','resend','verified',1,1,'active','us-east-1'),
   ('edp_bad','acct_a','dom_bad','resend','pending',1,0,'active','us-east-1');
  CREATE TABLE email_addresses(
   id TEXT PRIMARY KEY,account_id TEXT,agent_id TEXT,domain_id TEXT,
   email_domain_provider_id TEXT,address TEXT NOT NULL,local_part TEXT NOT NULL,
   domain TEXT NOT NULL,display_name TEXT,label TEXT,purpose TEXT,
   address_type TEXT NOT NULL,route_kind TEXT NOT NULL,route_config_json TEXT NOT NULL DEFAULT '{}',
   status TEXT NOT NULL,created_at INTEGER NOT NULL DEFAULT (unixepoch()),
   updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
   INSERT INTO email_addresses(id,account_id,domain_id,email_domain_provider_id,address,local_part,domain,address_type,route_kind,status)
  VALUES ('existing_address','acct_a','dom_a','edp_a','existing@example.com','existing','example.com','mailbox','provider','active');
 `);
 const db={
  prepare(sql){const statement=sqlite.prepare(sql);return {bind(...args){return {first:async()=>statement.get(...args),all:async()=>({results:statement.all(...args)}),run:async()=>({meta:{changes:Number(statement.run(...args).changes)}}),execute:()=>statement.run(...args)}}};},
  async batch(stmts){sqlite.exec('BEGIN');try{const out=stmts.map(s=>s.execute());sqlite.exec('COMMIT');return out;}catch(e){sqlite.exec('ROLLBACK');throw e;}}
 };
 const call=(actor,id,section,method='GET',body,headers={})=>handleStudioAgentIdentity(new Request(origin+'/api/settings/agents/'+id+'/'+section,{method,headers:{...headers,...(body?{'content-type':'application/json'}:{})},body:body?JSON.stringify(body):undefined}),{DB:db},actor);
 return {sqlite,call};
}
test('agent identity belongs to account, not actor id; authorized domains are bounded by zone grants',async()=>{
 const {call}=fixture();
 const res=await call('actor_a','asp_aaa','identity');assert.equal(res.status,200);
 const body=await res.json();assert.deepEqual(body.domains.map(d=>d.domain),['example.com','unverified.example']);
 assert.equal(body.domains[0].canReceive,false);
 assert.equal((await call('actor_b','asp_aaa','identity')).status,404);
 assert.equal((await call('actor_member','asp_aaa','identity')).status,404);
 assert.equal((await call(null,'asp_aaa','identity')).status,401);
});
test('appearance persists per agent, rejects SVG and refuses cross-site or read-only mutation',async()=>{
 const {call}=fixture();
 const appearance={companionId:'geaux',avatarDataUrl:null};
 assert.equal((await call('actor_a','asp_aaa','appearance','PUT',appearance)).status,200);
 assert.deepEqual((await (await call('actor_a','asp_aaa','identity')).json()).appearance,appearance);
 assert.equal((await call('actor_a','asp_aaa','appearance','PUT',{companionId:'geaux',avatarDataUrl:'data:image/svg+xml;base64,AAAA'})).status,400);
 assert.equal((await call('actor_a','asp_read','appearance','PUT',appearance)).status,403);
 assert.equal((await call('actor_a','asp_aaa','appearance','PUT',appearance,{origin:'https://other.example'})).status,403);
});
test('address reservation is account-scoped, collision-safe, pending only and releases cleanly',async()=>{
 const {call,sqlite}=fixture();
 const input={localPart:'engineer',domainId:'dom_a',senderName:'Engineer on behalf of owner'};
 assert.equal((await call('actor_a','asp_aaa','mail','POST',{...input,domainId:'dom_b'})).status,403);
 assert.equal((await call('actor_a','asp_aaa','mail','POST',{...input,domainId:'dom_bad'})).status,403);
 assert.equal((await call('actor_a','asp_aaa','mail','POST',{...input,localPart:'existing'})).status,409);
 const res=await call('actor_a','asp_aaa','mail','POST',input);assert.equal(res.status,201);
 const body=await res.json();assert.equal(body.mail.address,'engineer@example.com');assert.equal(body.mail.status,'pending');
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM notifications WHERE recipient_id='actor_a' AND channel='in_app'").get().n,1);
 assert.equal((await call('actor_a','asp_aaa','mail','POST',input)).status,409);
 assert.equal((await call('actor_b','asp_aaa','mail','DELETE')).status,404);
 assert.equal((await call('actor_a','asp_aaa','mail','DELETE')).status,200);
 assert.equal((await (await call('actor_a','asp_aaa','identity')).json()).mail,null);
 assert.equal(sqlite.prepare("SELECT count(*) AS n FROM email_templates WHERE category='agent_mail'").get().n,5);
});
