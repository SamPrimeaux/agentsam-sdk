import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { projectWhoamiCapabilities } from '../../src/lib/whoami-capabilities.js';
import { collectCredentialsAudit, renderCredentialsAudit } from '../../src/lib/credentials-audit.js';
import { saveAccountSession } from '../../src/lib/account-session.js';
import { resolveAccountAuthority } from '../../src/lib/auth.js';
import { runApiKey } from '../../src/commands/api-key.js';
import { AgentSamClient } from '../../src/sam/client.js';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(),'sam-capability-evidence-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  return home;
}
const noModels = async()=>({providers:[],availableModels:[],discovery:{},local:{online:false}});
const noCloud = async()=>({state:'unverified',probes:{}});

test('declarations and credentials do not prove a database, vector index or terminal is executable', async t=>{
  const home=fixture(t), missing=path.join(home,'missing.sqlite');
  const caps=await projectWhoamiCapabilities({
    env:{HOME:home},home,cwd:home,disableOsStore:true,discoverRemote:false,
    tokenPermissions:['*'],storeLoader:async()=>({candidates:[
      {id:'runtime:sqlite',driver:'sqlite',path:missing,selected:true},
      {id:'bound',driver:'vectorize',name:'example-index'},
    ]}),modelStatusLoader:noModels,cloudflareProbe:noCloud,
  });
  assert.equal(fs.existsSync(missing),false);
  assert.deepEqual(caps.database.drivers,[]);
  assert.equal(caps.database.available,null);
  assert.equal(caps.vectors.drivers[0].state,'declared');
  assert.equal(caps.vectors.available,null);
  assert.equal(caps.terminal.credential_grant,true);
  assert.equal(caps.terminal.available,null);
  assert.equal(caps.memory.state,'credential_grant');
});

test('provider read probes and model inventory are narrow evidence, not mutation or invocation authority',async t=>{
  const home=fixture(t);
  const caps=await projectWhoamiCapabilities({
    env:{HOME:home},home,cwd:home,disableOsStore:true,
    storeLoader:async()=>({candidates:[]}),
    modelStatusLoader:async()=>({providers:[],availableModels:[{provider:'test'}],
      catalogModels:[{provider:'unverified'}],discovery:{},local:{online:false}}),
    cloudflareProbe:async()=>({state:'probed',probes:{
      'cloudflare.d1':{operation:'read',verified:true},
      'cloudflare.vectorize':{operation:'read',verified:true},
    }}),
    runtimeProbe:async()=>({state:'health_responded',verified:true}),
  });
  assert.equal(caps.database.state,'account_list_verified');
  assert.equal(caps.database.available,null);
  assert.equal(caps.vectors.state,'account_list_verified');
  assert.equal(caps.models.discovered_total,1);
  assert.equal(caps.models.available,null);
  assert.equal(caps.terminal.state,'local_health_responded');
  assert.equal(caps.terminal.available,null);
});

test('selected account and session roles do not substitute for one another',async t=>{
  const home=fixture(t),env={HOME:home,AGENTSAM_API_KEY:'aak_fixture_account'};
  saveAccountSession({access_token:'fixture-session',user_id:'u1'},{home});
  assert.equal((await resolveAccountAuthority({env,home,credentialRole:'api-key'})).value,'aak_fixture_account');
  assert.equal((await resolveAccountAuthority({env,home,credentialRole:'session'})).value,'fixture-session');
  const empty=await resolveAccountAuthority({env:{HOME:home},home,credentialRole:'api-key'});
  assert.equal(empty.value,'');
  assert.equal(empty.error,'account_api_key_missing');
});

test('scope inspection uses existing account transport; does not mint or elevate credentials',async()=>{
  let request;
  const result=await runApiKey(['scopes','--authority','api-key','--json'],{
    write:()=>{},studioRequestImpl:async(route,options)=>{
      request={route,options};
      return {authenticated:true,account_id:'acct',auth_type:'api_key',
        tokenPermissions:['memory.read'],capability_catalog:{state:'verified',
          capabilities:[{capability_key:'memory.read'},{capability_key:'memory.write'}]}};
    },
  });
  assert.equal(request.route,'/api/sdk/context?include=capabilities&probe=asrust');
  assert.equal(request.options.authorityMode,'api-key');
  assert.equal(request.options.method,'GET');
  assert.deepEqual(result.tokenPermissions,['memory.read']);
  assert.equal(result.capabilities.length,2);
});

