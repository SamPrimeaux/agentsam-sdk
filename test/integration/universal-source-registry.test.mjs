import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildUniversalSource } from '../../src/registry/universal-source.js';
import { projectSourceWorkflows } from '../../src/registry/universal-authorities.js';
import { createSamOS } from '../../src/sam/os.js';
import { RC_TOOLS } from '../../src/mcp/server/rc/manifest.js';

const root=path.resolve(import.meta.dirname,'../..');
const python={
  schema:'agentsam.python-cli-source.v1',package:'agentsam-sdk',
  executable:'agentsam-py',version:'0.3.0',source:'python/agentsam_sdk/cli.py',
  commands:[{words:['doctor'],description:'diagnostics'},{words:['repository','inspect'],description:'inspect'}],
};

test('one source projection keeps Python subcommands under the Node-owned agentsam py command',()=>{
  const snapshot=buildUniversalSource({root,pythonInventory:python});
  const npm=snapshot.commands.find(c=>c.package_manager==='npm'&&c.command_key==='doctor'&&c.executable==='agentsam');
  const pip=snapshot.commands.find(c=>c.package_manager==='pip'&&c.command_key==='py doctor'&&c.executable==='agentsam');
  assert.ok(npm&&pip);
  assert.notEqual(npm.id,pip.id);
  const rootBinary=snapshot.commands.find(c=>c.executable==='agentsam-hooks'&&c.package_manager==='npm');
  assert.equal(rootBinary.command_key,'');
  assert.deepEqual(rootBinary.command_words,[]);
  assert.equal(rootBinary.display_name,'agentsam-hooks');
  assert.equal(rootBinary.source_path,'packages/agentsam-hooks/bin/agentsam-hooks.mjs');
  assert.equal(npm.package_name,'@inneranimalmedia/agentsam-sdk');
  assert.equal(pip.package_name,'agentsam-sdk');
  assert.deepEqual(pip.command_words,['py','doctor']);
  assert.equal(pip.display_name,'agentsam py doctor');
  assert.ok(snapshot.commands.every(c=>c.release_state==='source_only'&&!c.is_active));
  const skillCatalog=JSON.parse(fs.readFileSync(path.join(root,'skills/catalog.json'),'utf8'));
  assert.equal(snapshot.skills.length,skillCatalog.skills.length);
  const workflows=fs.readdirSync(path.join(root,'.agentsam/workflows')).filter(f=>f.endsWith('.json')).map(f=>f.slice(0,-5)).sort();
  assert.deepEqual(snapshot.workflows.map(w=>w.workflow_key).sort(),workflows);
  assert.ok(snapshot.workflows.every(w=>w.scope_type==='workspace_source'&&!w.is_active&&w.steps.length===w.step_count));
  const sam=createSamOS().catalog();
  assert.deepEqual(snapshot.tools.filter(t=>t.kind==='sam_operation').map(t=>t.id).sort(),sam.map(t=>t.id).sort());
  assert.deepEqual(snapshot.tools.filter(t=>t.kind==='mcp_tool').map(t=>t.mcp_name).sort(),RC_TOOLS.map(t=>t.name).sort());
  assert.equal(new Set(snapshot.tools.map(t=>t.id)).size,snapshot.tools.length);
  assert.ok(snapshot.tools.every(t=>t.activation===false&&t.authorization_state==='not_evaluated'));
  assert.ok(snapshot.tools.some(t=>t.id==='agentsam.rc.fs.read'&&t.database_key===t.id));
  assert.ok(snapshot.tools.some(t=>t.mcp_name==='rc.terminal.run'&&t.database_key===null));
  assert.ok(snapshot.tools.some(t=>t.mcp_name==='sam.superbash'&&t.database_key==='agentsam.sam.superbash'));
  const packageJson=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
  assert.equal(snapshot.scripts.filter(s=>s.kind==='npm_script').length,Object.keys(packageJson.scripts).length);
  assert.equal(snapshot.scripts.filter(s=>s.kind==='console_entrypoint').length,Object.keys(packageJson.bin).length);
  assert.ok(snapshot.hooks.every(h=>h.state==='workspace_local_only'&&!h.is_active));
  assert.ok(snapshot.scripts.every(s=>s.approval_required&&!s.safe_to_run));
});

test('portable catalog no longer emits executable shadow-table seed SQL',()=>{
  const snapshot=buildUniversalSource({root,pythonInventory:python});
  assert.equal(snapshot.counts.skills,50);
  assert.ok(snapshot.skills.every(s=>!s.is_published&&!s.is_active));
  assert.match(snapshot.preservation.agentsam_skill,/existing account skill authority/);
  for(const name of ['20261123_portable_cli_seed.sql','20261123_source_skill_seed.sql']){
    const sql=fs.readFileSync(path.join(root,'migrations/d1/generated',name),'utf8');
    assert.ok(sql.split('\\n').filter(Boolean).every(line=>line.startsWith('--')));
    assert.match(sql,/Retired source staging artifact/);
  }
});

test('Python parser inventory is derived from argparse source and has all expected existing leaves',async()=>{
  const { spawnSync }=await import('node:child_process');
  const result=spawnSync('python3',[path.join(root,'python/agentsam_sdk/registry_cli.py')],
    {encoding:'utf8',timeout:15000});
  if(result.error?.code==='ENOENT') return; // npm-only CI can test the static injected fixture.
  assert.equal(result.status,0,result.stderr);
  const parsed=JSON.parse(result.stdout);
  assert.deepEqual(parsed.commands.map(c=>c.words.join(' ')),[
    'cad build','cad doctor','data agentsam-walk','data d1-bloat','doctor',
    'repository inspect','repository inventory','repository scan-bloat',
  ]);
});

test('workflow source rejects missing dependencies, filename mismatch and unsupported schema rather than reporting zero',()=>{
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'agentsam-workflow-source-'));
  try {
    const dir=path.join(temp,'.agentsam','workflows'); fs.mkdirSync(dir,{recursive:true});
    const file=path.join(dir,'example.json');
    const flow={schema:'agentsam.local.diagnostic.workflow.v1',workflow_key:'example',
      display_name:'Example',runtime:'local',platform:'darwin',revision:1,
      steps:[{id:'sample',operation:'sample',depends_on:['missing']}]};
    fs.writeFileSync(file,JSON.stringify(flow));
    assert.throws(()=>projectSourceWorkflows(temp),/invalid_local_workflow_step/);
    flow.steps[0].depends_on=[]; flow.workflow_key='other';
    fs.writeFileSync(file,JSON.stringify(flow));
    assert.throws(()=>projectSourceWorkflows(temp),/local_workflow_filename_mismatch/);
    flow.workflow_key='example'; flow.schema='unknown';
    fs.writeFileSync(file,JSON.stringify(flow));
    assert.throws(()=>projectSourceWorkflows(temp),/unknown_local_workflow_schema/);
  } finally { fs.rmSync(temp,{recursive:true,force:true}); }
});
