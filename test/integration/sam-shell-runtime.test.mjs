import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import sharp from 'sharp';
import { saveAccountSession } from '../../src/lib/account-session.js';
import { createShellSamAdapter } from '../../src/sam/shell-host.js';
import { createCadOperations } from '../../src/sam/packs/cad/index.js';
import { createCadProductionOperations } from '../../src/lib/cad/production-operations.js';
import { createCapabilityAdapter } from '../../src/agent/capability-adapter.js';
import { buildAgentToolSurface } from '../../src/agent/responses-runner.js';

test('CLI model catalog uses authenticated local SAM handlers, imports source, creates derivative', async () => {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'sam-shell-test-'));
  try {
    const home=path.join(tmp,'home');
    const project=path.join(tmp,'project');
    await fs.mkdir(home);
    await fs.mkdir(project);
    saveAccountSession({
      access_token:'fixture-oauth-access',user_id:'au_fixture',account_id:'acc_fixture',
      expires_at:'2032-01-01T00:00:00.000Z',
    },{home});
    const sourceFile=path.join(project,'source.png');
    const png=await sharp({
      create:{width:8,height:8,channels:4,background:'#ffffff'},
    }).png().toBuffer();
    await fs.writeFile(sourceFile,png);
    const permissions=[];
    const state={home,cwd:project,projectRoot:project};
    const samAdapter=createShellSamAdapter({
      state,
      authorize:async request=>{permissions.push(request.capability_id);return true;},
    });
    assert.ok(samAdapter);
    assert.equal(samAdapter.canInvoke('media.local.import'),true);
    assert.equal(samAdapter.canInvoke('media.asset.inspect'),true);
    assert.equal(samAdapter.canInvoke('media.model.validate'),true);
    assert.equal(samAdapter.canInvoke('media.image.generate'),false);
    const modelEnabledAdapter=createShellSamAdapter({
      state,
      authorize:async()=>true,
      accountModelAccess:{
        listAvailableModels:async()=>({availableModels:[]}),
        resolveCredential:async()=>null,
      },
    });
    assert.equal(modelEnabledAdapter.canInvoke('media.image.generate'),true);
    assert.equal(samAdapter.canInvoke('sam.superbash'),true);
    assert.equal(samAdapter.canInvoke('sam.script.save'),true);
    assert.equal(samAdapter.canInvoke('sam.script.get'),true);
    const agentAdapter=createCapabilityAdapter({
      projectRoot:project,samAdapter,authorizeCapability:async()=>true,
    });
    const selected=buildAgentToolSurface(agentAdapter,'import and remove the background from my image file source.png',{maxTools:8});
    assert.ok(selected.descriptors.some(x=>x.name==='media.local.import'));
    assert.ok(selected.descriptors.some(x=>x.name==='media.image.background.remove'));
    const imported=await agentAdapter.invoke('media.local.import',{relativePath:'source.png'});
    assert.equal(imported.ok,true,JSON.stringify(imported.error));
    const inspected=await agentAdapter.invoke('media.asset.inspect',{assetId:imported.data.assetId});
    assert.equal(inspected.ok,true,JSON.stringify(inspected.error));
    assert.equal(inspected.data.contentType,'image/png');
    const removed=await agentAdapter.invoke('media.image.background.remove',{assetId:imported.data.assetId});
    assert.equal(removed.ok,true,JSON.stringify(removed.error));
    assert.ok(removed.data.derivativeAssetId);
    assert.deepEqual(permissions,['media.local.import','media.asset.inspect','media.image.background.remove']);
    const denied=await agentAdapter.invoke('media.local.import',{relativePath:'../outside.png'});
    assert.equal(denied.ok,false);
    assert.match(denied.error.message,/media_path_outside_project/);

    const otherState={cwd:project,projectRoot:project,home:path.join(tmp,'not-signed-in')};
    assert.equal(createShellSamAdapter({state:otherState,authorize:async()=>true}),null);
  } finally {await fs.rm(tmp,{recursive:true,force:true});}
});

