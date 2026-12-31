import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable, Writable } from 'node:stream';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import * as acp from '@agentclientprotocol/sdk';
import { serveAcp, promptExternalAcp, runAcp } from '../../src/commands/acp.js';

test('official ACP SDK v1 client negotiates and exchanges prompt/update with AgentSam adapter',async()=>{
  const cwd=await mkdtemp(path.join(os.tmpdir(),'acp-sdk-peer-'));
  const input=new PassThrough(),output=new PassThrough();
  const serving=runAcp(['serve','--model','openai:gpt-6-luna'],{input,output,cwd,createSession:async dir=>({id:'session-actual-acp',cwd:dir}),executePrompt:async({prompt,modelKey})=>{assert.equal(modelKey,'openai:gpt-6-luna');return 'peer:'+prompt;},authenticate:async()=>{}});
  const stream=acp.ndJsonStream(Writable.toWeb(input),Readable.toWeb(output));
  let updated='';
  try{
    const result=await acp.client({name:'official-test-client'}).connectWith(stream,async ctx=>{
      const init=await ctx.request(acp.methods.agent.initialize,{protocolVersion:acp.PROTOCOL_VERSION,clientCapabilities:{}});
      assert.equal(init.agentInfo.name,'agentsam');
      await ctx.request(acp.methods.agent.authenticate,{methodId:'agentsam-login'});
      return ctx.buildSession(cwd).withSession(async session=>{
        session.prompt('hello');
        for(;;){
          const message=await session.nextUpdate();
          if(message.kind==='stop')return message.response;
          if(message.notification.update.sessionUpdate==='agent_message_chunk')updated+=message.notification.update.content.text;
        }
      });
    });
    assert.equal(result.stopReason,'end_turn');
    assert.equal(updated,'peer:hello');
  }finally{input.end();await serving;await rm(cwd,{recursive:true,force:true});}
});

test('AgentSam ACP client interoperates with a subprocess using official ACP SDK agent API',async()=>{
  const moduleUrl=import.meta.resolve('@agentclientprotocol/sdk');
  const program=`
import * as acp from ${JSON.stringify(moduleUrl)};
import {Readable,Writable} from 'node:stream';
const stream=acp.ndJsonStream(Writable.toWeb(process.stdout),Readable.toWeb(process.stdin));
const app=acp.agent({name:'official-peer'})
 .onRequest(acp.methods.agent.initialize,()=>({protocolVersion:acp.PROTOCOL_VERSION,agentInfo:{name:'official-peer',version:'1.0.0'}}))
 .onRequest(acp.methods.agent.session.new,()=>({sessionId:'peer-session'}))
 .onRequest(acp.methods.agent.session.prompt,async ctx=>{
   await ctx.client.notify(acp.methods.client.session.update,{sessionId:ctx.params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'official:'+ctx.params.prompt[0].text}}});
   return {stopReason:'end_turn'};
 });
await app.connect(stream);
`;
  const updates=[];
  const result=await promptExternalAcp({command:process.execPath,args:['--input-type=module','-e',program],prompt:'test',onUpdate:x=>updates.push(x)});
  assert.equal(result.stopReason,'end_turn');assert.equal(updates[0].update.content.text,'official:test');
});

test('ACP help offers copyable discovery and local connection commands', async () => {
  let help='';
  await runAcp([],{write:s=>{help+=s;}});
  assert.match(help,/agentsam acp registry\n/);
  assert.match(help,/agentsam acp connect --trust-agent --prompt "Describe this workspace" -- agentsam acp serve/);
  assert.match(help,/--trust-agent --install/);
});

test('ACP login delegates to the existing account provider picker and explicit provider flags', async () => {
  const calls=[];
  const options={loginImpl:async args=>calls.push(args)};
  await runAcp(['serve','--login'],options);
  await runAcp(['serve','--login','--github'],options);
  assert.deepEqual(calls,[[],['--github']]);
});

test('ACP serve rejects an invalid operator model selector before starting a session', async () => {
  await assert.rejects(runAcp(['serve','--model','--bad']), error=>error.rpcCode===-32602);
  await assert.rejects(serveAcp({modelKey:'a b'}), error=>error.rpcCode===-32602);
});
