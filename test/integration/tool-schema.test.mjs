import test from 'node:test';
import assert from 'node:assert/strict';
import { compileToolSchema, restoreOptionalArguments } from '../../src/providers/tool-schema.js';
import { createCapabilityAdapter } from '../../src/agent/capability-adapter.js';
import { buildAgentToolSurface } from '../../src/agent/responses-runner.js';
import { createOpenAIResponsesAdapter } from '../../src/providers/openai-responses.js';
import { createGeminiGenerateContentAdapter } from '../../src/providers/gemini-generate-content.js';

const canonical = { $schema: 'https://json-schema.org/draft/2020-12/schema', $id: 'sample', type: 'object', properties: {
  text: { type: 'string' }, rows: { type: 'array', items: { type: 'object', properties: { label: { type: 'string', enum: ['x'] } } } },
  additionalProperties: { type: 'string' },
}, required: ['text'] };

test('strict compiler recursively closes objects and makes omitted fields nullable without mutating canonical input', () => {
  const original = structuredClone(canonical);
  const { providerSchema: s } = compileToolSchema({ provider: 'openai', canonicalSchema: canonical });
  assert.equal(s.additionalProperties, false);
  assert.deepEqual(s.required, ['text', 'rows', 'additionalProperties']);
  assert.equal(s.properties.rows.anyOf[0].items.additionalProperties, false);
  assert.deepEqual(s.properties.rows.anyOf[0].items.required, ['label']);
  assert.deepEqual(s.properties.rows.anyOf[0].items.properties.label.anyOf, [{ type: 'string', enum: ['x'] }, { type: 'null' }]);
  assert.deepEqual(canonical, original);
  assert.deepEqual(restoreOptionalArguments({ text: 'x', rows: [{ label: null }], additionalProperties: null }, canonical), { text: 'x', rows: [{}] });
});

test('all executable capability schemas compile for both providers, including actual knowledge.search arguments', () => {
  for (const descriptor of createCapabilityAdapter().toolDescriptors()) {
    for (const provider of ['openai', 'gemini']) assert.ok(compileToolSchema({ provider, canonicalSchema: descriptor.input_schema, strict: descriptor.strict !== false, name: descriptor.name }).hash);
    if (descriptor.name === 'knowledge.search') assert.equal(descriptor.input_schema.properties.text.type, 'string');
  }
});

test('bad schemas fail before provider fetch, with actionable paths', async () => {
  for (const schema of [
    { type: 'object', properties: {}, required: ['missing'] },
    { type: 'object', properties: { x: { $ref: 'https://remote/schema' } } },
    { type: 'object', properties: { x: { type: 'array' } } },
    { type: 'object', properties: { x: { type: 'invalid' } } },
  ]) {
    let requests = 0;
    const adapter = createOpenAIResponsesAdapter({ apiKey: 'test', fetchImpl: async () => { requests++; } });
    await assert.rejects(adapter.create({ model: 'gpt-6-astra', input: 'test', tools: [{ type: 'function', name: 'broken', parameters: schema }] }), /tool_schema_invalid:openai:broken:/);
    assert.equal(requests, 0);
  }
});

test('Gemini uses JSON Schema declaration field and preserves canonical optionality', async () => {
  let body;
  const adapter = createGeminiGenerateContentAdapter({ apiKey: 'test', fetchImpl: async (_, init) => {
    body = JSON.parse(init.body);
    return { ok: true, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'ok' }] } }] }) };
  } });
  await adapter.create({ modelRecord: { provider: 'gemini', provider_model_id: 'fixture' }, input: 'test', tools: [{ name: 'sample', parameters: canonical }] });
  const declaration = body.tools[0].functionDeclarations[0];
  assert.equal(declaration.parameters, undefined);
  assert.equal(declaration.parametersJsonSchema.$schema, undefined);
  assert.equal(declaration.parametersJsonSchema.$id, undefined);
  assert.deepEqual(declaration.parametersJsonSchema.required, ['text']);
  assert.equal(declaration.parametersJsonSchema.properties.additionalProperties.type, 'string');
});

