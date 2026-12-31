import test from 'node:test';
import assert from 'node:assert/strict';
import { runRun } from '../../src/commands/run.js';

test('multi-child CLI sends one existing ACP request and prints every dispatch', async () => {
  const children=[{objective:'Review release notes',role:'research',model_key:'meta:muse-spark-1.3'},{objective:'Review migration',role:'review',model_key:'openai:gpt-6-luna'}];
  const calls=[], output=[];
  const client={spawn:async (id,input)=>{
    calls.push({id,input});
    return {parent_run_id:id,child_run_ids:['child_a','child_b'],status:'running',dispatches:[{run_id:'child_a',approval_id:'approval_a'},{run_id:'child_b',error:'runtime_offline'}]};
  }};
  await runRun(['spawn','root','--children-json',JSON.stringify(children)],{client,write:v=>output.push(v)});
  assert.equal(calls.length,1);assert.deepEqual(calls[0].input.children,children);
  assert.match(output.join(''),/child_a.*child_b/);
  assert.match(output.join(''),/approval_a/);assert.match(output.join(''),/runtime_offline/);
  await assert.rejects(runRun(['spawn','root','--children-json','[]'],{client}),/run_children_json_invalid/);
  await assert.rejects(runRun(['spawn','root','--children-json',JSON.stringify(children),'--local-db'],{client}),/run_children_requires_hosted_policy/);
  await assert.rejects(runRun(['spawn','root','--children-json',JSON.stringify([{objective:'Test',model_key:'--bad'}])],{client}),/run_children_json_invalid/);
  await assert.rejects(runRun(['start','--objective','Test','--model','--bad'],{client}),/run_model_key_invalid/);
  assert.equal(calls.length,1);
});

test('run tree prints per-run model, elapsed time, token counters and recorded spend', async () => {
  const output=[];
  const tree={id:'root',status:'running',mode:'agent',modelKey:'openai:gpt-6-luna',modelCallCount:0,children:[
    {id:'child_a',status:'completed',modelKey:'meta:muse-spark-1.3',modelCallCount:2,inputTokens:100,outputTokens:20,costUsd:0.0123,startedAt:1000,completedAt:4000},
    {id:'child_b',status:'queued',modelKey:'openai:gpt-6-luna',modelCallCount:0},
  ]};
  await runRun(['tree','root'],{client:{tree:async()=>tree},write:v=>output.push(v)});
  assert.match(output.join(''),/child_a.*meta:muse-spark-1\.3.*3s.*100 in \/ 20 out.*recorded \$0\.012300/);
  assert.match(output.join(''),/child_b.*openai:gpt-6-luna.*no recorded model calls/);
  output.length=0;
  await runRun(['tree','root','--json'],{client:{tree:async()=>tree},write:v=>output.push(v)});
  assert.deepEqual(JSON.parse(output.join('')),tree);
});
