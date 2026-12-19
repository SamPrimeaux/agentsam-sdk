import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const skills=path.join(root,'skills');
test('plugin ships one canonical core plus fifty-two discipline and executive projections',()=>{
  const entries=fs.readdirSync(skills).sort();
  assert.equal(entries.length,53);
  assert.ok(!entries.includes('release-acceptance'));
  const core=path.join(skills,'agentsam-geaux');
  assert.equal(fs.readdirSync(path.join(core,'references')).length,59);
  for(const name of entries.filter(x=>x!=='agentsam-geaux')){
    assert.equal(fs.readFileSync(path.join(skills,name,'SKILL.md'),'utf8'),fs.readFileSync(path.join(core,'references',name+'.md'),'utf8'));
  }
  const index=fs.readFileSync(path.join(core,'references','executive-skill-index.md'),'utf8');
  const business=[...index.matchAll(/\]\(([a-z0-9-]+)\.md\)/g)].map(m=>m[1]);
  assert.equal(business.length,36);
  assert.equal(new Set(business).size,36);
  for(const name of business){
    const body=fs.readFileSync(path.join(skills,name,'SKILL.md'),'utf8');
    assert.match(body,/^---\nname: [a-z0-9-]+\ndescription: .+\n---\n/);
    assert.match(body,/## Procedure/);
    assert.match(body,/## Deliver/);
    assert.match(body,/## Reference/);
    assert.ok(Buffer.byteLength(body)<4000);
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(core,'agentsam.skill.json'),'utf8'));
  assert.deepEqual(manifest.execution,{mode:'turn',tools:[],operations:[],capabilities:[]});
});
test('CLI help and reference library work without network or runtime credentials',()=>{
  const run=(...args)=>spawnSync(process.execPath,[path.join(root,'bin/geaux.mjs'),...args],{encoding:'utf8'});
  const help=run('--help');assert.equal(help.status,0);assert.match(help.stdout,/Geaux/);
  const docs=run('skills','--references');assert.equal(docs.status,0);assert.match(docs.stdout,/Distribution integrity/);assert.match(docs.stdout,/Principal Systems Engineer/);
  const list=run('skills','--list');assert.equal(list.status,0);
  const discovered=JSON.parse(list.stdout);assert.equal(discovered.length,53);
  assert.ok(discovered.some(x=>x.name==='cash-flow-management'));
  assert.ok(discovered.every(x=>Object.keys(x).sort().join(',')==='description,name'));
  const finance=run('skills','unit-economics');assert.equal(finance.status,0);assert.match(finance.stdout,/Break-even volume/);assert.doesNotMatch(finance.stdout,/Capital allocation/);
  const selected=run('skills','engineering-delegation');assert.equal(selected.status,0);assert.match(selected.stdout,/Engineering delegation/);assert.doesNotMatch(selected.stdout,/Computer architecture\n/);
  assert.notEqual(run('skills','../package').status,0);
  assert.equal(run('plugin-path').stdout.trim(),root.replace(/\/$/,''));
});