test('bridge shortcut requires explicit service scopes and uses existing mint authority',async()=>{
  await assert.rejects(runApiKey(['bridge'],{write:()=>{}}),/requires explicit --scope/);
  let body;
  const result=await runApiKey(['bridge','--scope','health.diagnostics.read','--store','none'],{
    write:()=>{},studioRequestImpl:async(route,options)=>{
      assert.equal(route,'/api/vault/credentials');
      assert.equal(options.authorityMode,'session');
      body=options.body;
      return {credential:{kind:'service'},secret_once:'brk_fixture'};
    },
  });
  assert.equal(body.kind,'service');
  assert.deepEqual(body.scopes,['health.diagnostics.read']);
  assert.equal(result.storage,'none');
});

test('offline credential audit cannot certify skipped native sessions or permissions',async t=>{
  const home=fixture(t);
  const report=await collectCredentialsAudit({
    env:{HOME:home},home,disableOsStore:true,verify:false,noNetwork:true,
    execute:async()=>{throw Error('offline executed command')},
    requestStudio:async()=>{throw Error('offline sent request')},
    modelStatusLoader:async()=>{throw Error('offline loaded models')},
  });
  assert.equal(report.github.configured,null);
  assert.equal(report.google_cloud.configured,null);
  assert.equal(report.coverage.state,'partial');
  assert.ok(report.coverage.unchecked.includes('service_subject_authorization'));
  assert.match(renderCredentialsAudit(report),/verification is incomplete/);
  assert.doesNotMatch(renderCredentialsAudit(report),/none detected in this pass/);
});

test('SamOS client exposes the shared observation collector without inventing account authority',async t=>{
  const home=fixture(t);
  const sam=new AgentSamClient({cwd:home,env:{HOME:home},autoSeed:false});
  const result=await sam.inspectContext({
    home,offline:true,disableOsStore:true,localTerminal:{instances:[],connections:[],local:{hostname:'fixture'}},
    storeLoader:async()=>({candidates:[]}),modelStatusLoader:noModels,cloudflareProbe:noCloud,
  });
  assert.equal(result.authenticated,false);
  assert.equal(result.capabilities.database.available,null);
  assert.equal(result.capabilities.terminal.available,null);
});

test('scope command projects ASRust readiness but does not claim operation verification',async()=>{
  const result=await runApiKey(['scopes','--authority','api-key','--json'],{
    write:()=>{},studioRequestImpl:async()=>({
      authenticated:true,account_id:'acct',auth_type:'api_key',
      tokenPermissions:['kms.encrypt','kms.*','*'],
      cryptographic_authority:{source:'asrust',binding_state:'responded',kms_state:'configured',
        explicit_kms_scopes:['kms.decrypt'],operations_verified:true,root:'DO_NOT_EXPOSE'},
    }),
  });
  assert.deepEqual(result.cryptographic_authority,{source:'asrust',binding_state:'responded',
    kms_state:'configured',explicit_kms_scopes:['kms.encrypt'],operations_verified:false});
  assert.doesNotMatch(JSON.stringify(result),/DO_NOT_EXPOSE/);
});

test('names-only verified audit differentiates ASRust account key and browser session',async t=>{
  const home=fixture(t);
  const env={HOME:home,AGENTSAM_API_KEY:'aak_AUDIT_SECRET'};
  saveAccountSession({access_token:'AUDIT_SESSION_SECRET',user_id:'u1'},{home});
  const requests=[];
  const report=await collectCredentialsAudit({
    env,home,verify:true,namesOnly:true,disableOsStore:true,hostedLoader:async()=>({state:'unavailable'}),
    requestStudio:async(route,options)=>{
      requests.push([route,options.authorityMode]);
      const isKey=options.authorityMode==='api-key';
      return {authenticated:true,account_id:'acct_private',auth_type:isKey?'api_key':'local_studio_session',
        tokenPermissions:isKey?['kms.encrypt']:['*'],
        cryptographic_authority:{source:isKey?'asrust':'auth_sessions',binding_state:'responded',
          kms_state:'configured',operations_verified:true,secret:'DO_NOT_EXPOSE'}};
    },
  });
  assert.deepEqual(requests.sort(),[
    ['/api/sdk/context?include=capabilities&probe=asrust','api-key'],
    ['/api/sdk/context?include=capabilities&probe=asrust','session'],
  ]);
  assert.deepEqual(report.agentsam.roles.account.cryptographic_authority.explicit_kms_scopes,['kms.encrypt']);
  assert.deepEqual(report.agentsam.roles.session.cryptographic_authority.explicit_kms_scopes,[]);
  assert.equal(report.agentsam.roles.account.cryptographic_authority.operations_verified,false);
  assert.ok(report.coverage.unchecked.includes('asrust_kms_operations'));
  assert.doesNotMatch(JSON.stringify(report),/AUDIT_SECRET|AUDIT_SESSION_SECRET|acct_private|DO_NOT_EXPOSE/);
  assert.match(renderCredentialsAudit(report),/KMS: configured/);
});
