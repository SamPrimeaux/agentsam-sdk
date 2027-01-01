import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {inspectEvolution,runEvolutionWorkflow,validateEvolutionWorkflow} from '../../src/workflows/evolution.js';
import {readPackageGraph} from '../../src/repository/impact.js';
import {runLocalWorkflow} from '../../src/workflows/local.js';
import {projectSourceWorkflows} from '../../src/workflows/catalog.js';
import {fileURLToPath} from 'node:url';

const workflow=JSON.parse(readFileSync(new URL('../../.agentsam/workflows/ecosystem-evolution.json',import.meta.url)));
function fixture(t){
  const root=mkdtempSync(path.join(tmpdir(),'agentsam-evolution-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'}).trim();
  function put(file,contents){const target=path.join(root,file);mkdirSync(path.dirname(target),{recursive:true});writeFileSync(target,typeof contents==='string'?contents:JSON.stringify(contents));}
  git('init','-q');git('config','user.email','evolution@example.invalid');git('config','user.name','Evolution fixture');
  put('.agentsam/workflows/ecosystem-evolution.json',workflow);
  put('package.json',{name:'sdk'});
  put('packages/core/package.json',{name:'core'});
  put('apps/app/package.json',{name:'app',dependencies:{core:'1'}});
  put('packages/core/code.js','a');
  put('protocol/rpc/v1/runtime.proto','syntax = "proto3";');
  put('repository.contracts.json',{schema:'agentsam.repository-contracts.v1',contracts:[{contract_key:'runtime',contract_version:'1',manifest_path:'protocol/rpc/v1/runtime.proto'}]});
  git('add','.');git('commit','-qm','base');const base=git('rev-parse','HEAD');
  git('update-ref','refs/remotes/origin/main',base);
  return {root,git,put,base,commit(){git('add','.');git('commit','-qm','change');return git('rev-parse','HEAD');}};
}
test('immutable source, transitive impact, no automatic release or worktree changes',t=>{
  const f=fixture(t);f.put('packages/core/code.js','b');const head=f.commit();
  const r=inspectEvolution({root:f.root});
  assert.equal(r.source.git_sha,head);
  assert.equal(r.source.base_sha,f.base);
  assert.deepEqual(r.impact.packages,['app','core','sdk']);
  assert.equal(r.impact.selection_authority,false);
  assert.equal(r.contracts.declarations.length,1);
  assert.match(r.contracts.declarations[0].content_sha256,/^[a-f0-9]{64}$/);
  assert.deepEqual(r.contracts.wire_changed_paths,[]);
  assert.equal(r.worktrees.registered_count,1);
  assert.equal(r.worktrees.entries[0].current,true);
  assert.equal(r.delivery.release_status,'unverified');
  assert.equal(r.delivery.merge_authority,false);
  assert.equal(r.delivery.publication_authority,false);
  assert.equal(r.worktrees.cleanup_authority,false);
  assert.equal(f.git('status','--porcelain'),'');
  assert.equal(inspectEvolution({root:f.root}).observation_digest,r.observation_digest);
});
test('dirty manifest and contract edits never contaminate immutable committed evidence',t=>{
  const f=fixture(t);const clean=inspectEvolution({root:f.root});
  f.put('packages/core/package.json',{name:'impostor'});
  f.put('protocol/rpc/v1/runtime.proto','dirty');
  const dirty=inspectEvolution({root:f.root});
  assert.equal(dirty.source.checkout_dirty,true);
  assert.ok(dirty.delivery.blockers.includes('checkout_dirty'));
  assert.deepEqual(dirty.contracts,clean.contracts);
  assert.deepEqual(dirty.impact,clean.impact);
  assert.ok(readPackageGraph(f.root,f.base).nodes.some(n=>n.name==='core'));
});
test('changed contracts and unavailable comparison baseline are not compatibility proof',t=>{
  const f=fixture(t);f.put('protocol/rpc/v1/runtime.proto','syntax = "proto3"; message New {}');f.commit();
  const changed=inspectEvolution({root:f.root});
  assert.deepEqual(changed.contracts.wire_changed_paths,['protocol/rpc/v1/runtime.proto']);
  assert.equal(changed.contracts.compatibility,'unverified');
  assert.equal(changed.impact.mode,'broad');
  const unknown=inspectEvolution({root:f.root,base:'a'.repeat(40)});
  assert.equal(unknown.contracts.wire_changed_paths,null);
  assert.equal(unknown.impact.mode,'broad');
});
test('malformed workflow and shell operation injection rejected; no source writes',t=>{
  const f=fixture(t);const tampered=structuredClone(workflow);tampered.steps[0].operation='shell';
  assert.throws(()=>validateEvolutionWorkflow(tampered),/invalid_ecosystem/);
  f.put('.agentsam/workflows/ecosystem-evolution.json',tampered);f.commit();
  const output=[];assert.equal(runEvolutionWorkflow(['run','ecosystem-evolution','--json'],{root:f.root,write:v=>output.push(v)}),2);
  assert.match(output.join(''),/invalid_ecosystem/);
});
test('existing CLI local route reviews and runs the declared workflow with JSON evidence',async t=>{
  const f=fixture(t);const out=[];
  assert.equal(await runLocalWorkflow(['review','ecosystem-evolution'],{root:f.root,write:v=>out.push(v)}),0);
  assert.equal(JSON.parse(out.pop()).workflow_key,'ecosystem-evolution');
  assert.equal(await runLocalWorkflow(['run','ecosystem-evolution','--base',f.base,'--json'],{root:f.root,write:v=>out.push(v)}),0);
  assert.equal(JSON.parse(out.pop()).delivery.release_status,'unverified');
  assert.equal(await runLocalWorkflow(['run','ecosystem-evolution','--publish'],{root:f.root,write:v=>out.push(v)}),2);
});

