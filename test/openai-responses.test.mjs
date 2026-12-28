import assert from 'node:assert/strict';
import test from 'node:test';
import { createOpenAIResponsesAdapter } from '../src/providers/index.js';

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, async json() { return body; } };
}

test('Responses adapter sends reasoning/service tier without legacy sampling parameters and reconciles provider usage', async () => {
  let request = null;
  const events = [];
  const adapter = createOpenAIResponsesAdapter({
    apiKey: 'test-key',
    emit: event => events.push(event),
    fetchImpl: async (url, options) => {
      request = { url, options, body: JSON.parse(options.body) };
      return jsonResponse({
        id: 'resp_test', status: 'completed', model: 'gpt-6-astra', service_tier: 'fast',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }],
        usage: {
          input_tokens: 100_000,
          input_tokens_details: { cached_tokens: 80_000, cache_write_tokens: 10_000 },
          output_tokens: 5_000,
          output_tokens_details: { reasoning_tokens: 2_000 },
        },
      });
    },
  });
  const result = await adapter.create({ model: 'gpt-6-astra', input: 'work', reasoningEffort: 'high', serviceTier: 'fast' });
  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(request.body.reasoning.effort, 'high');
  assert.equal(request.body.service_tier, 'fast');
  assert.equal(request.body.truncation, 'disabled');
  assert.equal('temperature' in request.body, false);
  assert.equal('top_p' in request.body, false);
  assert.equal(result.output_text, 'done');
  assert.equal(result.usage_snapshot.current_context.input_tokens, 100_000);
  assert.equal(result.usage_snapshot.current_context.window_tokens, 1_050_000);
  assert.equal(result.actual_service_tier, 'fast');
  assert.equal(result.cost.rates_per_million.input, 20);
  assert.deepEqual(events.map(event => event.type), ['model.started', 'usage.snapshot', 'cost.snapshot', 'model.completed']);
});

test('Responses adapter carries hosted built-ins and function tools through /v1/responses with model capability checks', async () => {
  let request = null;
  const adapter = createOpenAIResponsesAdapter({
    apiKey: 'test-key',
    fetchImpl: async (url, options) => {
      request = { url, body: JSON.parse(options.body) };
      return jsonResponse({
        id: 'resp_tools',
        status: 'completed',
        service_tier: 'default',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'done' }] }],
        usage: { input_tokens: 100, output_tokens: 10 },
      });
    },
  });

  await adapter.create({
    model: 'gpt-6-luna',
    input: 'research and summarize',
    reasoningEffort: 'medium',
    serviceTier: 'default',
    tools: [
      { type: 'web_search' },
      { type: 'function', name: 'repository_snapshot', description: 'Snapshot repo', parameters: { type: 'object', properties: {} } },
    ],
  });

  assert.equal(request.url, 'https://api.openai.com/v1/responses');
  assert.equal(request.body.reasoning.effort, 'medium');
  assert.deepEqual(request.body.tools[0], { type: 'web_search' });
  assert.equal(request.body.tools[1].type, 'function');
  assert.equal(request.body.tools[1].name, 'repository_snapshot');

});

test('Responses adapter preserves function call_id when returning tool output', async () => {
  const bodies = [];
  const adapter = createOpenAIResponsesAdapter({
    apiKey: 'test-key',
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      if (bodies.length === 1) {
        return jsonResponse({
          id: 'resp_calls', status: 'completed', service_tier: 'default',
          output: [{ type: 'function_call', id: 'fc_1', call_id: 'call_abc', name: 'repository_snapshot', arguments: '{"depth":"quick"}', status: 'completed' }],
          usage: { input_tokens: 100, output_tokens: 20 },
        });
      }
      return jsonResponse({
        id: 'resp_done', status: 'completed', service_tier: 'default',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'complete' }] }],
        usage: { input_tokens: 200, output_tokens: 30 },
      });
    },
  });
  const first = await adapter.create({
    model: 'gpt-6-astra', input: 'inspect', reasoningEffort: 'low', serviceTier: 'default',
    tools: [{ type: 'function', name: 'repository_snapshot', description: 'Snapshot repo', parameters: { type: 'object', properties: {} } }],
  });
  assert.equal(first.tool_calls[0].call_id, 'call_abc');
  const second = await adapter.continueWithToolOutputs({
    model: 'gpt-6-astra', previousResponseId: first.response_id, reasoningEffort: 'low', serviceTier: 'default',
    toolOutputs: [{ call_id: first.tool_calls[0].call_id, output: { ok: true } }],
  });
  assert.equal(bodies[1].previous_response_id, 'resp_calls');
  assert.deepEqual(bodies[1].input, [{ type: 'function_call_output', call_id: 'call_abc', output: '{"ok":true}' }]);
  assert.equal(second.output_text, 'complete');
});

