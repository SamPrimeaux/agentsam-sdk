import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { AgentSam } from '../../src/AgentSam.js';
import { createSession, getSession, upsertHostedSession } from '../../src/lib/sessions.js';
import { createLocalSession, listSessionOutbox, syncLocalSession, saveLocalSession, loadLocalSession, recordLocalSessionTerminal } from '../../src/lib/local-sessions.js';
import { hostnameMatchKey, normalizePlatform, collectLocalTerminalContext } from '../../src/lib/terminal-local.js';
import { createLocalSqliteDatabase } from '../../src/local/sqlite.js';
import { writeMachineConfig, writeRuntimeToken } from '../../src/remote-control/machine-connection.js';
import { writeDeviceIdentity } from '../../src/remote-control/device-identity.js';

function tmp(t) { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'agentsam-session-')); t.after(()=>fs.rmSync(dir,{recursive:true,force:true})); return dir; }
async function hosted(t) {
  const db=await createLocalSqliteDatabase(path.join(tmp(t),'d1.sqlite'));
  t.after(()=>db.close());
  db.exec('CREATE TABLE accounts(id TEXT PRIMARY KEY); CREATE TABLE projects(id TEXT PRIMARY KEY,account_id TEXT); INSERT INTO accounts VALUES (\'a\'),(\'b\');');
  const migration=fs.readFileSync(new URL('../../apps/local-studio/backend/migrations/1377_agentsam_chat_session_share_contract.sql',import.meta.url),'utf8');
  db.exec(migration.split('-- Preserve every existing CMS conversation')[0]);
  return { DB:{prepare:db.prepare.bind(db)} };
}
test('hosted session ownership is verified, not supplied by the caller',async t=>{
  const env=await hosted(t);
  const id='asess_11111111-1111-4111-8111-111111111111';
  const session=await upsertHostedSession({env,accountId:'a',conversationId:id,title:'original'});
  assert.equal(session.account_id,'a');
  await assert.rejects(()=>upsertHostedSession({env,accountId:'b',conversationId:id,title:'hijack'}),/session_not_found/);
  assert.equal((await getSession({env,accountId:'a',sessionId:id})).title,'original');
  assert.equal(await getSession({env,accountId:'b',sessionId:id}),null);
  await assert.rejects(()=>getSession({env,sessionId:id}),/session_account_required/);
  const app=new AgentSam({env,resolveAccount:async()=>'a'});
  const created=await app.handle(new Request('https://example.invalid/api/agentsam/session',{method:'POST',body:JSON.stringify({account_id:'b',goal:'safe'})}));
  assert.equal((await created.json()).session.account_id,'a');
  const unauthenticated=new AgentSam({env});
  assert.equal((await unauthenticated.handle(new Request('https://example.invalid/api/agentsam/session/'+id))).status,401);
});
test('fresh non-git local SDK harness creates and reads without an account',async t=>{
  const root=tmp(t),DB=await createLocalSqliteDatabase(path.join(root,'.agentsam/data/session.sqlite'),{projectRoot:root});
  t.after(()=>DB.close());
  const app=new AgentSam({env:{DB}});
  const response=await app.handle(new Request('http://localhost/api/agentsam/session',{method:'POST',body:JSON.stringify({goal:'local'})}));
  const {session}=await response.json();
  assert.equal(session.account_id,null);
  assert.equal(session.project_root,fs.realpathSync(root));
  assert.equal((await (await app.handle(new Request('http://localhost/api/agentsam/session/'+session.id))).json()).session.id,session.id);
});
test('session normalization and durable outbox in an empty repo, nested git repo, and offline account',async t=>{
  const root=tmp(t), env=await hosted(t);
  const repo=path.join(root,'repo'); fs.mkdirSync(repo); execFileSync('git',['init','-q',repo]);
  const nested=path.join(repo,'nested'); fs.mkdirSync(nested);
  const empty=path.join(root,'empty'); fs.mkdirSync(empty);
  const offline=createLocalSession({cwd:empty});
  assert.ok(offline.project_root.includes(path.join('.agentsam','workspaces'))); assert.equal(fs.existsSync(path.join(empty,'.agentsam')),false); assert.equal(offline.sync_state,'local_only');
  const session=createLocalSession({cwd:nested,account_id:'a',title:'CLI work'});
  assert.equal(session.project_root,fs.realpathSync(repo));
  assert.equal(listSessionOutbox({cwd:repo,accountId:'b'}).length,0);
  assert.equal(listSessionOutbox({cwd:repo,accountId:'a'}).length,1);
  const failure=await syncLocalSession(session,{cwd:repo,accountId:'a',transport:async()=>{throw Error('offline')}});
  assert.equal(failure.synced,false);
  assert.equal(listSessionOutbox({cwd:repo}).length,1);
  const race=await syncLocalSession(session,{cwd:repo,accountId:'a',transport:async(payload,account)=>{
    saveLocalSession({...session,title:'newer edit'},{projectRoot:repo});
    return upsertHostedSession({env,accountId:account,conversationId:payload.conversation_id,title:payload.title});
  }});
  assert.equal(race.synced,false);
  assert.equal(loadLocalSession(session.id,{cwd:repo}).title,'newer edit');
  const synced=await syncLocalSession(race.session,{env,cwd:repo,accountId:'a'});
  assert.equal(synced.synced,true);
  assert.equal(listSessionOutbox({cwd:repo}).length,0);
  assert.equal(synced.session.storage.remote.conversation_id,session.id);
  assert.throws(()=>saveLocalSession({...synced.session,account_id:'b'},{projectRoot:repo}),/session_account_mismatch/);
});
test('display hostname survives and the installed stable device ID remains visible',async t=>{
  const home=tmp(t);
  writeDeviceIdentity({instanceId:'tinst_fixture',name:'Fixture-iMac.local'},home,{});
  const ctx=await collectLocalTerminalContext({home,env:{},collectIdentity:async()=>({hostname:'Fixture-iMac.local',platform:'darwin'})});
  assert.equal(hostnameMatchKey('Fixture-iMac.local'),'fixture-imac');
  assert.equal(normalizePlatform('darwin'),'macos');
  assert.equal(ctx.local.hostname,'Fixture-iMac.local');
  assert.equal(ctx.local.instance_id,'tinst_fixture');
  assert.equal(ctx.instances[0].id,'tinst_fixture');
});

