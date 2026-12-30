import test from 'node:test';
import assert from 'node:assert/strict';
import { promptModelPreferences, reasoningOptions } from '../../src/commands/preferences.js';
import { browseModels, modelInventoryRows, modelDiscoveryIssue, collectModelsStatus } from '../../src/commands/models.js';
import { dispatchShellLine, withSelectorInput } from '../../src/commands/shell.js';
import { renderHomeScreen } from '../../src/ui/home-screen.js';
import { renderStatusLine } from '../../src/ui/cli/prompt-box.js';
import { listModelCatalog } from '../../src/models/catalog.js';

const model = (i, effort = ['auto']) => ({
  model_key: 'anthropic:test-' + i, provider: 'anthropic', provider_model_id: 'test-' + i,
  label: 'Test ' + i, availability: 'available', availability_source: 'provider_api',
  reasoning_efforts: effort, service_tiers: ['default'], capabilities: { agent_runtime: true },
});
test('model picker scrolls complete inventory, not a per-provider cap, and offers only selected reasoning', async () => {
  const models = Array.from({ length: 24 }, (_, i) => model(i, i === 21 ? ['auto','low','high'] : ['auto']));
  const status = { availableModels: models.slice(0,20), accountInventory: { ok: true, availableModels: models.slice(20) } };
  const prompts = [];
  const selected = await promptModelPreferences({}, {}, {
    collectModelsStatusImpl: async () => status,
    selectImpl: async p => { prompts.push(p); return prompts.length === 1 ? models[21].model_key : 'high'; },
  });
  assert.equal(prompts[0].maxItems, 8);
  assert.equal(prompts[0].options.length, 26);
  assert.match(prompts[0].options.find(row => row.value === models[21].model_key).hint, /account vault/);
  assert.deepEqual(prompts[1].options.map(r => r.value), ['auto','low','high']);
  assert.equal(prompts.length, 2);
  assert.equal(selected.modelPreference, models[21].model_key);
  assert.equal(selected.reasoningEffort, 'high');
});
test('models without reasoning skip the reasoning and processing prompts', async () => {
  let count = 0;
  const selected = await promptModelPreferences({}, { reasoningEffort: 'high', serviceTier: 'fast' }, {
    collectModelsStatusImpl: async () => ({ availableModels: [model(1)] }),
    selectImpl: async () => { count++; return model(1).model_key; },
  });
  assert.equal(count, 1);
  assert.equal(selected.reasoningEffort, 'auto');
  assert.equal(selected.serviceTier, 'default');
});
test('provider-declared reasoning takes priority over stale static reference', () => {
  const record = listModelCatalog().find(r => (r.reasoning_efforts || []).some(x => x !== 'auto'));
  assert.ok(record);
  const snapshot = { ...record, availability: 'available', availability_source: 'provider_api', reasoning_efforts: [], default_reasoning_effort: null };
  assert.deepEqual(reasoningOptions(record.model_key, snapshot).map(r => r.value), ['auto']);
});
test('read-only models browser keeps all entries in an eight-row viewport', async () => {
  const availableModels = Array.from({ length: 24 }, (_, i) => model(i));
  let out = '';
  await browseModels({ availableModels }, { selectImpl: async p => {
    assert.equal(p.maxItems, 8); assert.equal(p.options.length, 24); return model(23).model_key;
  }, write: s => { out += s; } });
  assert.match(out, /anthropic:test-23/);
  assert.match(out, /Read-only/);
});
test('Ollama embedding inventory stays visible but is not selected as chat', async () => {
  const { modelOptions } = await import('../../src/commands/preferences.js');
  const status = { local: { online: true, embedModel: 'special:latest', models: [{ name: 'special:latest' }, { name: 'nomic-embed-text:latest' }, { name: 'qwen:latest' }] } };
  assert.equal(modelInventoryRows(status).length, 3);
  const choices = modelOptions(status, { all: true });
  assert.ok(choices.some(x => x.value === 'ollama:qwen:latest'));
  assert.ok(!choices.some(x => x.value === 'ollama:special:latest' || x.value === 'ollama:nomic-embed-text:latest'));
});
test('provider errors are categorized, not echoed as credential-bearing strings', async () => {
  const detail = 'Incorrect API key provided: synthetic-secret-key-not-real';
  assert.match(modelDiscoveryIssue(detail), /credential rejected/);
  assert.doesNotMatch(modelDiscoveryIssue(detail), /synthetic-secret/);
  const status = await collectModelsStatus({ env: {}, includeLocal: false, includeAccount: false,
    resolveCredential: async provider => provider === 'openai' ? { configured: true, value: 'synthetic-only', source: 'test' } : null,
    providerFetchImpl: async () => new Response(JSON.stringify({ error: { message: detail } }), { status: 401 }),
  });
  assert.doesNotMatch(JSON.stringify(status), /synthetic-secret-key-not-real/);
});
test('/agent help uses canonical CLI and goals use the selected model turn', async () => {
  const calls = [];
  const state = { interactive: false, write: () => {}, runCliCommand: async (argv, opts) => { calls.push(argv); assert.equal(opts.shell, false); return { status: 0 }; },
    runModelTurn: async goal => { calls.push(goal); } };
  await dispatchShellLine('/agent help', state);
  await dispatchShellLine('/agent list --registry', state);
  await dispatchShellLine('/agent inspect this repository', state);
  assert.deepEqual(calls, [['agent','help'], ['agent','list','--registry'], 'inspect this repository']);
});
test('wide startup lockup preserves reserved prompt rows and offers useful commands', () => {
  const screen = renderHomeScreen({ version: '2.6.24', cwd: '~/demo', branch: 'main', cols: 120, rows: 40 });
  assert.match(screen, /AgentSam \(v2\.6\.24\)/);
  assert.match(screen, /\/model/);
  assert.doesNotMatch(screen, /\x1b\[2;39m/);
  assert.equal(screen.trimEnd().length > 0, true);
  assert.match(renderStatusLine({ model: 'model', reasoning: 'high', processing: 'fast', cwd: '~/demo', cols: 120, color: false }), /model · effort high · fast · ~\/demo/);
});

test('selector owns readline keypress and resize; never echoes or dispatches sensitive input even on cancellation', async () => {
  const canary='synthetic-no-real-credential';
  const events=[];
  const rl={line:'',history:['/model'],pause(){events.push('pause')},resume(){events.push('resume')},
    _ttyWrite(value){events.push(value);this.line+=value},_refreshLine(){events.push('refresh')}};
  const originalWrite=rl._ttyWrite, originalRefresh=rl._refreshLine;
  const state={rl,promptBox:{suspend(){events.push('suspend')},resume(options){assert.equal(options.redraw,false);events.push('resume chrome')}}};
  await assert.rejects(withSelectorInput(state,async()=>{
    rl._ttyWrite(canary);rl._refreshLine();
    await withSelectorInput(state,async()=>rl._ttyWrite(canary));
    throw new Error('cancelled');
  }),/cancelled/);
  assert.equal(rl._ttyWrite,originalWrite);
  assert.equal(rl._refreshLine,originalRefresh);
  assert.deepEqual(rl.history,['/model']);
  assert.equal(rl.line,'');
  assert.equal(state.selectorInputActive,false);
  assert.deepEqual(events,['pause','suspend','resume chrome','resume']);
});
