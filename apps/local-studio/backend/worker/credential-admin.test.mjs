import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {credentialAdminAccess,credentialSubjects,credentialExpiration,credentialUsage} from './credential-admin.js';

function fixture(t){
  const raw=new DatabaseSync(':memory:');t.after(()=>raw.close());
  raw.exec(`CREATE TABLE accounts(id TEXT,status TEXT);
    CREATE TABLE auth_users(id TEXT,status TEXT);
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);
    CREATE TABLE code_repositories(id TEXT,account_id TEXT,name TEXT,is_active INT);
    CREATE TABLE terminal_instances(id TEXT,account_id TEXT,name TEXT);
    CREATE TABLE terminal_connections(id TEXT,account_id TEXT,instance_id TEXT,name TEXT);
    CREATE TABLE agentsam_agent_run(id TEXT,account_id TEXT);
    CREATE TABLE agentsam_agent_run_event(run_id TEXT,event_type TEXT,evidence_json TEXT,created_at_unix INT);
    INSERT INTO accounts VALUES('a','active'),('b','active'),('inactive','disabled');
    INSERT INTO auth_users VALUES('owner','active'),('member','active'),('admin','active'),('disabled','disabled');
    INSERT INTO account_memberships VALUES('a','owner','owner','active'),('a','member','member','active'),
      ('a','admin','admin','active'),('a','disabled','owner','active'),('b','owner','member','active');
    INSERT INTO code_repositories VALUES('r1','a','SDK',1),('r2','b','Other',1),('r3','a','Disabled',0);
    INSERT INTO terminal_instances VALUES('i1','a','Mac'),('i2','b','Other');
    INSERT INTO terminal_connections VALUES('c1','a','i1','Local'),('c2','a','i2','Cross account'),('c3','b','i2','Other');
    INSERT INTO agentsam_agent_run VALUES('run-a','a'),('run-b','b');`);
  const db={prepare(sql){return{bind(...args){return{first:async()=>raw.prepare(sql).get(...args),all:async()=>({results:raw.prepare(sql).all(...args)})}}}}};
  return {raw,db};
}
test('administrative authority is account and actor bound; membership alone cannot administer',async t=>{
 const {db}=fixture(t);
 const owner=await credentialAdminAccess(db,'a','owner');
 assert.equal(owner.can_create,true);assert.equal(owner.can_issue_permanent,true);
 const admin=await credentialAdminAccess(db,'a','admin');
 assert.equal(admin.can_rotate,true);assert.equal(admin.can_issue_permanent,false);
 for(const [account,actor] of [['a','member'],['b','owner'],['a','disabled'],['b','admin'],['a',null]]){
   const access=await credentialAdminAccess(db,account,actor);
   assert.equal(access.can_view,false);assert.equal(access.can_create,false);assert.equal(access.can_revoke,false);
 }
 assert.equal(owner.spend_controls_supported,false);
});
test('subject selection contains existing authorized active resources, not supplied cross-account identifiers',async t=>{
 const {db}=fixture(t);
 assert.deepEqual((await credentialSubjects(db,'a')).map(s=>s.id),['a','r1','i1','c1']);
});
test('expiration is bounded by default; invalid custom date never degrades to permanent',()=>{
 const now=1000;
 assert.equal(credentialExpiration({},now),now+30*86400);
 assert.equal(credentialExpiration({expiration:'1d'},now),now+86400);
 assert.equal(credentialExpiration({expiration:'7d'},now),now+7*86400);
 assert.equal(credentialExpiration({expiration:'custom',expires_at_unix:1001},now),1001);
 for(const mode of ['','invalid','0','custom'])assert.throws(()=>credentialExpiration({expiration:mode,expires_at_unix:now},now),/expiration_invalid/);
 assert.equal(credentialExpiration({expiration:'never'},now),null);
});
test('usage keeps absent coverage null, scopes to account and period, never calls client observations settled spend',async t=>{
 const {raw,db}=fixture(t);
 const now=new Date('2026-12-29T00:00:00Z'), timestamp=Math.floor(now.getTime()/1000);
 const insert=raw.prepare("INSERT INTO agentsam_agent_run_event VALUES(?,?,?,?)");
 insert.run('run-a','spend.reserved',JSON.stringify({credential_id:'cred1',units:100}),timestamp);
 insert.run('run-a','spend.observed',JSON.stringify({credential_id:'cred1',cost_units:10}),timestamp);
 insert.run('run-b','spend.observed',JSON.stringify({credential_id:'cred1',cost_units:99}),timestamp);
 insert.run('run-a','spend.observed',JSON.stringify({credential_id:'cred1',cost_units:88}),timestamp-35*86400);
 const rows=await credentialUsage(db,'a',[{id:'cred1'},{id:'cred2'}],now);
 assert.equal(rows[0].usage.observed_units,10);assert.equal(rows[0].usage.reserved_units,100);
 assert.equal(rows[0].usage.status,'partial');assert.equal(rows[0].monthly_spend_usd,null);
 assert.equal(rows[1].usage.status,'unavailable');assert.equal(rows[1].usage.observed_units,null);
});
