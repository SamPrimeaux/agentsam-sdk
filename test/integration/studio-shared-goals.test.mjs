import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { handleStudioLivingPlan } from '../../apps/local-studio/backend/worker/studio-living-plan.js';
import { resolveStudioGoalsCliAccount } from '../../apps/local-studio/backend/worker/studio-goals-auth.js';
import { resolveStudioSessionContext, resolveStudioAccountIdForUser } from '../../apps/local-studio/backend/worker/studio-session.js';
import { createLivingPlanFixture } from '../../apps/local-studio/backend/worker/studio-living-plan.fixture.mjs';
import { runGoals } from '../../src/commands/goals.js';
import { runGoap } from '../../src/commands/goap.js';
import { openPlanLedger, createPlan } from '../../src/commands/plan-ledger.js';
import { sha256Hex } from '../../packages/identity/src/core/account-api-key.js';
import { saveAccountSession } from '../../src/lib/account-session.js';

test('CLI account goals use the same persistence as Studio and ignore caller-supplied account identity', async () => {
  const { DB,call,sqlite } = createLivingPlanFixture();
  sqlite.exec("CREATE TABLE auth_users(id TEXT PRIMARY KEY,default_account_id TEXT); CREATE TABLE account_memberships(user_id TEXT,account_id TEXT,status TEXT); INSERT INTO auth_users VALUES('user_owner','au_other'); INSERT INTO account_memberships VALUES('user_owner','au_owner','active');");
  const home = mkdtempSync(join(tmpdir(),'agentsam-shared-goals-'));
  try {
    saveAccountSession({ access_token:'fixture-cli-session', account_id:'au_other' },{home});
    const env = { DB };
    const localIdentity = {
      async sessionFromRequest(request) {
        if (request.headers.get('authorization') !== 'Bearer fixture-cli-session') return null;
        return { user: { id: 'user_owner' }, session: { account_id: 'au_owner' } };
      },
    };
    const transport = async (url,init) => {
      const request = new Request(url,init);
      const context = await resolveStudioSessionContext(request,env,{
        app:{id:'agentsam-local-studio'},
        routeRegistry:{assertAuthCapable(){}},
        createIdentity:()=>localIdentity,
      });
      const account = await resolveStudioAccountIdForUser(DB,context?.user?.id,context?.session?.account_id) || await resolveStudioGoalsCliAccount(request,env);
      return handleStudioLivingPlan(request,env,account);
    };
    await runGoals(['set','Ship the mobile dock','--description','Verify on iPhone'],{home,env:{},fetchImpl:transport});
    const snapshot = await call('/api/studio/living-plan');
    const goal = snapshot.data.goals[0];
    assert.equal(goal.title,'Ship the mobile dock');
    assert.equal(goal.description,'Verify on iPhone');
    assert.equal((await call('/api/studio/living-plan','GET',null,'au_other')).data.goals.length,0);
    await runGoals(['status',goal.id,'paused'],{home,env:{},fetchImpl:transport});
    assert.equal((await call('/api/studio/living-plan')).data.goals[0].status,'paused');
    execFileSync('git',['init','-q',home]);
    execFileSync('git',['-C',home,'remote','add','origin','https://github.com/owner/repo.git']);
    await runGoap('new',{cwd:home,home,env:{},args:['Verify the dock'],fetchImpl:transport});
    const work = (await call('/api/studio/living-plan')).data.goapGoals[0];
    assert.equal(work.title,'Verify the dock');
    assert.equal(work.focused,true);
    const local = openPlanLedger(home);
    try { createPlan(local,{title:'Local fixture must not override account state'}); } finally {local.close();}
    let output='';
    await runGoap('status',{cwd:home,home,env:{},args:['--json'],fetchImpl:transport,write:s=>output+=s});
    assert.equal(JSON.parse(output).tickets[0].id,work.id);
    await assert.rejects(runGoap('status',{cwd:home,home,env:{},fetchImpl:async()=>{throw new Error('fixture offline');}}),/Could not reach AgentSam/);
    await assert.rejects(runGoap('status',{cwd:home,home,env:{},args:['--account','au_other'],fetchImpl:transport}),/verified AgentSam account session/);
    await assert.rejects(runGoap('plan',{cwd:home,home,env:{},fetchImpl:transport}),/No local plan was selected/);
    await runGoals(['link',goal.id,work.id],{home,env:{},fetchImpl:transport});
    assert.equal((await call('/api/studio/living-plan')).data.ticketLinks[0].ticket_id,work.id);
    await runGoap('close',{cwd:home,home,env:{},args:['--status','blocked'],fetchImpl:transport});
    assert.equal((await call('/api/studio/living-plan')).data.goapGoals[0].goal_status,'blocked');
    assert.equal((await call('/api/studio/living-plan')).data.goapGoals[0].focused,false);
    const request = new Request('https://studio.test',{headers:{authorization:'Bearer delegated-key'}});
    assert.equal(await resolveStudioGoalsCliAccount(request,env,async()=>Response.json({
      auth_type:'agentsam_api_key',owner_account_id:'au_owner',
    })),null);
  } finally {
    sqlite.close();
    rmSync(home,{recursive:true,force:true});
  }
});


