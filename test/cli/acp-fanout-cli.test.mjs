import test from 'node:test';
import assert from 'node:assert/strict';
import { runRun } from '../../src/commands/run.js';

test('multi-child CLI sends one existing ACP request and prints every dispatch', async () => {
  const children=[{objective:'Review release notes',role:'research'},{objective:'Review migration',role:'review'}];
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
  assert.equal(calls.length,1);
});