test('API-key identity must be verified by IAM; local session need not be fresh', async () => {
  const { resolveShellSamIdentity } = await import('../../src/sam/shell-host.js');
  const home=path.join(os.tmpdir(),'sam-api-key-test-home');
  const state={home,cwd:os.tmpdir(),projectRoot:os.tmpdir()};
  let contextCalls=0;
  const verified=await resolveShellSamIdentity({
    state,
    authorityLoader:async()=>({value:'fixture-api-key'}),
    contextLoader:async (route, opts)=>{
      contextCalls++;
      assert.equal(route,'/api/sdk/context');
      assert.equal(opts.bearer,'fixture-api-key');
      return {user_id:'au_verified',account_id:'acc_verified'};
    },
  });
  assert.equal(verified.actorId,'au_verified');
  assert.equal(verified.accountId,'acc_verified');
  assert.equal(contextCalls,1);
  assert.ok(createShellSamAdapter({state,trustedIdentity:verified,authorize:async()=>true}));
  const missing=await resolveShellSamIdentity({
    state,authorityLoader:async()=>({value:'fixture-api-key'}),
    contextLoader:async()=>({message:'no verified identity'}),
  });
  assert.equal(missing,null);
  assert.equal(createShellSamAdapter({state,trustedIdentity:missing,authorize:async()=>true}),null);
});

test('CLI SAM runtime installs native CAD project operations under shared design capabilities', async t => {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'sam-shell-cad-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,'home'), projectRoot=path.join(tmp,'project');
  await fs.mkdir(home,{recursive:true});
  await fs.mkdir(projectRoot,{recursive:true});
  saveAccountSession({
    access_token:'fixture-oauth-access',user_id:'au_cad',account_id:'acc_cad',
    expires_at:'2032-01-01T00:00:00.000Z',
  },{home});
  const approvals=[];
  const adapter=createShellSamAdapter({
    state:{home,cwd:projectRoot,projectRoot},
    authorize:async request=>{approvals.push(request);return true;},
  });
  assert.equal(adapter.canInvoke('cad.project.save'),true);
  assert.equal(adapter.canInvoke('cad.project.get'),true);
  assert.equal(adapter.canInvoke('cad.model.build'),true);
  assert.equal(adapter.canInvoke('cad.bim.ifc.inspect'),false);
  assert.equal(adapter.canInvoke('cad.blender.inspect'),false);
  assert.equal(adapter.canInvoke('media.image.generate'),false);
  const descriptors=adapter.toolDescriptors();
  assert.ok(descriptors.some(tool=>tool.name==='cad.project.save'&&tool.side_effects==='local_write'));
  const fixture=JSON.parse(await fs.readFile(new URL('../fixtures/cad/courtyard-house.json',import.meta.url),'utf8'));
  const saved=await adapter.invoke('cad.project.save',{project:fixture,expected_revision:0});
  assert.equal(saved.ok,true,JSON.stringify(saved.error));
  assert.equal(saved.data.revision,1);
  const read=await adapter.invoke('cad.project.get',{project_id:fixture.id});
  assert.equal(read.ok,true,JSON.stringify(read.error));
  assert.equal(read.data.revision,1);
  assert.deepEqual(approvals.map(request=>request.capability_id),['design.write']);
  assert.equal(approvals[0].input.operation_id,'design_project_save');
  assert.equal(approvals[0].descriptor.side_effects,'local_write');
});

