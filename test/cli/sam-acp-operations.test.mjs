import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AgentSamClient } from '../../src/sam/client.js';
test('ACP runs and spawn use the configured control plane via canonical discovery and invoke', async () => {
  const seen = [];
  const controlPlane = {
    async start(input) { seen.push(['start', input]); return {run_id:'parent'}; },
    async spawn(id, input) { seen.push(['spawn', id, input]); return {child_run_id:'child'}; },
    async getRun(id) { return {id}; },
  };
  const client = new AgentSamClient({autoSeed:false, controlPlane});
  const discovered = await client.discover({query:'agent.run'});
  assert.deepEqual(discovered.operations.map(row=>row.id).sort(), ['agent.run.get','agent.run.spawn','agent.run.start']);
  const start = await client.invoke('agent.run.start', {objective:'fixture',model_key:'fixture-model'});
  assert.equal(start.ok,true);
  assert.equal(start.data.run_id,'parent');
  const spawn = await client.invoke('agent.run.spawn',{run_id:'parent',input:{objective:'child fixture'}});
  assert.equal(spawn.ok,true);
  assert.equal(spawn.data.child_run_id,'child');
  assert.equal(seen[0][1].model_key,'fixture-model');
  assert.equal(seen[1][1],'parent');
  const invalid=await client.invoke('agent.run.spawn',{input:{}});
  assert.equal(invalid.ok,false);
  assert.equal(seen.length,2);
  const unavailable = new AgentSamClient({autoSeed:false});
  assert.equal((await unavailable.discover({query:'agent.run'})).count,0);
  assert.equal((await unavailable.invoke('agent.run.spawn',{run_id:'parent'})).ok,false);
});

test('provider agent definitions and sessions require host authorization and discover only bound methods', async()=>{
  const seen=[];
  const agentProvider={provider:'openai',createAgent:async body=>{seen.push(body);return {id:'saved-agent'};},
    createSession:async body=>({id:'session',agent_id:body.agent_id})};
  const blocked=new AgentSamClient({autoSeed:false,agentProvider});
  assert.equal((await blocked.invoke('agent.definition.create',{name:'fixture'})).ok,false);
  assert.equal(seen.length,0);
  const client=new AgentSamClient({autoSeed:false,agentProvider,authorizeCapability:async()=>true});
  assert.ok((await client.discover({query:'agent.definition.create'})).operations.some(x=>x.id==='agent.definition.create'));
  const definition=await client.invoke('agent.definition.create',{name:'fixture',model:'fixture-model'});
  assert.equal(definition.ok,true);
  assert.equal(definition.data.id,'saved-agent');
  const session=await client.invoke('agent.session.create',{agent_id:'saved-agent',input:'fixture'});
  assert.equal(session.ok,true);
  assert.equal(session.data.agent_id,'saved-agent');
  assert.equal((await client.invoke('agent.definition.create',{default_environment:{env:{SECRET:'fixture'}}})).ok,false);
  assert.equal(seen.length,1);
});

test('provider-managed container lifecycle uses canonical runtime operation IDs', async()=>{
  const seen=[];
  const agentProvider={provider:'openai',createContainer:async body=>{seen.push(body);return {id:'cntr_fixture'};},
    listContainers:async()=>({data:[{id:'cntr_fixture'}]}),
    getContainer:async id=>({id}),
    deleteContainer:async id=>({id,deleted:true})};
  const client=new AgentSamClient({autoSeed:false,agentProvider,authorizeCapability:async()=>true});
  const ids=(await client.discover({module:'container',limit:100})).operations.map(x=>x.id);
  assert.deepEqual(ids.sort(),['container.create','container.delete','container.inspect','container.list']);
  const container=await client.invoke('container.create',{name:'fixture',memory_limit:'4g',network_policy:{type:'disabled'}});
  assert.equal(container.ok,true); assert.equal(container.data.id,'cntr_fixture');
  assert.equal((await client.invoke('container.inspect',{id:container.data.id})).data.id,container.data.id);
  assert.equal((await client.invoke('container.delete',{id:container.data.id})).data.deleted,true);
  assert.equal((await client.invoke('container.create',{network_policy:{domain_secrets:[{value:'fixture'}]}})).ok,false);
  assert.equal(seen.length,1);
  assert.equal((await client.invoke('container.exec',{id:container.data.id,command:'ls'})).ok,false);
  const blocked=new AgentSamClient({autoSeed:false,agentProvider});
  assert.equal((await blocked.invoke('container.create',{name:'fixture'})).ok,false);
});

test('agent.run.complete is a registered write operation projected from the ACP client, not a second executor', async () => {
  const { createAcpOperations } = await import('../../src/sam/packs/acp.js');
  const calls = [];
  const ops = createAcpOperations({ complete: async (id, input) => { calls.push([id, input]); return { run_id: id, status: 'completed' }; } });
  assert.deepEqual(ops.map((op) => op.id), ['agent.run.complete']);
  assert.equal(ops[0].risk, 'write');
  assert.equal(ops[0].execution.model, 'never');
  await ops[0].handler({ run_id: 'arun_1', input: { status: 'completed' } });
  assert.deepEqual(calls, [['arun_1', { status: 'completed' }]]);
});

test('every agent.run operation that can spend or touches the ledger declares its spend control', async () => {
  const { createAcpOperations } = await import('../../src/sam/packs/acp.js');
  const noop = async () => ({});
  const control = Object.fromEntries(['start', 'getRun', 'spawn', 'complete', 'cancel', 'events', 'tree', 'receipt', 'reserveSpend', 'recordSpend', 'getSpend'].map((name) => [name, noop]));
  const ops = Object.fromEntries(createAcpOperations(control).map((op) => [op.id, op.execution]));
  assert.equal(ops['agent.run.start'].spend_control, 'inherits');
  assert.equal(ops['agent.run.spawn'].spend_control, 'inherits');
  assert.equal(ops['agent.run.spend.reserve'].spend_control, 'reserves');
  assert.equal(ops['agent.run.spend.record'].spend_control, 'records');
  assert.equal(ops['agent.run.spend.get'].spend_control, 'reads');
  for (const [id, execution] of Object.entries(ops)) {
    assert.equal(execution.model, 'never', id);
    if (execution.provider_spend !== 'never') assert.notEqual(execution.spend_control, 'none', id + ' may spend provider money but declares no spend control');
  }
  assert.equal(ops['agent.run.spend.reserve'].provider_spend, 'never', 'reserving budget is not spending it');
  // A control plane without a hosted ledger (local database) exposes no spend operations at all.
  const local = createAcpOperations(Object.fromEntries(['start', 'getRun'].map((name) => [name, noop]))).map((op) => op.id);
  assert.deepEqual(local, ['agent.run.start', 'agent.run.get']);
});
