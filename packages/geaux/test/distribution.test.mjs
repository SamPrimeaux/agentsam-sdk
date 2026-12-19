import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root=fileURLToPath(new URL('../',import.meta.url));
const skills=path.join(root,'skills');
test('plugin ships one canonical core plus sixteen discipline projections',()=>{
  const entries=fs.readdirSync(skills).sort();
  assert.equal(entries.length,17);
  assert.ok(!entries.includes('release-acceptance'));
  const core=path.join(skills,'agentsam-geaux');
  assert.equal(fs.readdirSync(path.join(core,'references')).length,22);
  for(const name of entries.filter(x=>x!=='agentsam-geaux')){
    assert.equal(fs.readFileSync(path.join(skills,name,'SKILL.md'),'utf8'),fs.readFileSync(path.join(core,'references',name+'.md'),'utf8'));
  }
  const manifest=JSON.parse(fs.readFileSync(path.join(core,'agentsam.skill.json'),'utf8'));
  assert.deepEqual(manifest.execution,{mode:'turn',tools:[],operations:[],capabilities:[]});
});
test('CLI help and reference library work without network or runtime credentials',()=>{
  const run=(...args)=>spawnSync(process.execPath,[path.join(root,'bin/geaux.mjs'),...args],{encoding:'utf8'});
  const help=run('--help');assert.equal(help.status,0);assert.match(help.stdout,/Geaux/);
  const docs=run('skills','--references');assert.equal(docs.status,0);assert.match(docs.stdout,/Distribution integrity/);assert.match(docs.stdout,/Principal Systems Engineer/);
  const selected=run('skills','engineering-delegation');assert.equal(selected.status,0);assert.match(selected.stdout,/Engineering delegation/);assert.doesNotMatch(selected.stdout,/Computer architecture\n/);
  assert.notEqual(run('skills','../package').status,0);
  assert.equal(run('plugin-path').stdout.trim(),root.replace(/\/$/,''));
});
