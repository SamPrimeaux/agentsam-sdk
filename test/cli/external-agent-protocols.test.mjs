import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { acpRegistryManifest, externalAgentEnv, serveAcp, promptExternalAcp, fetchAcpRegistry, registryLaunchPlan } from '../../src/commands/acp.js';
import { createA2aServer, discoverA2a, callA2a, safeA2aUrl, taskFromRun } from '../../src/commands/a2a.js';
import { runAgent } from '../../src/commands/agent.js';

async function until(predicate){
  for(let i=0;i<200;i++){if(predicate())return;await sleep(5);}
  assert.fail('Timed out waiting for protocol response');
}
test('ACP registry manifest pins the actual current stable npm release, not a guessed version',()=>{
  const m=acpRegistryManifest();
  assert.match(m.version,/^\d+\.\d+\.\d+$/);
  assert.equal(m.distribution.npx.package,'@inneranimalmedia/agentsam-sdk@'+m.version);
  assert.deepEqual(m.distribution.npx.args,['acp','serve']);
  assert.ok(m.license_url.startsWith('https://'));
});
test('ACP registry client uses the official registry and rejects malformed responses',async()=>{
  assert.deepEqual(await fetchAcpRegistry(async(url,opts)=>{
    assert.match(url,/^https:\/\/cdn\.agentclientprotocol\.com\/registry\/v1\/latest\/registry\.json$/);
    assert.equal(opts.redirect,'error');
    return new Response(JSON.stringify({agents:[{id:'fixture'}]}));
  }),[{id:'fixture'}]);
  await assert.rejects(fetchAcpRegistry(async()=>new Response('{}')),/Invalid ACP registry/);
});
test('ACP registry launch plans pin packages and deny unsafe interpreter overrides',()=>{
  assert.deepEqual(registryLaunchPlan({version:'1.2.3',distribution:{npx:{package:'@example/agent',args:['acp']}}}),{kind:'npx',command:'npx',args:['--yes','@example/agent@1.2.3','acp'],env:{}});
  assert.equal(registryLaunchPlan({version:'1.2.3',distribution:{uvx:{package:'test-agent'}}}).args[0],'test-agent==1.2.3');
  assert.throws(()=>registryLaunchPlan({version:'1.2.3',distribution:{npx:{package:'test@latest'}}}),/safe pinned/);
  assert.throws(()=>registryLaunchPlan({version:'1.2.3',distribution:{npx:{package:'test',env:{NODE_OPTIONS:'--require hostile'}}}}),/manual review/);
});
test('ACP external program env only includes explicit safe keys and opt-in names',()=>{
  assert.deepEqual(externalAgentEnv({PATH:'/bin',HOME:'/tmp',AGENTSAM_API_KEY:'secret',OTHER_SECRET:'second',CUSTOM:'value'},['CUSTOM']),{PATH:'/bin',HOME:'/tmp',CUSTOM:'value'});
});
test('ACP stdio handshake, text sessions, prompt notifications, trust rejection and cancellation',async()=>{
  const cwd=await mkdtemp(path.join(os.tmpdir(),'acp-wire-'));
  const input=new PassThrough(),output=new PassThrough(),messages=[];
  let buf='';
  output.on('data',chunk=>{buf+=String(chunk);let i;while((i=buf.indexOf('\n'))>=0){messages.push(JSON.parse(buf.slice(0,i)));buf=buf.slice(i+1);}});
  let count=0;
  const server=serveAcp({input,output,cwd,createSession:async dir=>({id:'s'+(++count),cwd:dir}),resumeSession:async(id,dir)=>({id,cwd:dir}),authenticate:async()=>{},executePrompt:async({prompt,signal})=>{
    if(prompt==='hold')await sleep(60000,null,{signal});return 'echo '+prompt;
  }});
  const send=(id,method,params)=>input.write(JSON.stringify({jsonrpc:'2.0',...(id==null?{}:{id}),method,params})+'\n');
  const response=async id=>{await until(()=>messages.some(x=>x.id===id));return messages.find(x=>x.id===id);};
  try{
    send(1,'initialize',{protocolVersion:1});assert.equal((await response(1)).result.protocolVersion,1);
    send(2,'authenticate',{methodId:'agentsam-login'});assert.deepEqual((await response(2)).result,{});
    send(3,'session/new',{cwd,mcpServers:[]});assert.equal((await response(3)).result.sessionId,'s1');
    send(4,'session/new',{cwd,mcpServers:[{name:'rogue'}]});assert.equal((await response(4)).error.code,-32602);
    send(5,'session/new',{cwd:os.tmpdir(),mcpServers:[]});assert.equal((await response(5)).error.code,-32602);
    send(6,'session/prompt',{sessionId:'s1',prompt:[{type:'text',text:'hello'}]});assert.equal((await response(6)).result.stopReason,'end_turn');
    assert.equal(messages.find(x=>x.method==='session/update').params.update.content.text,'echo hello');
    send(7,'session/prompt',{sessionId:'s1',prompt:[{type:'text',text:'hold'}]});
    await sleep(10);send(null,'session/cancel',{sessionId:'s1'});
    assert.equal((await response(7)).result.stopReason,'cancelled');
    send(8,'session/prompt',{sessionId:'missing',prompt:[{type:'text',text:'x'}]});assert.equal((await response(8)).error.code,-32602);
    send(9,'session/close',{sessionId:'s1'});assert.deepEqual((await response(9)).result,{});
    send(10,'session/resume',{sessionId:'s1',cwd,mcpServers:[]});assert.deepEqual((await response(10)).result,{});
    send(11,'session/prompt',{sessionId:'s1',prompt:[{type:'text',text:'after resume'}]});assert.equal((await response(11)).result.stopReason,'end_turn');
  }finally{input.end();await server;await rm(cwd,{recursive:true,force:true});}
});
test('ACP client talks to an independent subprocess and denies requests for permission',async()=>{
  const program=`
const rl=require('node:readline').createInterface({input:process.stdin});
let promptId;
const emit=x=>console.log(JSON.stringify(x));
rl.on('line',line=>{
 const q=JSON.parse(line);
 if(q.method==='initialize')emit({jsonrpc:'2.0',id:q.id,result:{protocolVersion:1,agentInfo:{name:'fixture'}}});
 else if(q.method==='session/new')emit({jsonrpc:'2.0',id:q.id,result:{sessionId:'external'}});
 else if(q.method==='session/prompt'){promptId=q.id;emit({jsonrpc:'2.0',id:500,method:'session/request_permission',params:{}});}
 else if(q.id===500){if(q.result?.outcome?.outcome!=='cancelled')process.exit(2);
 emit({jsonrpc:'2.0',method:'session/update',params:{sessionId:'external',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'permission denied'}}}});
 emit({jsonrpc:'2.0',id:promptId,result:{stopReason:'end_turn'}});}
});
`;
  const got=[];
  const r=await promptExternalAcp({command:process.execPath,args:['-e',program],prompt:'hello',onUpdate:x=>got.push(x)});
  assert.equal(r.stopReason,'end_turn');assert.equal(got[0].update.content.text,'permission denied');
});
test('A2A refuses cleartext non-loopback and credential URLs',()=>{
  assert.throws(()=>safeA2aUrl('http://example.org/agent'),/HTTPS/);
  assert.throws(()=>safeA2aUrl('https://user:pass@example.org/agent'),/credentials/);
  assert.equal(safeA2aUrl('http://127.0.0.1:8080/a2a').port,'8080');
});
test('A2A status projects existing run state and only agent output artifact, never raw receipt',()=>{
  const task=taskFromRun({id:'arun_x',status:'completed',conversationId:'context'},{
    execution:{result:{output:'done',credential:'secret'}},private:'secret'
  });
  assert.deepEqual(task.artifacts[0].parts,[{text:'done'}]);assert.equal(task.status.state,'TASK_STATE_COMPLETED');
  assert.equal(JSON.stringify(task).includes('secret'),false);
});
test('A2A HTTP discovery, authentication, async, stream, cancel, list and run scope',async()=>{
  const token='a'.repeat(44),rows=new Map(),timers=[];
  rows.set('arun_private',{id:'arun_private',status:'running',sourceClient:'native',surface:'cli'});
  const client={
    async getRun(id){return rows.get(id)||null;},
    async start(input){assert.equal(input.source_client,'agentsam-a2a');assert.equal(input.surface,'a2a');
      const row={id:input.run_id,status:'running',sourceClient:input.source_client,surface:input.surface,conversationId:input.conversation_id};
      rows.set(row.id,row);
      if(input.objective!=='hold')timers.push(setTimeout(()=>{if(row.status==='running')row.status='completed';},80));
      return{run_id:row.id};
    },
    async receipt(){return{execution:{result:{output:'finished',private:'hidden'}}};},
    async cancel(id){rows.get(id).status='cancelled';}
  };
  const server=createA2aServer({client,token,pollMs:5});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port,url=origin+'/a2a';
  const send=(text,id='msg-'+text)=>({message:{messageId:id,role:'ROLE_USER',parts:[{text}]},configuration:{returnImmediately:true}});
  try{
    const card=await discoverA2a(origin);assert.equal(card.supportedInterfaces[0].protocolVersion,'1.0');
    await assert.rejects(callA2a(url,'ListTasks',{}, {token:'wrong'}),/401/);
    await assert.rejects(callA2a(url,'GetTask',{id:'arun_private'}, {token}),/Task not found/);
    const {task}=await callA2a(url,'SendMessage',send('hold'),{token});assert.equal(task.status.state,'TASK_STATE_WORKING');
    const duplicate=await callA2a(url,'SendMessage',send('hold'),{token});assert.equal(duplicate.task.id,task.id);
    const canceled=await callA2a(url,'CancelTask',{id:task.id},{token});assert.equal(canceled.status.state,'TASK_STATE_CANCELED');
    const list=await callA2a(url,'ListTasks',{}, {token});assert.equal(list.tasks.length,1);
    const frames=[];await callA2a(url,'SendStreamingMessage',send('stream'),{token,onEvent:x=>frames.push(x)});
    assert.ok(frames[0].task);assert.ok(frames.some(x=>x.statusUpdate?.status.state==='TASK_STATE_COMPLETED'));
    assert.ok(frames.some(x=>x.artifactUpdate?.artifact.parts[0].text==='finished'));
    const blocked=await callA2a(url,'SendMessage',{...send('sync'),configuration:{returnImmediately:false}},{token});
    assert.equal(blocked.task.status.state,'TASK_STATE_COMPLETED');
  }finally{for(const t of timers)clearTimeout(t);server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('agent wrapper dispatches native exec with unchanged args and no model on discovery',async()=>{
  let text='',called=0;
  await runAgent(['list','--json'],{write:s=>text+=s});assert.equal(JSON.parse(text)[0].protocol,'native');
  const rc=await runAgent(['run','--prompt','hi'],{runShell:async argv=>{called++;assert.deepEqual(argv,['--exec','--prompt','hi']);return{ok:true};}});
  assert.equal(rc,0);assert.equal(called,1);
});
