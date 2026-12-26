import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnRuntimeRpc, connectRuntimeRpc } from '../../packages/runtime-protocol/src/rpc-node.js';

const fixture=JSON.parse(readFileSync(new URL('../../protocol/runtime/runtime-rpc.conformance.v1.json',import.meta.url),'utf8'));
const moduleDir=fileURLToPath(new URL('../../apps/agentsam-go-worker/runtime/',import.meta.url));
const limit=8000;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
function launch(binary,home,args,t){
  const child=spawn(binary,['rpc',...args],{env:{...process.env,AGENTSAM_HOME:home,AGENTSAMD_RELAY_URL:'',AGENTSAMD_RELAY_TOKEN_FILE:''},stdio:['ignore','pipe','pipe']});
  let log='',exited=false;
  child.stderr.on('data',b=>log+=b);
  child.on('exit',()=>{exited=true;});
  t.after(()=>{if(!exited)child.kill();});
  return {child,get log(){return log},get exited(){return exited}};
}
async function until(predicate,detail){
  const end=Date.now()+limit;
  while(Date.now()<end){const value=predicate();if(value)return value;await sleep(25);}
  throw new Error(detail());
}
async function journey(client,binary){
  try{
    const initial=await client.initialize({events:true});
    assert.equal(initial.protocol,fixture.wire);
    assert.equal(initial.runtime_protocol,fixture.runtime);
    assert.equal(initial.limits.queue_depth,fixture.limits.queue_depth);
    assert.ok(initial.operations.includes('terminal.execute'));
    const events=[];
    client.subscribe((method,params)=>events.push({method,params}));
    const health=await client.health();
    assert.equal(health.ok,true);assert.equal(health.schema,'agentsam.runtime.v1');
    const result=await client.invoke('terminal.execute',{command:binary,args:['probe','runtime-rpc-proof'],timeout_ms:5000});
    assert.equal(result.result.ok,true);
    assert.equal(result.result.stdout,'runtime-rpc-proof');
    await assert.rejects(client.invoke('not.a.runtime.operation',{}),error=>error.code===-32601);
    await until(()=>events.find(event=>event.method==='runtime.event'&&event.params.phase==='completed'),()=> 'missing bidirectional operation event');
  }finally{client.close();}
}
test('native packaged Go RPC journey: stdio, authenticated websocket, Unix socket and off', {timeout:120000},async t=>{
  if(process.platform==='win32')throw new Error('Unix-socket conformance requires the native Unix/Linux runner.');
  const temp=mkdtempSync('/tmp/sam-rpc-');t.after(()=>rmSync(temp,{recursive:true,force:true}));
  const binary=join(temp,'agentsamd');
  const build=spawnSync('go',['build','-o',binary,'./cmd/agentsamd'],{cwd:moduleDir,encoding:'utf8',timeout:90000});
  assert.equal(build.status,0,build.stderr);
  const home=join(temp,'stdio-home');
  await journey(spawnRuntimeRpc(binary,{env:{...process.env,AGENTSAM_HOME:home,AGENTSAMD_RELAY_URL:'',AGENTSAMD_RELAY_TOKEN_FILE:''}}),binary);
  const tokenFile=join(temp,'token');
  const token='rpc-conformance-token-0123456789abcdefghijklmnopqrstuvwxyz';
  writeFileSync(tokenFile,token,{mode:0o600});
  const ws=launch(binary,join(temp,'ws-home'),['--listen','ws://127.0.0.1:0','--ws-auth','capability-token','--ws-token-file',tokenFile],t);
  const addr=await until(()=>ws.log.match(/websocket listening at (127\.0\.0\.1:\d+)/)?.[1],()=>ws.log);
  assert.equal((await fetch('http://'+addr+'/readyz')).status,200);
  assert.equal((await fetch('http://'+addr+'/healthz',{headers:{Origin:'https://untrusted.example'}})).status,403);
  await assert.rejects(connectRuntimeRpc('ws://'+addr,{token:'wrong-token'}));
  await journey(await connectRuntimeRpc('ws://'+addr,{token}),binary);
  ws.child.kill();
  const unixPath=join(temp,'runtime.sock');
  const unixHome=join(temp,'unix-home');
  const unix=launch(binary,unixHome,['--listen','unix://'+unixPath],t);
  await until(()=>existsSync(unixPath)&&existsSync(join(unixHome,'agentsamd.token')),()=>unix.log);
  assert.equal(statSync(unixPath).mode&0o777,0o600);
  const pairing=readFileSync(join(unixHome,'agentsamd.token'),'utf8').trim();
  await journey(await connectRuntimeRpc('unix://'+unixPath,{token:pairing}),binary);
  unix.child.kill();
  const offHome=join(temp,'off-home');
  const off=launch(binary,offHome,['--listen','off'],t);
  await until(()=>existsSync(join(offHome,'agentsamd.token')),()=>off.log);
  await sleep(100);
  assert.equal(off.exited,false);assert.equal(existsSync(join(offHome,'agentsamd.sock')),false);
  assert.doesNotMatch(off.log,/listening at|listening on/);
  off.child.kill();
});

test('client retries only definite overload, never unknown outcome',async()=>{
  const {createRuntimeRpcClient}=await import('../../packages/runtime-protocol/src/rpc.js');
  let receive, requests=0, cancel=0, mode='overload';
  const transport={
    subscribe(fn){receive=fn;return ()=>{};},
    send(raw){
      const req=JSON.parse(raw);
      if(req.method==='runtime.cancel'){cancel++;return;}
      if(req.method==='initialize'){
        receive(JSON.stringify({id:req.id,result:{protocol:fixture.wire,runtime_protocol:fixture.runtime}}));return;
      }
      requests++;
      if(mode==='overload')receive(JSON.stringify(requests===1?{id:req.id,error:{code:-32001,message:'Server overloaded; retry later.'}}:{id:req.id,result:{ok:true}}));
      else if(mode==='failure')receive(JSON.stringify({id:req.id,error:{code:-32010,message:'Runtime operation failed.'}}));
    }
  };
  const client=createRuntimeRpcClient(transport,{timeoutMs:300,retries:2,random:()=>0});
  try{
    await client.initialize();
    assert.deepEqual(await client.invoke('terminal.execute',{}),{ok:true});
    assert.equal(requests,2);
    mode='failure';
    await assert.rejects(client.invoke('terminal.execute',{}),error=>error.code===-32010);
    assert.equal(requests,3);
    mode='timeout';
    await assert.rejects(client.invoke('terminal.execute',{},{timeoutMs:30}),error=>error.code===-32800);
    await sleep(10);
    assert.equal(requests,4);
    assert.equal(cancel,1);
  }finally{client.close();}
});
