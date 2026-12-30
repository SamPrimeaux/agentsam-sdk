import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { discoverMetaModels } from '../../protocol/models/discovery.mjs';
import { createProviderAdapter } from '../../src/providers/factory.js';
import {
  collectCredentialScopedInventory,
  resolveDiscoveredModelExecution,
  sanitizeInventoryForClient,
} from '../../src/models/inventory-core.js';

const modelRows = [
  { id: 'muse-spark-1.3' },
  { id: 'muse-spark-1.3-contributor' },
  { id: 'muse-image-1.0' },
  { id: 'muse-ember-1.1' },
];
const fakeFetch = async (url, options) => {
  assert.equal(url, 'https://api.meta.ai/v1/models');
  assert.equal(options.headers.authorization, 'Bearer credential-from-account-vault');
  return { ok: true, json: async () => ({ data: modelRows }) };
};

describe('Meta Model API through shared credential-scoped inventory', () => {
  it('discovers only models enabled for this API key', async () => {
    const discovered = await discoverMetaModels('credential-from-account-vault', fakeFetch);
    assert.equal(discovered.ok, true);
    assert.equal(discovered.models.length, 4);
    assert.equal(discovered.models[0].model_key, 'meta:muse-spark-1.3');
    assert.equal(discovered.models[2].capabilities.chat_completions, false);
    assert.equal(discovered.models[0].capabilities.vision, true);
    assert.equal(discovered.models[0].capabilities.image_input, true);
  });

  it('shares one verified reasoning contract across Settings and model dispatch', async () => {
    const raw = await collectCredentialScopedInventory({
      resolveCredential: async providerId => providerId === 'meta'
        ? { configured: true, value: 'credential-from-account-vault', source: 'user_vault' }
        : { configured: false, value: '', source: null },
      fetchImpl: fakeFetch,
    });
    const inventory = sanitizeInventoryForClient(raw);
    assert.equal(inventory.availableModels.length, 4);
    assert.equal(inventory.availableModels[0].chat_eligible, true);
    assert.equal(inventory.availableModels[2].chat_eligible, false);
    const selected = resolveDiscoveredModelExecution(inventory, 'meta', 'muse-spark-1.3', { reasoningEffort: 'max' });
    assert.equal(selected.reasoning_effort, 'max');
    assert.equal(resolveDiscoveredModelExecution(inventory, 'meta', 'muse-ember-1.1', { reasoningEffort: 'max' }).reasoning_effort, 'max');
    assert.equal(selected.capability_source, 'provider_api_modalities_or_muse_family_contract');
    assert.equal(resolveDiscoveredModelExecution(inventory, 'meta', 'muse-spark-1.3').reasoning_effort, null);
    assert.throws(
      () => resolveDiscoveredModelExecution(inventory, 'meta', 'muse-spark-1.3', { reasoningEffort: 'none' }),
      /reasoning_effort_not_verified_for_model/,
    );
    assert.throws(
      () => resolveDiscoveredModelExecution(inventory, 'meta', 'muse-spark-1.3-contributor', { reasoningEffort: 'max' }),
      /selected_model_not_chat_eligible/,
    );
    assert.throws(
      () => resolveDiscoveredModelExecution(inventory, 'meta', 'muse-image-1.0'),
      /selected_model_not_chat_eligible/,
    );
    assert.throws(
      () => resolveDiscoveredModelExecution(inventory, 'openai', 'muse-spark-1.3'),
      /selected_model_not_available_for_credential/,
    );
  });

  it('runs through the existing SDK Responses provider factory with the same verified record', async () => {
    const { models } = await discoverMetaModels('credential-from-account-vault', fakeFetch);
    let requestBody = null;
    const adapter = createProviderAdapter({
      modelRecord: models[0],
      credential: { value: 'credential-from-account-vault' },
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://api.meta.ai/v1/responses');
        assert.equal(init.headers.authorization, 'Bearer credential-from-account-vault');
        requestBody = JSON.parse(init.body);
        return {
          ok: true,
          status: 200,
          headers: { get: () => null },
          json: async () => ({
            id: 'resp_meta_test',
            status: 'completed',
            output: [{ type: 'message', content: [{ type: 'output_text', text: 'Verified' }] }],
            usage: { input_tokens: 2, output_tokens: 1 },
          }),
        };
      },
    });
    const result = await adapter.create({
      input: [{ role: 'user', content: 'Verify a change', images: [{ mimeType: 'image/png', dataUrl: 'data:image/png;base64,cG5n' }] }],
      reasoningEffort: 'low',
    });
    assert.equal(result.provider, 'meta');
    assert.equal(result.output_text, 'Verified');
    assert.equal(requestBody.model, 'muse-spark-1.3');
    assert.deepEqual(requestBody.input[0].content[1], { type: 'input_image', image_url: 'data:image/png;base64,cG5n' });
    assert.equal(requestBody.reasoning.effort, 'low');
    assert.equal(Object.hasOwn(requestBody, 'temperature'), false);
    assert.equal(Object.hasOwn(requestBody, 'top_p'), false);
  });

  it('does not discover anything without an account credential', async () => {
    const result = await discoverMetaModels('', fakeFetch);
    assert.equal(result.attempted, false);
    assert.equal(result.ok, false);
  });

  it('compiles a Meta function schema and replays its tool output using the same Responses adapter', async () => {
    const { models } = await discoverMetaModels('credential-from-account-vault', fakeFetch);
    const requests = [];
    const tools = [{
      type: 'function',
      name: 'lookup',
      description: 'Look up account data.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          filters: { type: 'object', additionalProperties: true },
        },
        required: ['query'],
        additionalProperties: false,
      },
    }];
    const adapter = createProviderAdapter({
      modelRecord: models[3],
      credential: { value: 'credential-from-account-vault' },
      fetchImpl: async (url, init) => {
        assert.equal(url, 'https://api.meta.ai/v1/responses');
        requests.push(JSON.parse(init.body));
        const first = requests.length === 1;
        return {
          ok: true, status: 200, headers: { get: () => 'meta_fixture_request' },
          json: async () => ({
            id: first ? 'resp_call' : 'resp_done', status: 'completed',
            output: first
              ? [{type:'function_call', id:'fc_fixture', call_id:'call_fixture', name:'lookup', arguments:'{"query":"example"}'}]
              : [{type:'message', content:[{type:'output_text',text:'Verified with a tool'}]}],
            usage:{input_tokens:100,input_tokens_details:{cached_tokens:50},output_tokens:10,output_tokens_details:{reasoning_tokens:5}},
          }),
        };
      },
    });
    const first = await adapter.create({input:'Look up example',tools,reasoningEffort:'max'});
    assert.equal(requests[0].tools[0].strict,false);
    assert.deepEqual(requests[0].tools[0].parameters.required,['query']);
    assert.equal(first.tool_calls[0].call_id,'call_fixture');
    assert.equal(first.usage_delta.cached_input_tokens,50);
    const next = await adapter.continueWithToolOutputs({providerState:first.provider_state,toolOutputs:[{call_id:'call_fixture',output:'{"ok":true}'}],tools});
    assert.equal(requests[1].previous_response_id,'resp_call');
    assert.equal(requests[1].input[0].call_id,'call_fixture');
    assert.equal(next.output_text,'Verified with a tool');
    assert.ok(next.cost.total_usd > 0);
    await assert.rejects(adapter.create({input:'x',tools,toolChoice:'required'}),/tool_choice_not_supported:meta:only_auto/);
    assert.equal(requests.length,2);
  });
});