test('shared goals use native Studio session or scoped API-key transport without a browser login', async () => {
  const home=mkdtempSync(join(tmpdir(),'agentsam-goals-credentials-'));
  try {
    saveAccountSession({session_id:'fixture-native-session',host_origin:'https://studio.example',credential_kind:'agentsam_local_studio_session'},{home});
    const observed=[];
    const fetchImpl=async(url,init)=>{
      observed.push({origin:new URL(url).origin,authorization:init.headers.authorization});
      return Response.json({ok:true,goals:[],goapGoals:[]});
    };
    await runGoals(['list'],{home,env:{},fetchImpl});
    assert.deepEqual(observed[0],{origin:'https://studio.example',authorization:'Bearer fixture-native-session'});
    await runGoals(['list'],{home,env:{AGENTSAM_API_KEY:'aak_fixture_account_key'},fetchImpl});
    assert.equal(observed[1].authorization,'Bearer aak_fixture_account_key');
  } finally {rmSync(home,{recursive:true,force:true});}
});


test('delegated goal credentials resolve only their stored active account and required scopes',async()=>{
  const {DB,sqlite}=createLivingPlanFixture();
  try {
    sqlite.exec(`CREATE TABLE agentsam_api_credentials(id TEXT PRIMARY KEY,account_id TEXT,prefix TEXT,authority_type TEXT,client_type TEXT,subject_type TEXT,subject_id TEXT,scopes_json TEXT,expires_at_unix INTEGER,revoked_at_unix INTEGER,credential_hash TEXT,last_used_at_unix INTEGER)`);
    const token='aak_fixture_goals';
    sqlite.prepare('INSERT INTO agentsam_api_credentials VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run('cred_fixture','au_owner','aak_fixture','delegated','cli','account','au_owner','["agentsam:context","models:invoke"]',null,null,await sha256Hex(token),null);
    const req=new Request('https://studio.example/api/studio/living-plan',{headers:{authorization:'Bearer '+token,'x-account-id':'au_other'}});
    assert.equal(await resolveStudioGoalsCliAccount(req,{DB}),'au_owner');
    sqlite.exec("UPDATE agentsam_api_credentials SET scopes_json='[]'");
    assert.equal(await resolveStudioGoalsCliAccount(req,{DB}),null);
    sqlite.prepare('UPDATE agentsam_api_credentials SET scopes_json=?,revoked_at_unix=1').run(JSON.stringify(['*']));
    assert.equal(await resolveStudioGoalsCliAccount(req,{DB}),null);
  } finally {sqlite.close();}
});
