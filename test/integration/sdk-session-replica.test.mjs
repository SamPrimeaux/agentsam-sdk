import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { createLocalSqliteDatabase, createLocalSqliteDatabaseSync } from '../../src/local/sqlite.js';
import { applyRuntimeMigrationsSync } from '../../src/local/migrations.js';
import { runtimeDatabasePath } from '../../src/local/runtime-store.js';
import { createLocalSession, loadLocalSession, listLocalSessions, listSessionOutbox, pullHostedSessionMetadata, listCachedHostedSessions } from '../../src/lib/local-sessions.js';
import { handleSdkSessionSync } from '../../apps/local-studio/backend/worker/sdk-session-sync.js';
const ddl=fs.readFileSync(new URL('../../apps/local-studio/backend/migrations/1377_agentsam_chat_session_share_contract.sql',import.meta.url),'utf8').split('-- Preserve every existing CMS conversation')[0];
function tmp(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'session-replica-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
async function setup(t){
  const root=tmp(t);const DB=await createLocalSqliteDatabase(path.join(root,'host.sqlite'));t.after(()=>DB.close());
  DB.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE projects(id TEXT PRIMARY KEY,account_id TEXT); INSERT INTO accounts VALUES ('a'),('b');");
  DB.exec(ddl);
  return {root,DB};
}
const route='/api/sdk/sessions';
function req(p=route,method='GET',body,headers={}){return new Request('https://example.invalid'+p,{method,headers,...(body===undefined?{}:{body:JSON.stringify(body)})});}
async function insert(DB,id,account,title,state='active',at=10) {
  await DB.prepare("INSERT INTO agentsam_chat_sessions(conversation_id,account_id,title,created_at,updated_at,state,r2_messages_key) VALUES (?,?,?,?,?,?,?)").bind(id,account,title,at,at,state,'private/object').run();
}
test('runtime migration matches hosted column names/types/defaults except deliberate offline constraints; preserves local state',t=>{
  const root=tmp(t), local=createLocalSqliteDatabaseSync(runtimeDatabasePath(root)), hosted=new DatabaseSync(':memory:');
  t.after(()=>{local.close();hosted.close();});
  hosted.exec("CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE projects(id TEXT PRIMARY KEY,account_id TEXT);");
  hosted.exec(ddl);
  applyRuntimeMigrationsSync(local);
  const h=hosted.prepare('PRAGMA table_info(agentsam_chat_sessions)').all(), l=local.prepare('PRAGMA table_info(agentsam_chat_sessions)').all();
  for(const col of h){const own=l.find(x=>x.name===col.name);assert.ok(own,col.name);assert.equal(own.type,col.type,col.name);if(!['account_id','title'].includes(col.name)){assert.equal(own.notnull,col.notnull,col.name);assert.equal(own.dflt_value,col.dflt_value,col.name);}}
  const s=createLocalSession({title:'offline preserved',cwd:root},{projectRoot:root});
  assert.equal(loadLocalSession(s.id,{projectRoot:root}).title,'offline preserved');
  const again=applyRuntimeMigrationsSync(local);assert.equal(again.applied,0);
});
test('authenticated list uses keyset pages, filters, equal timestamps, and never returns another account or object keys',async t=>{
  const {DB}=await setup(t);
  await insert(DB,'s1','a','one');await insert(DB,'s2','a','two','archived');await insert(DB,'s3','b','private');await insert(DB,'s4','a','four','trashed');
  assert.equal((await handleSdkSessionSync(req(),{DB},null)).status,401);
  let response=await handleSdkSessionSync(req(route+'?state=all&sort=oldest&limit=1&since=10&until=10'),{DB},'a');
  const first=await response.json();assert.equal(response.status,200);assert.equal(first.sessions[0].conversation_id,'s1');assert.equal(first.sessions[0].r2_messages_key,undefined);
  response=await handleSdkSessionSync(req(route+'?state=all&sort=oldest&limit=10&since=10&until=10&cursor_updated_at=10&cursor_id=s1'),{DB},'a');
  const second=await response.json();assert.deepEqual(second.sessions.map(x=>x.conversation_id),['s2','s4']);assert.equal(second.next_cursor,null);
  assert.equal((await handleSdkSessionSync(req(route+'?account_id=b'),{DB},'a')).status,400);
  assert.equal((await handleSdkSessionSync(req(route+'/s3'),{DB},'a')).status,404);
  assert.equal((await handleSdkSessionSync(req(route+'?limit=-1'),{DB},'a')).status,400);
  assert.equal((await handleSdkSessionSync(req(route+'?cursor_id=s1'),{DB},'a')).status,400);
});
test('detail, conditional PATCH, trash, and account isolation',async t=>{
  const {DB}=await setup(t);await insert(DB,'s1','a','first');await insert(DB,'s2','b','other');
  const h=await handleSdkSessionSync(req(route+'/s1'),{DB},'a');assert.equal(h.status,200);
  const etag=h.headers.get('etag');assert.ok(etag);
  assert.equal((await handleSdkSessionSync(req(route+'/s1','PATCH',{title:'new'}),{DB},'a')).status,428);
  assert.equal((await handleSdkSessionSync(req(route+'/s2','DELETE',undefined,{'if-match':etag}),{DB},'a')).status,404);
  const updated=await handleSdkSessionSync(req(route+'/s1','PATCH',{title:'renamed'}, {'if-match':etag}),{DB},'a');
  assert.equal(updated.status,200);assert.equal((await updated.json()).session.title,'renamed');
  assert.equal((await handleSdkSessionSync(req(route+'/s1','PATCH',{title:'stale'}, {'if-match':etag}),{DB},'a')).status,412);
  const removed=await handleSdkSessionSync(req(route+'/s1','DELETE',undefined,{'if-match':updated.headers.get('etag')}),{DB},'a');
  assert.equal(removed.status,200);assert.equal((await removed.json()).session.state,'trashed');
});
test('pull applies metadata, preserves pending local edits, rejects account mismatch, and never invents resume state',async t=>{
  const {DB,root}=await setup(t);const cwd=path.join(root,'project');fs.mkdirSync(cwd);
  const options={projectRoot:cwd,accountId:'a'};
  const pending=createLocalSession({cwd,account_id:'a',title:'unsynced local'},{projectRoot:cwd});
  await insert(DB,pending.id,'a','remote stale');
  await insert(DB,'cloud-only','a','cloud metadata','archived');
  await insert(DB,'other','b','private');
  const transport=async (url,o)=>{assert.equal(o.accountId,'a');assert.equal(o.authorityMode,'session');return (await handleSdkSessionSync(req(url),{DB},'a')).json();};
  const result=await pullHostedSessionMetadata({...options,studioRequest:transport});
  assert.equal(result.complete,true);assert.equal(result.conflicts,1);
  assert.equal(result.nextSince,0);assert.equal(listSessionOutbox(options).length,1);
  assert.equal(loadLocalSession(pending.id,options).title,'unsynced local');
  const cache=listCachedHostedSessions(options);assert.equal(cache.length,1);assert.equal(cache[0].conversation_id,'cloud-only');assert.equal(cache[0].locally_resumable,0);
  assert.deepEqual(listCachedHostedSessions({...options,accountId:'b'}),[]);
  await assert.rejects(()=>pullHostedSessionMetadata({...options,studioRequest:async()=>({account_id:'b',sessions:[],until:10})}),/Invalid hosted session page/);
  await assert.rejects(()=>pullHostedSessionMetadata({...options,studioRequest:async()=>{throw Error('offline')}}),/offline/);
  assert.equal(listCachedHostedSessions(options).length,1);
});

test('additive upgrade preserves offline records and an existing pending outbox',t=>{
  const root=tmp(t), oldDir=path.join(root,'old');fs.mkdirSync(oldDir);
  const migrations=fs.readdirSync(new URL('../../migrations/runtime/',import.meta.url));
  for(const filename of migrations.filter(x=>x.endsWith('.sql')&&x<'0017'))
    fs.copyFileSync(new URL('../../migrations/runtime/'+filename,import.meta.url),path.join(oldDir,filename));
  const db=createLocalSqliteDatabaseSync(runtimeDatabasePath(root,{exactRoot:true}));
  t.after(()=>db.close());applyRuntimeMigrationsSync(db,{migrationsDir:oldDir});
  db.prepare("INSERT INTO agentsam_chat_sessions(conversation_id,title,session_kind,local_state_json,sync_state) VALUES (?,?, 'cli', ?, 'local_only')").run('legacy','offline','{"id":"legacy"}');
  db.prepare("INSERT INTO agentsam_session_outbox(id,session_id,account_id,payload_json,created_at,updated_at) VALUES('pending','id','a','{}','now','now')").run();
  applyRuntimeMigrationsSync(db);
  const row=db.prepare("SELECT * FROM agentsam_chat_sessions WHERE conversation_id='legacy'").get();
  assert.equal(row.title,'offline');assert.equal(row.account_id,null);assert.equal(row.session_kind,'chat');assert.equal(row.local_state_json,'{"id":"legacy"}');
  assert.equal(db.prepare("SELECT state FROM agentsam_session_outbox WHERE id='pending'").get().state,'pending');
});
test('local account filter does not disclose or resume another account or silently bind guest rows',t=>{
  const root=tmp(t),opts={projectRoot:root};
  const a=createLocalSession({cwd:root,account_id:'a'},{...opts});
  const b=createLocalSession({cwd:root,account_id:'b'},{...opts});
  const guest=createLocalSession({cwd:root},{...opts});
  assert.deepEqual(listLocalSessions({...opts,accountId:'a'}).map(x=>x.id),[a.id]);
  assert.equal(loadLocalSession(b.id,{...opts,accountId:'a'}),null);
  assert.equal(loadLocalSession(guest.id,{...opts,accountId:'a'}),null);
  assert.equal(loadLocalSession(guest.id,{...opts,accountId:null}).id,guest.id);
});
test('delayed offline POST is visible in incremental feed using server timestamp; stale write remains conflict',async t=>{
  const {DB}=await setup(t),id='asess_11111111-1111-4111-8111-111111111111';
  const sent=await handleSdkSessionSync(req(route,'POST',{conversation_id:id,title:'offline',updated_at:'2025-01-01T00:00:00Z'}),{DB},'a');
  assert.equal(sent.status,200);const row=(await sent.json()).session;assert.ok(row.updated_at>1700000000);
  const page=await handleSdkSessionSync(req(route+'?since='+row.updated_at),{DB},'a');
  assert.equal((await page.json()).sessions[0].conversation_id,id);
  const retry=await handleSdkSessionSync(req(route,'POST',{conversation_id:id,title:'offline',updated_at:'2025-01-01T00:00:00Z'}),{DB},'a');
  assert.equal(retry.status,200);
  const stale=await handleSdkSessionSync(req(route,'POST',{conversation_id:id,title:'stale',updated_at:'2025-01-01T00:00:00Z'}),{DB},'a');
  assert.equal(stale.status,409);
});
test('explicit local workspace root cannot be redirected by an ancestor config',t=>{
  const root=tmp(t);fs.mkdirSync(path.join(root,'.agentsam'));fs.writeFileSync(path.join(root,'.agentsam','config.json'),'{}');
  const workspace=path.join(root,'workspace');fs.mkdirSync(workspace);
  createLocalSession({cwd:workspace},{projectRoot:workspace});
  assert.ok(fs.existsSync(path.join(workspace,'.agentsam/data/agentsam.sqlite')));
  assert.equal(fs.existsSync(path.join(root,'.agentsam/data/agentsam.sqlite')),false);
});