test('compaction is an explicit provider operation and has no arbitrary default wall-clock timeout', async () => {
  let signal = 'unset';
  let body = null;
  const adapter = createOpenAIResponsesAdapter({
    apiKey: 'test-key',
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses/compact');
      signal = options.signal;
      body = JSON.parse(options.body);
      return jsonResponse({ id: 'cmp_1', object: 'response.compaction', output: [{ type: 'compaction', encrypted_content: 'opaque' }], usage: { input_tokens: 1_000, output_tokens: 100 } });
    },
  });
  const compacted = await adapter.compact({ model: 'gpt-6-astra', previousResponseId: 'resp_previous' });
  assert.equal(signal, undefined);
  assert.equal(body.previous_response_id, 'resp_previous');
  assert.equal(compacted.compaction_id, 'cmp_1');
});

test('OpenAI server-side compaction uses canonical policy and honors disable with previous_response_id', async () => {
  const { getModelRecord } = await import('../src/models/index.js');
  const bodies = [];
  const adapter = createOpenAIResponsesAdapter({ apiKey: 'test', fetchImpl: async (_, init) => {
    bodies.push(JSON.parse(init.body));
    return jsonResponse({ id: 'resp_1', output: [], usage: {} });
  } });
  await adapter.create({ model: 'gpt-6-astra', previousResponseId: 'resp_previous', input: 'new message' });
  assert.deepEqual(bodies[0].context_management, [{ type: 'compaction', compact_threshold: getModelRecord('gpt-6-astra').context_policy.compact_at_tokens }]);
  assert.equal(bodies[0].input, 'new message');
  assert.equal(bodies[0].previous_response_id, 'resp_previous');
  await adapter.create({ model: 'gpt-6-astra', input: 'test', autoCompact: false });
  assert.equal(bodies[1].context_management, undefined);
});

test('Responses adapter uses renewed workload bearer instead of API key; failed federation never falls back', async () => {
  const t=Math.floor(Date.now()/1000);
  const jwt='eyJhbGciOiJSUzI1NiJ9.'+Buffer.from(JSON.stringify({exp:t+240})).toString('base64url')+'.c2ln';
  let issued=0,apiCalls=0;
  const workloadIdentity={identityProviderId:'provider_1',serviceAccountId:'sa_1',
    getSubjectToken:async()=>jwt,
    fetchImpl:async(url)=>{
      issued++;assert.equal(url,'https://auth.openai.com/oauth/token');
      return Response.json({access_token:'short_lived',issued_token_type:'urn:ietf:params:oauth:token-type:access_token',token_type:'Bearer',expires_in:120,expires_at:t+120});
    }};
  const adapter=createOpenAIResponsesAdapter({apiKey:'must-not-use',workloadIdentity,fetchImpl:async(url,options)=>{
    apiCalls++;assert.equal(options.headers.authorization,'Bearer short_lived');assert.equal(options.redirect,'error');
    return jsonResponse({id:'resp_workload',status:'completed',output:[],usage:{}});
  }});
  const input={model:'gpt-6-astra',input:'work',reasoningEffort:'high',serviceTier:'fast'};
  await adapter.create(input);await adapter.create(input);assert.equal(issued,1);assert.equal(apiCalls,2);
  const bad=createOpenAIResponsesAdapter({apiKey:'must-not-use',workloadIdentity:{...workloadIdentity,fetchImpl:async()=>Response.json({}, {status:401})},fetchImpl:async()=>{throw Error('fallback should never be used')}});
  await assert.rejects(bad.create(input),/workload_exchange_failed/);
  assert.throws(()=>createOpenAIResponsesAdapter({workloadIdentity,baseUrl:'https://wrong.example.test/v1'}),/workload_openai_provider_endpoint_required/);
});
