import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createPairingProfile, findPairingProfile, pairingAuthHome } from '../../src/remote-control/pairing-profile.js';
import { pairThisMachine, readMachineConfig, writeMachineConfig, writeRuntimeToken, runtimeTokenPath } from '../../src/remote-control/machine-connection.js';
import { runRemote } from '../../src/commands/remote.js';
import { runtimeLaunchLabel, parseLaunchctlDisabled } from '../../src/lib/setup/runtime-persist.js';

const hostOrigin = 'https://studio.example.test';
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-rc-scope-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, env: { AGENTSAM_HOME: path.join(home, '.agentsam'), NO_COLOR: '' } };
}
const identity = (accountId, instanceId, connectionId) => ({ server: hostOrigin, accountId, instanceId, connectionId, endpointUrl: 'http://127.0.0.1:18765', credential: 'fixture-' + connectionId });

test('verified account, exact device and connection isolate dormant profiles and reserved listeners', async t => {
  const base = fixture(t);
  const a = { hostOrigin, accountId: 'au_a', instanceId: 'tinst_first', connectionId: 'conn_first' };
  const b = { ...a, accountId: 'au_b' };
  const c = { ...a, instanceId: 'tinst_second', connectionId: 'conn_second' };
  const d = { ...a, connectionId: 'conn_other' };
  const [pa, pb, pc, pd, duplicate] = await Promise.all([a,b,c,d,a].map(query => createPairingProfile({ ...base, ...query })));
  assert.equal(pa.env.AGENTSAM_HOME, duplicate.env.AGENTSAM_HOME);
  assert.equal(new Set([pa,pb,pc,pd].map(p => p.env.AGENTSAM_HOME)).size, 4);
  assert.equal(new Set([pa,pb,pc,pd].map(p => p.profile.port)).size, 4);
  assert.ok([pa,pb,pc,pd].every(p => p.profile.port !== 18765));
  assert.notEqual(pairingAuthHome({ ...base, ...a }), pairingAuthHome({ ...base, ...b }));
  writeMachineConfig(identity('au_a', a.instanceId, a.connectionId), base.home, pa.env);
  writeMachineConfig(identity('au_b', b.instanceId, b.connectionId), base.home, pb.env);
  assert.equal(findPairingProfile({ ...base, ...a }).env.AGENTSAM_HOME, pa.env.AGENTSAM_HOME);
  assert.equal(findPairingProfile({ ...base, ...b }).env.AGENTSAM_HOME, pb.env.AGENTSAM_HOME);
  assert.equal(findPairingProfile({ ...base, ...a, accountId:'au_other' }), null);
  assert.equal(readMachineConfig(base.home, base.env), null);
  const label = runtimeLaunchLabel(pa.env);
  assert.notEqual(label, runtimeLaunchLabel(base.env));
  assert.notEqual(label, runtimeLaunchLabel(pb.env));
  assert.equal(parseLaunchctlDisabled(' "' + label + '" => true', label), true);
  assert.equal(parseLaunchctlDisabled(' "' + label.replaceAll('.', '_') + '" => true', label), false);
});

test('wrong-account or wrong-target pairing response preserves existing credentials and token', async t => {
  const base = fixture(t);
  const old = identity('au_a', 'tinst_first', 'conn_first');
  writeMachineConfig(old, base.home, base.env);
  writeRuntimeToken('a'.repeat(64), base.home, base.env);
  const claim = { accountId: 'au_a', instanceId:'tinst_first', connectionId:'conn_first' };
  await assert.rejects(pairThisMachine({
    ...base, ...claim, server: hostOrigin, code:'agsm-TEST-TEST-TEST',
    collectIdentity:async()=>({}),
    fetch: async (_url, init) => {
      assert.deepEqual(Object.fromEntries(Object.keys(claim).map(k=>[k,JSON.parse(init.body)[k]])), claim);
      return Response.json({ ...identity('au_b','tinst_first','conn_first'), runtimeToken:'b'.repeat(64) }, {status:201});
    }
  }), /different account, device or connection/);
  assert.deepEqual(readMachineConfig(base.home,base.env), old);
  assert.equal(fs.readFileSync(runtimeTokenPath(base.home,base.env),'utf8').trim(), 'a'.repeat(64));
});