test('canonical CI plan retains the observation without changing its verdict or selection',t=>{
  const f=fixture(t);
  const out=path.join(f.root,'.git','ecosystem-observation.json');
  const entry=new URL('../../scripts/ci/control-plane.mjs',import.meta.url);
  const run=(extra={})=>JSON.parse(execFileSync(process.execPath,[fileURLToPath(entry),'plan'],{
    cwd:f.root,encoding:'utf8',env:{PATH:process.env.PATH,HOME:process.env.HOME,GITHUB_EVENT_NAME:'local',...extra},
  }));
  const original=run();
  const integrated=run({CI_EVOLUTION_PATH:out});
  assert.deepEqual(integrated,original);
  const observation=JSON.parse(readFileSync(out));
  assert.equal(observation.observation_status,'observed');
  assert.equal(observation.source.git_sha,f.base);
  assert.equal(observation.source.base_kind,'ci_event_range');
  assert.equal(observation.source.base_sha,null);
  assert.equal(observation.impact.mode,'broad');
  assert.equal(observation.delivery.publication_authority,false);
});

test('same workflow catalog admits the exact lifecycle graph and rejects injected operations before CI fanout',t=>{
  const f=fixture(t);
  const projected=projectSourceWorkflows(f.root);
  assert.equal(projected.length,1);
  assert.equal(projected[0].workflow_key,'ecosystem-evolution');
  assert.equal(projected[0].platform,'portable');
  assert.equal(projected[0].is_active,false);
  assert.deepEqual(projected[0].steps,workflow.steps);
  const bad=structuredClone(workflow);
  bad.steps[0].operation='evil';
  f.put('.agentsam/workflows/ecosystem-evolution.json',bad);
  f.commit();
  assert.throws(()=>projectSourceWorkflows(f.root),/invalid_ecosystem_evolution_workflow/);
  const entry=fileURLToPath(new URL('../../scripts/ci/control-plane.mjs',import.meta.url));
  assert.throws(()=>execFileSync(process.execPath,[entry,'plan'],{
    cwd:f.root,encoding:'utf8',env:{PATH:process.env.PATH,HOME:process.env.HOME,GITHUB_EVENT_NAME:'local'},
    stdio:['ignore','pipe','pipe'],
  }),err=>err.status===1&&/invalid_ecosystem_evolution_workflow/.test(err.stderr));
});