test('a daemon PTY is linked only after an account-owned terminal receipt',async t=>{
  const home=tmp(t), env={AGENTSAM_PTY_SESSION_ID:'pty_0123456789abcdef0123456789abcdef'};
  const root=tmp(t);
  writeMachineConfig({server:'https://example.invalid',credential:'fixture',connectionId:'connection_fixture'},home,env);
  writeRuntimeToken('a'.repeat(64),home,env);
  const session=createLocalSession({cwd:root,account_id:'a'});
  const daemonFetch=async (url,request)=>{
    assert.equal(url.origin,'http://127.0.0.1:18765');
    assert.equal(request.headers['x-agentsamd-token'],'a'.repeat(64));
    return Response.json({session:{id:env.AGENTSAM_PTY_SESSION_ID,cwd:root,shell:'/bin/sh'}});
  };
  const studioRequest=async (route,options)=>{
    assert.equal(route,'/api/agent/terminal/sessions/record');
    assert.equal(options.accountId,'a');
    assert.equal(options.body.daemon_session_id,env.AGENTSAM_PTY_SESSION_ID);
    return {session:{account_id:'a'},terminal_session_id:'term_fixture',daemon_session_id:env.AGENTSAM_PTY_SESSION_ID,connection_id:'connection_fixture'};
  };
  const options={home,env,projectRoot:root,daemonFetch};
  const offline=await recordLocalSessionTerminal(session,{...options,studioRequest:async()=>{throw Error('offline')}});
  assert.equal(offline.terminal_session_id,null);
  const wrong=await recordLocalSessionTerminal(session,{...options,studioRequest:async()=>({...await studioRequest('/api/agent/terminal/sessions/record',{accountId:'a',body:{daemon_session_id:env.AGENTSAM_PTY_SESSION_ID}}),session:{account_id:'b'}})});
  assert.equal(wrong.terminal_session_id,null);
  const linked=await recordLocalSessionTerminal(session,{...options,studioRequest});
  assert.equal(linked.terminal_session_id,'term_fixture');
  assert.equal(loadLocalSession(session.id,{projectRoot:root}).terminal_session_id,'term_fixture');
});
