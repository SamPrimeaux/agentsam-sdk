import test from 'node:test';
import assert from 'node:assert/strict';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { validateDistributionWorkflow, executeSteps, runDistributionWorkflow, verifyLocalDistributionReceipt } from '../../src/workflows/distribution.js';
import { runWorkflows } from '../../src/commands/workflows.js';
import { nativeOcctToolchainEnv, distributionOcctBinary } from '../../src/workflows/distribution-native-occt.js';

const repo=fileURLToPath(new URL('../../',import.meta.url));
const readFlow=async name=>JSON.parse(await fsp.readFile(path.join(repo,'.agentsam/workflows/distribution-'+name+'.json'),'utf8'));
test('native OCCT toolchain allows only explicit absolute prerequisite paths and owns the binary path',()=>{
  const prefix=path.resolve('occt-prefix');
  assert.deepEqual(nativeOcctToolchainEnv({AGENTSAM_OCCT_PREFIX:prefix,AGENTSAM_OCCT_BIN:'untrusted',TOKEN:'secret'}),{AGENTSAM_OCCT_PREFIX:prefix});
  assert.throws(()=>nativeOcctToolchainEnv({AGENTSAM_OCCT_PREFIX:'relative'}),/invalid_native_toolchain_path/);
  assert.equal(path.dirname(distributionOcctBinary(prefix)),path.join(prefix,'native-occt'));
});

test('all five checked-in native workflows require the complete exact inventory',async()=>{
  for(const name of ['npm','pypi','crates','desktop','all'])validateDistributionWorkflow(await readFlow(name));
  const flow=await readFlow('all');
  assert.throws(()=>validateDistributionWorkflow({...flow,steps:flow.steps.slice(0,-1)}),/missing/);
  assert.throws(()=>validateDistributionWorkflow({...flow,steps:flow.steps.map(s=>s.id==='npm-pack'?{...s,depends_on:[]}:s)}),/invalid_distribution_step/);
  const injected=structuredClone(flow);injected.steps[0].operation='npm-publish';
  assert.throws(()=>validateDistributionWorkflow(injected),/invalid_distribution_step/);
});

test('distribution-all is exactly the npm, pypi and crates lanes combined (no drift)',async()=>{
  const shape=s=>({id:s.id,operation:s.operation,depends_on:s.depends_on,timeout_seconds:s.timeout_seconds});
  const lanes=[];for(const name of ['npm','pypi','crates'])lanes.push(...(await readFlow(name)).steps.map(shape));
  const all=(await readFlow('all')).steps.map(shape);
  const byId=list=>[...list].sort((a,b)=>a.id.localeCompare(b.id));
  assert.deepEqual(byId(all),byId(lanes));
});

test('the desktop lane is a Mac-only lane that is not part of distribution-all',async()=>{
  const desktop=await readFlow('desktop'),all=await readFlow('all');
  assert.deepEqual(desktop.steps.map(s=>s.id),['desktop-prepare','desktop-build','desktop-verify']);
  assert.ok(!all.steps.some(s=>s.id.startsWith('desktop-')),'distribution-all must run on any host');
  assert.throws(()=>validateDistributionWorkflow({...all,steps:[...all.steps,...desktop.steps]}),/invalid_distribution_step/);
  assert.throws(()=>validateDistributionWorkflow({...desktop,steps:desktop.steps.map(s=>s.id==='desktop-verify'?{...s,depends_on:['desktop-prepare']}:s)}),/invalid_distribution_step/);
  const publish=structuredClone(desktop);publish.steps[1].operation='desktop-publish';
  assert.throws(()=>validateDistributionWorkflow(publish),/invalid_distribution_step/);
});

test('failed dependency blocks packaging but independent lanes still execute',async()=>{
  const flow=await readFlow('all');
  const actual=[];
  const results=await executeSteps(flow,async s=>{actual.push(s.id);return {exit_code:s.id==='npm-install'?1:0};});
  assert.equal(results.find(x=>x.id==='npm-pack').status,'skipped');
  assert.equal(results.find(x=>x.id==='pypi-smoke').status,'passed');
  assert.equal(results.find(x=>x.id==='crates-package').status,'passed');
  assert.ok(!actual.includes('npm-verify'));
});

