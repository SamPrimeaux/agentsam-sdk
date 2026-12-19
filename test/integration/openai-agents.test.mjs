import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createOpenAIAgentsAdapter } from '../../src/providers/openai-agents.js';
test('OpenAI Agents and containers use separate documented endpoints and beta header', async ()=>{
  const calls=[];
  const adapter=createOpenAIAgentsAdapter({apiKey:'test-key',fetchImpl:async(url,options)=>{
    calls.push({url,...options}); return new Response(JSON.stringify({id:'fixture'}),{status:200});
  }});
  await adapter.createAgent({name:'Geaux',model:'fixture',default_environment:{type:'openai_hosted'}});
  await adapter.createSession({agent_id:'fixture',input:'verify'});
  await adapter.createContainer({name:'fixture',memory_limit:'4g',network_policy:{type:'disabled'}});
  await adapter.listContainers({limit:20,after:'a/b'});
  await adapter.deleteContainer('cntr_test');
  assert.equal(calls[0].url,'https://api.openai.com/v1/agents');
  assert.equal(calls[0].headers['OpenAI-Beta'],'agents=v1');
  assert.equal(calls[1].url,'https://api.openai.com/v1/agents/sessions');
  assert.equal(calls[2].headers['OpenAI-Beta'],undefined);
  assert.equal(JSON.parse(calls[2].body).memory_limit,'4g');
  assert.match(calls[3].url,/after=a%2Fb/);
  assert.equal(calls[4].method,'DELETE');
});
test('provider errors are explicit, no retry or secret echo', async ()=>{
  let calls=0;
  const adapter=createOpenAIAgentsAdapter({apiKey:'test-key',fetchImpl:async()=>{calls++;return new Response('test-key',{status:403});}});
  await assert.rejects(adapter.createAgent({model:'fixture'}),error=>error.code==='openai_http_403'&&!error.message.includes('test-key'));
  assert.equal(calls,1);
});