test('CLI SAM CAD operation reaches the installed native OCCT engine', {
  skip:process.env.AGENTSAM_TEST_OCCT_NATIVE!=='1' && 'Set AGENTSAM_TEST_OCCT_NATIVE=1 with a configured agentsam-occt binary',
}, async t => {
  const tmp=await fs.mkdtemp(path.join(os.tmpdir(),'sam-shell-occt-'));
  t.after(()=>fs.rm(tmp,{recursive:true,force:true}));
  const home=path.join(tmp,'home'), projectRoot=path.join(tmp,'project');
  await fs.mkdir(home,{recursive:true});
  await fs.mkdir(projectRoot,{recursive:true});
  saveAccountSession({
    access_token:'fixture-oauth-access',user_id:'au_occt',account_id:'acc_occt',
    expires_at:'2032-01-01T00:00:00.000Z',
  },{home});
  const adapter=createShellSamAdapter({
    state:{home,cwd:projectRoot,projectRoot},authorize:async()=>true,
  });
  const project=JSON.parse(await fs.readFile(new URL('../fixtures/cad/courtyard-house.json',import.meta.url),'utf8'));
  project.id='sam-occt-'+Date.now();
  project.parametricObjects=[{id:'native_box',name:'Native solid',generator:'occt',generatorTemplate:'box',
    parameters:{width:10,depth:10,height:10},transform:{x:0,y:0,z:0},source:'occt:box'}];
  const saved=await adapter.invoke('cad.project.save',{project,expected_revision:0});
  assert.equal(saved.ok,true,JSON.stringify(saved.error));
  const built=await adapter.invoke('cad.model.build',{project_id:project.id,revision:1,engine:'occt',parametric_object_id:'native_box'});
  assert.equal(built.ok,true,JSON.stringify(built.error));
  assert.equal(built.data.verified,true);
  assert.ok(Math.abs(built.data.volume_mm3-(254**3))<0.01);
  const inspected=await adapter.invoke('cad.model.inspect',{project_id:project.id,revision:1,engine:'occt'});
  assert.equal(inspected.ok,true,JSON.stringify(inspected.error));
  assert.ok(Math.abs(inspected.data.volume_mm3-built.data.volume_mm3)<0.01);
});


test('studio-specific CAD tools authorize through the shared design capability family', () => {
  const operations=createCadOperations({
    projectTools:{execute:async()=>({})},
    resolveTrustedContext:async()=>({accountId:'acc_design',actorId:'au_design'}),
    authorize:async()=>true,requestApproval:async()=>true,
    executionLanes:['local'],network:'none',
  });
  const byId=new Map(operations.map(operation=>[operation.id,operation]));
  assert.deepEqual(byId.get('cad.project.get').capabilities,['design.read']);
  assert.deepEqual(byId.get('cad.project.save').capabilities,['design.write']);
  assert.deepEqual(byId.get('cad.model.export').capabilities,['design.export']);
  assert.equal(byId.get('cad.model.build').execution.network,'none');
  assert.deepEqual(byId.get('cad.model.build').execution.lanes,['local']);
});


test('CAD production adapters use account-scoped principals and shared design permissions', async () => {
  const authorizations=[],approvals=[];
  const operations=createCadProductionOperations({
    provider:{execute:async(operation)=>({ok:true,operation,
      ...(operation==='cad.solid.export'?{artifact:{uri:'file:///tmp/model.step',sha256:'a'.repeat(64)},receiptId:'receipt_cad',executor:{name:'occt',version:'7.9.3'}}:{})})},
    supportedOperationIds:['cad.geometry.validate','cad.solid.export'],
    resolveTrustedContext:async()=>({accountId:'acc_production',actorId:'au_production'}),
    authorize:async request=>{authorizations.push(request);return true;},
    requestApproval:async request=>{approvals.push(request);return true;},
  });
  const byId=new Map(operations.map(operation=>[operation.id,operation]));
  assert.deepEqual(byId.get('cad.geometry.validate').capabilities,['design.read']);
  assert.deepEqual(byId.get('cad.solid.export').capabilities,['design.export']);
  const validated=await byId.get('cad.geometry.validate').handler({project_id:'project_a'});
  assert.equal(validated.operation,'cad.geometry.validate');
  const exported=await byId.get('cad.solid.export').handler({project_id:'project_a'});
  assert.equal(exported.receiptId,'receipt_cad');
  assert.deepEqual(authorizations.map(row=>row.capabilityKey),['design.read','design.export']);
  assert.equal(approvals[0].action,'cad.solid.export');
  assert.equal(approvals[0].capabilityKey,'design.export');
  assert.equal(approvals[0].operation,'cad.solid.export');
});
