import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openPlanLedger, getPlan, listPlans } from '../../src/commands/plan-ledger.js';
import { invokePlanOperation } from '../../src/capabilities/plan-operations.js';
import { createCapabilityAdapter } from '../../src/agent/capability-adapter.js';

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-plan-portable-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, 'index.js'), 'export const answer=42;\\n');
  return root;
}
const owner = { accountId: 'acct_test' };

test('a fresh project can inspect account plans without config or filesystem writes', t => {
  const root=project(t);
  const ctx=openPlanLedger(root,{readOnly:true,...owner});
  try {
    assert.deepEqual(listPlans(ctx),[]);
    assert.equal(getPlan(ctx,'current'),null);
  } finally { ctx.close(); }
  assert.equal(fs.existsSync(path.join(root,'.agentsam')),false);
});

test('account-owned Plan CRUD works without a repository association', t => {
  const root=project(t);
  const created=invokePlanOperation('plan.create',{title:'Ship account plan',goal:'Prove account scope'},root,owner);
  assert.equal(created.title,'Ship account plan');
  assert.equal(created.account_id,'acct_test');
  assert.equal(created.metadata.repository_id,null);
  const added=invokePlanOperation('plan.step.add',{plan_id:created.id,title:'Inspect contracts',acceptance:['Evidence is attached']},root,owner);
  assert.equal(added.status,'open');
  const next=invokePlanOperation('plan.next',{plan_id:created.id},root,owner);
  assert.equal(next.step.id,added.id);
  assert.throws(()=>invokePlanOperation('plan.step.status',{step_id:added.id,status:'complete'},root,owner),/step_acceptance_incomplete/);
  invokePlanOperation('plan.step.evidence',{step_id:added.id,ref:'index.js',type:'file'},root,owner);
  invokePlanOperation('plan.step.accept',{step_id:added.id,criterion:'Evidence is attached',evidence_ref:'index.js'},root,owner);
  invokePlanOperation('plan.step.status',{step_id:added.id,status:'complete'},root,owner);
  assert.equal(invokePlanOperation('plan.status',{plan_id:created.id,status:'complete'},root,owner).status,'complete');
});

test('Plan and SAM GOAP share one capability adapter with explicit approval and account context',async t=>{
  const root=project(t);
  const denied=createCapabilityAdapter({projectRoot:root,installationContext:owner});
  const response=(await denied.invoke('capability.invoke',{capability_id:'plan.create',input:{title:'Should not exist'}})).result;
  assert.equal(response.error,'capability_not_authorized');
  assert.equal(fs.existsSync(path.join(root,'.agentsam')),false);
  const authorized=createCapabilityAdapter({projectRoot:root,installationContext:owner,
    authorizeCapability:async ({capability,risk})=>capability.id==='plan.create'&&risk==='write'});
  const result=(await authorized.invoke('capability.invoke',{capability_id:'plan.create',input:{title:'Operator-approved'}})).result;
  assert.equal(result.ok,true);
  assert.equal(result.result.account_id,'acct_test');
  const goap=await authorized.invoke('planning.goap',{initialState:{inspected:false,verified:false},
    goal:{verified:true},actions:[{id:'inspect',cost:1,preconditions:{inspected:false},effects:{inspected:true}},
      {id:'verify',cost:1,preconditions:{inspected:true},effects:{verified:true}}]});
  assert.equal(goap.result.ok,true);
  assert.deepEqual(goap.result.action_ids,['inspect','verify']);
  assert.ok(authorized.toolDescriptors().some(x=>x.name==='plan.next'));
});

test('shared storage exposes plans across repositories for one account, never to another account',t=>{
  const a=project(t),b=project(t),c=project(t);
  const db=path.join(a,'shared.sqlite');
  for(const [root,id] of [[a,'local:a'],[b,'local:b'],[c,'local:c']]){
    fs.mkdirSync(path.join(root,'.agentsam'),{recursive:true});
    fs.writeFileSync(path.join(root,'.agentsam','config.json'),JSON.stringify({repository:{id},local:{database:db}}));
  }
  const plan=invokePlanOperation('plan.create',{title:'Account-owned plan'},a,owner);
  const task=invokePlanOperation('plan.step.add',{plan_id:plan.id,title:'Account task'},a,owner);
  const sameAccount=openPlanLedger(b,{readOnly:true,...owner});
  try{assert.equal(getPlan(sameAccount,plan.id).id,plan.id);}finally{sameAccount.close();}
  assert.equal(invokePlanOperation('plan.show',{plan_id:plan.id},b,owner).plan.id,plan.id);
  const otherAccount=openPlanLedger(c,{readOnly:true,accountId:'acct_other'});
  try{assert.equal(getPlan(otherAccount,plan.id),null);}finally{otherAccount.close();}
  assert.equal(invokePlanOperation('plan.show',{plan_id:plan.id},c,{accountId:'acct_other'}).plan,null);
  assert.throws(()=>invokePlanOperation('plan.step.status',{step_id:task.id,status:'running'},c,{accountId:'acct_other'}),/step_not_found/);
});

test('dependency cycles and premature Plan completion are rejected',t=>{
  const root=project(t);
  const plan=invokePlanOperation('plan.create',{title:'Dependency acceptance'},root,owner);
  const x=invokePlanOperation('plan.step.add',{plan_id:plan.id,title:'X'},root,owner);
  const y=invokePlanOperation('plan.step.add',{plan_id:plan.id,title:'Y'},root,owner);
  invokePlanOperation('plan.step.depends',{step_id:y.id,dependency_id:x.id},root,owner);
  assert.throws(()=>invokePlanOperation('plan.step.depends',{step_id:x.id,dependency_id:y.id},root,owner),/dependency_cycle_not_allowed/);
  assert.throws(()=>invokePlanOperation('plan.step.status',{step_id:y.id,status:'running'},root,owner),/step_dependencies_incomplete/);
  assert.throws(()=>invokePlanOperation('plan.status',{plan_id:plan.id,status:'complete'},root,owner),/plan_steps_incomplete/);
});
