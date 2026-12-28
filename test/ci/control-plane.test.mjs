import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { REQUIRED_JOBS, NATIVE_INPUTS, exactBaseProof, loadBaseProof, reuseCandidates, calculateImpact, createPlan, readChangeSet, readPackageGraph, resolveRange, verifyResults } from '../../scripts/ci/control-plane.mjs';
const head = 'a'.repeat(40), base = 'b'.repeat(40);
const root = { name: 'sdk', dir: '.', deps: [] };
const graph = { known: true, nodes: [root,{name:'core',dir:'packages/core',deps:[]},{name:'app',dir:'apps/app',deps:['core']},{name:'desktop',dir:'apps/desktop',deps:['app']},{name:'other',dir:'packages/other',deps:[]}] };
const changes = (paths, known=true) => ({ known, paths, reason: 'fixture' });
const plan = (eventName='pull_request') => createPlan({head,eventName,changes:changes(['packages/core/main.js']),graph});
const results = (eventName='pull_request') => Object.fromEntries([...REQUIRED_JOBS,'ui'].map((j)=>[j,{result:j==='ui'&&eventName==='pull_request'?'skipped':'success'}]));
test('reverse dependency closure tracks all transitive manifest consumers and root',()=>{
  assert.deepEqual(calculateImpact(changes(['packages/core/main.js']),graph).packages,['app','core','desktop','sdk']);
});
test('global, unknown, dependency, and unavailable inputs broaden rather than hide work',()=>{
  for(const values of [changes(['migrations/d1/a.sql']),changes(['packages/core/package.json']),changes(['apps/app/package-lock.json']),changes(['packages/core/Cargo.toml']),changes([],false)]) assert.equal(calculateImpact(values,graph).mode,'broad');
  assert.equal(calculateImpact(changes(['packages/core/main.js']),{...graph,nodes:[...graph.nodes,{name:'core',dir:'packages/duplicate',deps:[]}]}).mode,'broad');
});
test('without base evidence all existing jobs run; manual/push require UI',()=>{
  const pr=plan(); assert.equal(pr.selection_authority,false); assert.deepEqual(pr.allowed_skipped_jobs,['ui']); assert.ok(pr.required_jobs.includes('runtime-conformance'));
  assert.ok(verifyResults({plan:pr,needs:results(),head,eventName:'pull_request'}).ok);
  const push=plan('push'); assert.deepEqual(push.allowed_skipped_jobs,[]);
  assert.ok(verifyResults({plan:push,needs:results('push'),head,eventName:'push'}).ok);
  assert.equal(verifyResults({plan:push,needs:results(),head,eventName:'push'}).ok,false);
});
test('required skipped, failed, cancelled or missing job never produces green',()=>{
  for(const status of ['skipped','failure','cancelled',null]) { const needs=results();needs.sdk.result=status; assert.equal(verifyResults({plan:plan(),needs,head,eventName:'pull_request'}).ok,false); }
  const needs=results();delete needs.packaging;assert.throws(()=>verifyResults({plan:plan(),needs,head,eventName:'pull_request'}),/inventory_mismatch/);
  const extra=results();extra.unmapped={result:'success'};assert.throws(()=>verifyResults({plan:plan(),needs:extra,head,eventName:'pull_request'}),/inventory_mismatch/);
});
test('stale source or event and edited plan cannot promote a result',()=>{
  assert.throws(()=>verifyResults({plan:plan(),needs:results(),head:base,eventName:'pull_request'}),/stale_plan/);
  assert.throws(()=>verifyResults({plan:plan(),needs:results(),head,eventName:'push'}),/stale_plan/);
  const edited=plan();edited.required_jobs=edited.required_jobs.filter(j=>j!=='sdk');assert.throws(()=>verifyResults({plan:edited,needs:results(),head,eventName:'pull_request'}),/invalid_plan/);
});
test('range uses actual event predecessor; manual and missing predecessor are broad',()=>{
  assert.equal(resolveRange({eventName:'push',event:{before:base},head}).base,base);
  assert.equal(resolveRange({eventName:'pull_request',event:{pull_request:{base:{sha:base}}},head}).base,base);
  assert.equal(resolveRange({eventName:'workflow_dispatch',event:{before:base},head}).base,null);
  assert.equal(resolveRange({eventName:'push',event:{before:'0'.repeat(40)},head}).base,null);
  assert.throws(()=>resolveRange({eventName:'push',head:'--bad'}),/invalid_head/);
});
test('real Git committed delete, rename, spaces, manifest graph and non-ancestor handling',t=>{
  const dir=mkdtempSync(path.join(tmpdir(),'agentsam-ci-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',args,{cwd:dir,encoding:'utf8'}).trim();
  git('init','-q');git('config','user.email','ci@example.test');git('config','user.name','CI fixture');
  mkdirSync(path.join(dir,'packages','a'),{recursive:true});mkdirSync(path.join(dir,'apps','b'),{recursive:true});
  writeFileSync(path.join(dir,'package.json'),JSON.stringify({name:'sdk'}));
  writeFileSync(path.join(dir,'packages/a/package.json'),JSON.stringify({name:'a'}));
  writeFileSync(path.join(dir,'apps/b/package.json'),JSON.stringify({name:'b',dependencies:{a:'1'}}));
  writeFileSync(path.join(dir,'packages/a','old name.js'),'0');git('add','.');git('commit','-qm','base');const before=git('rev-parse','HEAD');
  git('mv','packages/a/old name.js','packages/a/new name.js');git('commit','-qm','rename');const after=git('rev-parse','HEAD');
  const delta=readChangeSet(dir,{base:before,head:after,reason:'fixture'});
  assert.deepEqual(delta.paths,['packages/a/new name.js','packages/a/old name.js']);
  assert.deepEqual(calculateImpact(delta,readPackageGraph(dir,after)).packages,['a','b','sdk']);
  assert.equal(readChangeSet(dir,{base:after,head:before,reason:'fixture'}).known,false);
});

const now=Date.parse('2026-12-28T12:00:00Z');
const baseRun={id:123,workflow_id:90,run_attempt:1,head_sha:base,head_branch:'main',event:'push',status:'completed',conclusion:'success',updated_at:'2026-12-28T11:58:00Z'};
const baseJobs=['verify','runtime-conformance (amd64)','runtime-conformance (arm64)','go (runtime, container, worker)','rc (package, live acceptance)','packaging (installed package, Python tools)'].map(name=>({name,status:'completed',conclusion:'success'}));
const frontend=changes(['apps/local-studio/frontend/src/screens/Example.tsx']);
test('selective plan requires a successful exact main receipt, independently recomputed by final verify',()=>{
  const proof=exactBaseProof(baseRun,baseJobs,base,now);
  const pr=createPlan({head,eventName:'pull_request',changes:frontend,graph,base,baseProof:proof});
  assert.deepEqual(pr.reused_jobs,['runtime-conformance','go','rc','packaging']);
  assert.equal(pr.selection_authority,true);
  const needs=results(); for(const id of pr.reused_jobs)needs[id].result='skipped';
  assert.throws(()=>verifyResults({plan:pr,needs,head,eventName:'pull_request'}),/invalid_plan/);
  assert.ok(verifyResults({plan:pr,needs,head,eventName:'pull_request',expectedPlan:pr}).ok);
  needs.rc.result='failure';
  assert.equal(verifyResults({plan:pr,needs,head,eventName:'pull_request',expectedPlan:pr}).ok,false);
  const manual=createPlan({head,eventName:'workflow_dispatch',changes:frontend,graph,base,baseProof:proof});
  assert.deepEqual(manual.reused_jobs,[]);
  const red=createPlan({head,eventName:'pull_request',changes:frontend,graph,base,baseProof:null});
  assert.deepEqual(red.reused_jobs,[]);
});
test('actual native archives and workflow or dependency inputs force native conformance',()=>{
  for(const file of ['apps/local-studio/backend/worker/index.js','native/agentsam-machine/core/src/daemon.rs','apps/agentsam-go-worker/runtime/go.mod','packages/agentsam-vault/src/a.js','packages/agentsam-contracts/schemas/x.json','python/agentsam_sdk/cli.py','test/fixtures/a.json','.github/workflows/ci.yml','packages/a/package.json','scripts/test-runtime-container.sh']){
    assert.equal(reuseCandidates(changes([file]),'pull_request').includes('runtime-conformance'),false,file);
  }
  const rootPath=path.resolve(import.meta.dirname,'../..');
  for(const name of ['scripts/test-runtime-container.sh','scripts/test-runtime-sandbox-image.sh']){
    const shell=readFileSync(path.join(rootPath,name),'utf8').replace(/\\\n/g,' ');
    const inputs=shell.match(/git archive "\$rev" ([^|]+)\|/)[1].trim().split(/\s+/);
    for(const file of inputs)assert.ok(NATIVE_INPUTS.some(prefix=>prefix===file||prefix===file+'/'||file.startsWith(prefix)&&prefix.endsWith('/')),file);
  }
  assert.deepEqual(reuseCandidates(changes([],false),'push'),[]);
  assert.deepEqual(reuseCandidates(changes(['src/remote-control/cli.js']),'pull_request'),['runtime-conformance']);
});
test('baseline missing, stale, red, wrong source or native architecture skipped cannot authorize that lane',()=>{
  assert.equal(exactBaseProof({...baseRun,conclusion:'failure'},baseJobs,base,now),null);
  assert.equal(exactBaseProof({...baseRun,head_sha:head},baseJobs,base,now),null);
  assert.equal(exactBaseProof({...baseRun,updated_at:'2026-12-25T12:00:00Z'},baseJobs,base,now),null);
  assert.equal(exactBaseProof(baseRun,baseJobs.filter(j=>j.name!=='verify'),base,now),null);
  const skipped=baseJobs.map(j=>j.name==='runtime-conformance (arm64)'?{...j,conclusion:'skipped'}:j);
  assert.ok(!exactBaseProof(baseRun,skipped,base,now).successful_jobs.includes('runtime-conformance'));
});
test('baseline API validates workflow identity and preserves absence as full suite',async()=>{
  const fetchImpl=async url=>Response.json(url.includes('/runs?')?{workflow_runs:[baseRun]}:url.endsWith('/ci.yml')?{id:90}:url.includes('/jobs?')?{jobs:baseJobs}:baseRun);
  const opts={repo:'owner/repo',base,token:'fixture',fetchImpl,now};
  assert.equal((await loadBaseProof(opts)).run_id,123);
  assert.equal((await loadBaseProof({...opts,runId:123})).run_id,123);
  assert.equal(await loadBaseProof({...opts,runId:'bad'}),null);
  assert.equal(await loadBaseProof({...opts,fetchImpl:async()=>new Response('',{status:403})}),null);
});
