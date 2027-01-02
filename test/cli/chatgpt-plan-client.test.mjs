import test from 'node:test';
import assert from 'node:assert/strict';
import { createChatGPTPlanClient, createChatGPTPlanAuthorizeUrl, validateChatGPTPlanCallback, validatedResponseEvents } from '../../src/providers/chatgpt-plan-client.js';
const pending={redirectUri:'http://127.0.0.1:12345/auth/callback',state:'opaque-state'};
const hostId='urn:uuid:9d4ef1c9-1a6c-4bfc-aad1-964786403000';
test('local plan lane is not available in managed or unapproved runtimes',()=>{
  assert.throws(()=>createChatGPTPlanClient({runtimeLane:'remote',eligibility:'approved'}),/eligibility_required/);
  assert.throws(()=>createChatGPTPlanClient({runtimeLane:'local',eligibility:'unknown'}),/eligibility_required/);
  assert.throws(()=>createChatGPTPlanClient({runtimeLane:'local',eligibility:'approved'}),/vault_required/);
});
test('dynamic registration uses public loopback, subject-specific client, host ID and plan grant',()=>{
  const options={hostId,redirectUri:pending.redirectUri,state:pending.state,nonce:'nonce',challenge:'challenge'};
  let url=new URL(createChatGPTPlanAuthorizeUrl(options));
  assert.equal(url.searchParams.get('client_id'),'dynamic_agent_client');
  assert.equal(url.searchParams.get('agent_name_hint'),'AgentSam');
  assert.equal(url.searchParams.get('ext_agent_host_id'),hostId);
  assert.equal(url.searchParams.get('resource'),'https://api.openai.com/v1');
  assert.equal(url.searchParams.get('code_challenge_method'),'S256');
  assert.ok(url.searchParams.get('scope').includes('chatgpt.tokens.use.direct'));
  assert.equal(url.searchParams.has('client_secret'),false);
  url=new URL(createChatGPTPlanAuthorizeUrl({...options,clientId:'oaiapp_test'}));
  assert.equal(url.searchParams.has('agent_name_hint'),false);
  assert.throws(()=>createChatGPTPlanAuthorizeUrl({...options,redirectUri:'https://app.example/auth/callback'}),/loopback_required/);
});
test('new and returning callbacks cannot swap dynamic registration or state',()=>{
  const cb=new URL(pending.redirectUri+'?code=code&state=opaque-state&client_id=oaiapp_test');
  assert.deepEqual(validateChatGPTPlanCallback(cb,pending),{code:'code',clientId:'oaiapp_test'});
  assert.throws(()=>validateChatGPTPlanCallback(cb,{...pending,clientId:'oaiapp_other'}),/registration_mismatch/);
  assert.throws(()=>validateChatGPTPlanCallback(cb,{...pending,state:'other'}),/state_invalid/);
  assert.throws(()=>validateChatGPTPlanCallback(new URL(pending.redirectUri+'?code=code&state=opaque-state'),pending),/registration_missing/);
});
test('SSE completion required; interrupted or failed streams cannot report success',async()=>{
  const utf8=new TextEncoder();
  const stream=text=>new ReadableStream({start(controller){controller.enqueue(utf8.encode(text));controller.close();}});
  const collect=async body=>{const events=[];for await(const event of validatedResponseEvents(body))events.push(event);return events;};
  assert.equal((await collect(stream('data: {"type":"response.completed"}\n\n')))[0].type,'response.completed');
  await assert.rejects(collect(stream('data: {"type":"response.output_text.delta"}\n\n')),/response_incomplete/);
  await assert.rejects(collect(stream('data: {"type":"response.failed"}\n\n')),/inference_failed/);
});