test('Gemini preserves canonical conversation roles instead of JSON-stringifying turns', async () => {
  let body;
  const adapter = createGeminiGenerateContentAdapter({
    apiKey: 'test',
    fetchImpl: async (_, init) => {
      body = JSON.parse(init.body);
      return { ok: true, json: async () => ({ candidates: [{ content: { role: 'model', parts: [{ text: 'OK' }] } }] }) };
    },
  });
  await adapter.create({
    modelRecord: { provider: 'gemini', provider_model_id: 'fixture' },
    input: [
      { role: 'system', content: 'Be concise.' },
      { role: 'user', content: 'What is HTML5?' },
      { role: 'assistant', content: 'HTML is markup.' },
      { role: 'user', content: 'Show me a page.' },
    ],
  });
  assert.equal(body.systemInstruction.parts[0].text, 'Be concise.');
  assert.deepEqual(body.contents, [
    { role: 'user', parts: [{ text: 'What is HTML5?' }] },
    { role: 'model', parts: [{ text: 'HTML is markup.' }] },
    { role: 'user', parts: [{ text: 'Show me a page.' }] },
  ]);
  assert.equal(body.contents[0].parts[0].text.includes('"role":"system"'), false);
});

test('headless coding reserves a bounded file reader instead of selecting only write tools',()=>{
  const adapter=createCapabilityAdapter({projectRoot:process.cwd()});
  const prompt='Implement SAM-001: inspect the repository manifest, operation registry, source files and tests';
  const headless=buildAgentToolSurface(adapter,prompt,{headlessCoding:true,maxTools:8,schemaProvider:'openai'});
  assert.equal(headless.tools.length<=8,true);
  for(const id of ['workspace.list','workspace.search','workspace.read']){
    assert.ok(headless.descriptors.some(t=>t.name===id),'headless coding requires '+id);
  }
  assert.equal(headless.descriptors.some(t=>t.name==='capability.invoke'),true);
  const regular=buildAgentToolSurface(adapter,'What models are available?',{maxTools:8,schemaProvider:'openai'});
  assert.equal(regular.descriptors.slice(0,4).map(t=>t.name).join(','),
    'capability.search,capability.describe,capability.status,capability.invoke');
});

test('headless coding defaults include inspection, scoped editing and test execution without granting them',()=>{
 const adapter=createCapabilityAdapter({projectRoot:process.cwd()});
 const turn=buildAgentToolSurface(adapter,
   'Inspect, edit the repository source and execute the npm unit test',
   {headlessCoding:true,schemaProvider:'openai'});
 assert.ok(turn.tools.length<=12);
 for(const id of ['capability.search','capability.describe','capability.status','capability.invoke',
   'workspace.list','workspace.search','workspace.read','workspace.write','test.run','workspace.patch']){
   assert.ok(turn.descriptors.some(d=>d.name===id),'required coding tool '+id);
 }
 assert.equal(turn.descriptors.find(d=>d.name==='workspace.write').side_effects,'filesystem-write');
 assert.equal(turn.descriptors.find(d=>d.name==='test.run').side_effects,'filesystem-write');
 assert.equal(turn.descriptors.find(d=>d.name==='workspace.patch').side_effects,'filesystem-write');
 assert.ok(turn.descriptors.length>10,'headless must retain task-specific selection beyond bootstrap');
});

test('generic router authorizes the real scoped operation, not the routing envelope', async () => {
 const {mkdtempSync,writeFileSync,readFileSync,rmSync}=await import('node:fs');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const root=mkdtempSync(join(tmpdir(),'agentsam-router-'));
 try {
   writeFileSync(join(root,'note.txt'),'old');
   const observed=[];
   let allow=false;
   const adapter=createCapabilityAdapter({projectRoot:root, authorizeCapability:async request=>{
     observed.push(request.capability.id);return allow || request.capability.side_effects==='none';
   }});
   assert.equal(adapter.delegatesAuthorization('capability.invoke'),true);
   assert.equal(adapter.delegatesAuthorization('workspace.patch'),false);
   assert.equal(createCapabilityAdapter({projectRoot:root}).delegatesAuthorization('capability.invoke'),false);
   const read=await adapter.invoke('capability.invoke',{capability_id:'workspace.read',input:{path:'note.txt'}});
   const digest=read.result.result.sha256;
   const patch={capability_id:'workspace.patch',input:{path:'note.txt',expected_sha256:digest,old_text:'old',new_text:'new'}};
   assert.equal((await adapter.invoke('capability.invoke',patch)).result.ok,false);
   assert.equal(readFileSync(join(root,'note.txt'),'utf8'),'old');
   allow=true;
   assert.equal((await adapter.invoke('capability.invoke',patch)).result.ok,true);
   assert.equal(readFileSync(join(root,'note.txt'),'utf8'),'new');
   assert.deepEqual(observed,['workspace.read','workspace.patch','workspace.patch']);
 } finally {rmSync(root,{recursive:true,force:true});}
});
