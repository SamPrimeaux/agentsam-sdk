import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runMemory } from '../../src/commands/memory.js';

function harness(result={ok:true,results:[]}) {
  const calls=[], writes=[];
  return {calls,writes,options:{
    write:s=>writes.push(s),
    request:async(path,options)=>{
      calls.push({path,body:options.body,method:options.method});
      return result;
    }
  }};
}
test('doctor uses the signed-in Studio memory endpoint',async()=>{
  const h=harness();
  const r=await runMemory(['remote','doctor','--json'],h.options);
  assert.equal(r.ok,true);
  assert.equal(h.calls[0].path,'/api/settings/memory/doctor');
});
test('search passes exact project scope but no caller-controlled account identity',async()=>{
  const h=harness({ok:true,results:[{key:'decision:cms:authority'}]});
  await runMemory(['remote','search','CMS authority','--project-id','p1','--top-k','5'],h.options);
  const url=new URL(h.calls[0].path,'https://studio.test');
  assert.equal(url.pathname,'/api/settings/memory/search');
  assert.deepEqual(Object.fromEntries(url.searchParams),{q:'CMS authority',limit:'5',project_id:'p1'});
  await assert.rejects(()=>runMemory(['remote','search','query','--account-id','other'],h.options));
});
test('commit validates locally by default and only --apply writes',async()=>{
  const h=harness({ok:true,memory:{id:'m_1'},revision:1});
  const args=['remote','commit','--key','decision:cms:authority','--title','One authority',
    '--content','Source-backed choice','--source-ref','pr/123','--tags','cms,decision'];
  const dry=await runMemory(args,h.options);
  assert.equal(dry.dry_run,true);
  assert.equal(h.calls.length,0);
  await runMemory([...args,'--apply'],h.options);
  const one=h.calls[0].body;
  assert.equal(h.calls[0].path,'/api/settings/memory');
  assert.equal(h.calls[0].method,'POST');
  assert.equal(one.type,'decision');
  assert.equal(one.sourceRef,'pr/123');
  assert.deepEqual(one.tags,['cms','decision']);
  assert.match(one.idempotencyKey,/^cli_[0-9a-f]{32}$/);
  await runMemory([...args,'--apply'],h.options);
  assert.equal(h.calls[1].body.idempotencyKey,one.idempotencyKey);
});
test('read file commits provenance without publishing the file directly',async()=>{
  const dir=await mkdtemp(path.join(os.tmpdir(),'agentsam-memory-'));
  try {
    const file=path.join(dir,'decision.md');
    await writeFile(file,'## Accepted decision\nKeep canonical D1');
    const h=harness();
    await runMemory(['remote','commit','--key','decision:infra:d1','--title','Canonical D1','--file',file],h.options);
    assert.equal(h.calls.length,0);
    await runMemory(['remote','commit','--key','decision:infra:d1','--title','Canonical D1','--file',file,'--apply'],h.options);
    assert.match(h.calls[0].body.content,/canonical D1/);
  }finally{ await rm(dir,{recursive:true,force:true}); }
});
test('backend errors fail closed, never pretending a memory was saved',async()=>{
  const h=harness();
  h.options.request=async()=>({ok:false,error:'remote_unavailable'});
  await assert.rejects(()=>runMemory(['remote','search','query'],h.options),/remote_unavailable/);
});
test('invalid keys, empty input, and too-large top-k reject before remote writes',async()=>{
  const h=harness();
  await assert.rejects(()=>runMemory(['remote','commit','--key','foo','--title','oops','--content','x'],h.options),/memory_remote_key_format_invalid/);
  await assert.rejects(()=>runMemory(['remote','search','--top-k','21'],h.options),/memory_remote_query_or_key_required/);
  assert.equal(h.calls.length,0);
});