test('AgentSam RC exact in-app command pairs a second account in a separate runtime; reconnect does not rotate', async t => {
  const base=fixture(t);
  const old=identity('au_a','tinst_iam_tunnel','conn_legacy');
  writeMachineConfig(old,base.home,base.env);
  writeRuntimeToken('a'.repeat(64),base.home,base.env);
  const target=identity('au_b','tinst_sams_imac','conn_sams_imac');
  let expectedAccount='au_b';
  let pairRequests=0;
  let chosenEnv;
  const runtimeStates=new Map();
  const routes=[];
  const opts={
    ...base, consumerRemote:true, interactive:false, write:()=>{},
    authorityLoader: async()=>({value:'fixture-session',kind:'agentsam_local_studio_session',session:{host_origin:hostOrigin}}),
    studioRequestImpl: async (route, args={})=>{
      routes.push([route,args.accountId]);
      if(route==='/api/sdk/context') return {authenticated:true,account_id:expectedAccount};
      assert.equal(args.accountId,expectedAccount,'account selection follows all requests');
      if(route==='/api/machines' && args.method!=='POST') return {machines:[{...target,name:'Sam iMac',runtimeName:null,activeCredentials:pairRequests?1:0}]};
      throw Error('unexpected route '+route);
    },
    fetchImpl:async(url,init)=>{
      assert.match(String(url),/\/api\/machines\/pair$/);
      const body=JSON.parse(init.body);
      assert.equal(body.accountId,target.accountId); assert.equal(body.instanceId,target.instanceId);assert.equal(body.connectionId,target.connectionId);
      assert.match(body.endpointUrl,/^http:\/\/127\.0\.0\.1:\d+$/);assert.notEqual(body.endpointUrl,old.endpointUrl);
      pairRequests++;
      return Response.json({...target,endpointUrl:body.endpointUrl,runtimeToken:'b'.repeat(64)},{status:201});
    },
    planRuntimeSetupImpl:async()=>({recommended:{eligible:true,profile:{id:'native_host'},target:'host',goap:{}},facts:{agentsamd:{installed:true}}}),
    writeRuntimePlanReceiptImpl:()=>path.join(base.home,'plan.json'),
    writeRuntimeInstallReceiptImpl:()=>path.join(base.home,'install.json'),
    probeAgentsamdImpl:async({env})=>({ok:Boolean(runtimeStates.get(env.AGENTSAM_HOME))}),
    runRuntimeImpl:async ([command],{env})=>{chosenEnv=env;runtimeStates.set(env.AGENTSAM_HOME,command!=='stop');return 0;},
    verifyMachineCredentialImpl:async()=>({state:'valid',instanceId:target.instanceId}),
  };
  const exact=['setup','--server',hostOrigin,'--account',target.accountId,'--instance-id',target.instanceId,'--connection',target.connectionId,'--yes'];
  assert.equal(await runRemote([...exact,'--pair-code','agsm-TEST-TEST-TEST'],opts),0);
  assert.equal(pairRequests,1);
  assert.notEqual(chosenEnv.AGENTSAM_HOME,base.env.AGENTSAM_HOME);
  assert.equal(readMachineConfig(base.home,chosenEnv).accountId,target.accountId);
  assert.deepEqual(readMachineConfig(base.home,base.env),old);
  assert.equal(fs.readFileSync(runtimeTokenPath(base.home,base.env),'utf8').trim(),'a'.repeat(64));
  const selectedHome=chosenEnv.AGENTSAM_HOME;
  assert.equal(await runRemote(exact,opts),0);
  assert.equal(pairRequests,1,'reconnect never exchanges another credential');
  assert.equal(findPairingProfile({...base,hostOrigin,accountId:target.accountId,instanceId:target.instanceId,connectionId:target.connectionId}).env.AGENTSAM_HOME,selectedHome);
  await assert.rejects(runRemote([...exact.slice(0,6),'tinst_wrong',...exact.slice(7)],opts),/not owned|unknown remote|exact/);
  assert.equal(pairRequests,1);
  assert.deepEqual(readMachineConfig(base.home,base.env),old);
  // A non-interactive caller cannot implicitly rotate an existing credential.
  const other=fixture(t);
  await assert.rejects(runRemote(exact,{...opts,...other}),/replacement credential requires explicit/);
});