test('CLI local listing avoids hosted requests',async()=>{
  let output='';
  const code=await runWorkflows(['local','list'],{cwd:repo,write:v=>output+=v,request:()=>{throw Error('must not call hosted API');}});
  assert.equal(code,0);
  assert.match(output,/distribution-all/);
  assert.match(output,/distribution-desktop/);
});

test('real isolated workflow subprocess, receipt, source protection and artifact tamper detection',async t=>{
  const temp=await fsp.mkdtemp(path.join(os.tmpdir(),'agentsam-dist-test-'));
  const root=path.join(temp,'repo'),out=path.join(temp,'out');
  await fsp.mkdir(root);await fsp.mkdir(path.join(root,'.agentsam/workflows'),{recursive:true});await fsp.mkdir(path.join(root,'scripts/ci'),{recursive:true});
  const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8'});
  t.after(async()=>{try{git('worktree','prune');}catch{}await fsp.rm(temp,{recursive:true,force:true});});
  git('init','-q');git('config','user.email','fixture@example.invalid');git('config','user.name','Fixture');
  git('remote','add','origin','https://example.invalid/fixture.git');
  await fsp.writeFile(path.join(root,'.nvmrc'),process.version.slice(1));
  await fsp.writeFile(path.join(root,'.agentsam/workflows/distribution-pypi.json'),JSON.stringify(await readFlow('pypi')));
  await fsp.writeFile(path.join(root,'scripts/ci/distribution-steps.mjs'),"import fs from 'node:fs'; import {execFileSync} from 'node:child_process'; execFileSync('npm',['--version'],{stdio:'ignore'}); if(process.env.SECRET_TEST) throw Error('secret leaked'); fs.writeFileSync(process.env.AGENTSAM_CI_ARTIFACTS+'/'+process.argv[2], 'fixture');");
  git('add','.');git('commit','-qm','fixture');
  const original=process.env.SECRET_TEST;process.env.SECRET_TEST='not-for-child';
  let result;
  try{result=await runDistributionWorkflow({root,key:'distribution-pypi',outputRoot:out,write:()=>{}});}finally{if(original===undefined)delete process.env.SECRET_TEST;else process.env.SECRET_TEST=original;}
  assert.ok(result.ok,result.receipt.payload.failure);
  assert.equal(result.receipt.payload.local_artifacts.length,4);
  assert.equal(result.receipt.evidence.summary.merge_authority,false);
  assert.equal((await verifyLocalDistributionReceipt(result.receipt_path)).integrity,'verified');
  await fsp.writeFile(path.join(result.run_directory,'artifacts','pypi-test'),'tampered');
  await assert.rejects(verifyLocalDistributionReceipt(result.receipt_path),/evidence_mismatch/);
  await fsp.writeFile(path.join(root,'untracked'),'dirty');
  await assert.rejects(runDistributionWorkflow({root,key:'distribution-pypi',outputRoot:out,write:()=>{}}),/source_dirty/);
  await fsp.unlink(path.join(root,'untracked'));
  await fsp.writeFile(path.join(root,'scripts/ci/distribution-steps.mjs'),"import fs from 'node:fs'; fs.writeFileSync('.nvmrc','modified'); fs.writeFileSync(process.env.AGENTSAM_CI_ARTIFACTS+'/'+process.argv[2], 'fixture');");
  git('add','.');git('commit','-qm','source drift fixture');
  const drift=await runDistributionWorkflow({root,key:'distribution-pypi',outputRoot:out,write:()=>{}});
  assert.equal(drift.ok,false);
  assert.equal(drift.receipt.payload.failure,'distribution_source_changed');
  assert.equal(drift.receipt.payload.steps[0].status,'failed');
  assert.equal(drift.receipt.payload.steps[0].source_changed,true);
  assert.equal(drift.receipt.payload.local_artifacts.length,1);
});
