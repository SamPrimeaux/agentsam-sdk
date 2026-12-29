import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { runRemote, matchingRemoteMachines } from '../../src/commands/remote.js';
import { resolveLocalStudioHostOrigin, resolveAuthorizedLocalStudioOrigin } from '../../src/lib/app-authority.js';
import { studioRequest } from '../../src/remote-control/studio-client.js';
import { readDeviceIdentity } from '../../src/remote-control/device-identity.js';
import { saveAccountSession, readAccountSession } from '../../src/lib/account-session.js';
const canonical = new URL('../../', import.meta.url);
test('machine setup inherits the canonical hosted installation configuration', () => {
  const app = JSON.parse(readFileSync(new URL('apps/local-studio/agentsam.app.json', canonical)));
  assert.equal(resolveLocalStudioHostOrigin(), app.hosts.find(host => host.role === 'production').origin);
});
test('native sessions cannot be transmitted to another installation', async () => {
  let called = false;
  await assert.rejects(studioRequest('/api/sdk/context', { hostOrigin: 'https://other.example.test', authorityLoader: async () => ({ value: 'native-session', kind: 'agentsam_local_studio_session', session: { host_origin: 'https://owner.example.test' } }), fetchImpl: async () => { called = true; } }), /different installation/);
  assert.equal(called, false);
});
test('machine setup explicitly selects its installation and reuses the canonical account authority', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-test-'));
  try {
    const host = 'https://studio.example.test';
    let auth = false;
    let setup;
    const code = await runRemote(['start','--server',host,'--yes','--local-only'], { home, env: {}, interactive: true, write: () => {}, authorityLoader: async () => auth ? { value: 'native-session', kind: 'agentsam_local_studio_session', session: { host_origin: host } } : { value: '' }, authenticateViaLocalStudioImpl: async ({ studioHost }) => { assert.equal(studioHost, host); auth = true; }, runSetupRuntimeImpl: async (args) => { setup = args; return 0; }, runConnectImpl: async () => 0 });
    assert.equal(code, 0);
    assert.ok(setup.includes(host));
  } finally { rmSync(home, { recursive: true, force: true }); }
});
test('machine setup logout revokes only its current connection before local cleanup', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-test-'));
  try {
    const host = 'https://studio.example.test';
    const calls = [];
    const code = await runRemote(['--logout'], { home, env: {}, interactive: false, write: () => {}, readMachineConfigImpl: () => ({ server: host, connectionId: 'conn_123', instanceId: 'tinst_123' }), authorityLoader: async () => ({ value: 'native-session', session: { host_origin: host } }), studioRequestImpl: async (path, opts) => { calls.push([path, opts.hostOrigin, opts.method]); return {}; }, runRuntimeImpl: async () => 0, removeMachineConfigImpl: () => calls.push('remove') });
    assert.equal(code, 0);
    assert.deepEqual(calls, [['/api/machines/conn_123/revoke', host, 'POST'], 'remove']);
    assert.equal(readDeviceIdentity(home, {}).hostOrigin, host);
  } finally { rmSync(home, { recursive: true, force: true }); }
});
test('local account session stores the host and native credential separately', () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-test-'));
  try {
    saveAccountSession({ session_id: 'native-session', host_origin: 'https://studio.example.test' }, { home, env: {} });
    const session = readAccountSession({ home, env: {} });
    assert.equal(session.access_token, null);
    assert.equal(session.session_id, 'native-session');
    assert.equal(session.credential_kind, 'agentsam_local_studio_session');
  } finally { rmSync(home, { recursive: true, force: true }); }
});

import { renderRemoteBoot, remoteBootColor } from '../../src/remote-control/remote-boot.js';
test('ANSI boot wordmark fits the terminal and honors NO_COLOR', () => {
  const colored = renderRemoteBoot({ columns: 80, color: true });
  const plain = renderRemoteBoot({ columns: 80, color: false });
  assert.match(colored, /\x1b\[38;2;/);
  assert.match(colored, /\x1b\[38;2;56;189;248m/);
  assert.match(plain, /AgentSam Remote Control/);
  assert.doesNotMatch(plain, /\x1b/);
  for (const columns of [78,98,134,178]) {
    const result = renderRemoteBoot({ columns });
    assert.ok(result.replace(/\x1b\[[0-9;]*m/g, '').split('\n').every(row => [...row].length <= columns));
  }
  assert.ok(plain.split('\n').every(row => [...row].length <= 80));
  assert.equal(remoteBootColor({ NO_COLOR: '' }), false);
  assert.equal(remoteBootColor({ TERM: 'dumb' }), false);
  assert.match(renderRemoteBoot({ columns: 30 }), /AgentSam/);
});

import { preferredAgentsamdPath, legacyAgentsamdPath, installedAgentsamdPath } from '../../src/lib/setup/runtime.js';
test('consumer starts with a verified native browser session and reuses the known physical machine', async () => {
  const home = mkdtempSync(join(tmpdir(), 'agentsam-rc-consumer-'));
  const host = resolveLocalStudioHostOrigin();
  const calls = [], output = [];
  try {
    const auth = {value:'fixture-native',kind:'agentsam_local_studio_session',session:{host_origin:host}};
    const machines = [{instanceId:'tinst_existing',name:'My Mac',hostname:'mac',substrate:'host'},{instanceId:'tinst_pending',name:'mac.local',hostname:null,substrate:'host'}];
    const result = await runRemote(['start'], {home,env:{NO_COLOR:''},interactive:true,consumerRemote:true,hostname:'mac.local',write: v => output.push(v),authorityLoader:async opts => {assert.equal(opts.browserSessionOnly,true);return auth;},studioRequestImpl:async (route,opts)=>{assert.equal(opts.hostOrigin,host);assert.equal((await opts.authorityLoader()).value,auth.value);calls.push(route);return route.endsWith('/context')?{authenticated:true,account_id:'acct_test',account:{display_name:'Sam'}}:{machines};},selectFn:async prompt=>{assert.deepEqual(prompt.options.map(x=>x.value),['tinst_existing','new']);return 'tinst_existing';},confirmFn:async()=>true,runSetupRuntimeImpl:async (args,opts)=>{assert.ok(args.includes('tinst_existing'));assert.ok(args.includes('--yes'));assert.equal(opts.consumerRemote,true);assert.equal((await opts.authorityLoader()).value,auth.value);calls.push('setup');return 0;},runConnectImpl:async (args,opts)=>{assert.equal(opts.consumerRemote,true);calls.push('connect');return 0;}});
    assert.equal(result,0);assert.deepEqual(calls,['/api/sdk/context','/api/machines','setup','connect']);assert.doesNotMatch(output.join(''),/terminal.manage|setup runtime|GOAP|fixture-native/);assert.match(output.join(''),/Signed in/);
    assert.equal(matchingRemoteMachines(machines,'mac.local').length,1);
  } finally { rmSync(home,{recursive:true,force:true}); }
});
test('consumer asks for consent before pairing and never invokes setup when declined', async () => {
  const home=mkdtempSync(join(tmpdir(),'agentsam-rc-consent-'));
  try {const host=resolveLocalStudioHostOrigin(); const result=await runRemote(['start'],{home,env:{NO_COLOR:''},consumerRemote:true,interactive:true,write:()=>{},authorityLoader:async()=>({value:'fixture-native',kind:'agentsam_local_studio_session',session:{host_origin:host}}),studioRequestImpl:async route=>route.endsWith('/context')?{authenticated:true,account_id:'acct_test'}:{machines:[]},confirmFn:async()=>false,runSetupRuntimeImpl:async()=>{throw Error('setup must not run');}});assert.equal(result,0);} finally {rmSync(home,{recursive:true,force:true});}
});
test('consumer does not treat an expired native session as a successful sign-in',async()=>{
 const home=mkdtempSync(join(tmpdir(),'agentsam-rc-login-'));
 try {const host=resolveLocalStudioHostOrigin();let renewed=false,checks=0;const result=await runRemote(['start','--local-only'],{home,env:{NO_COLOR:''},consumerRemote:true,interactive:true,write:()=>{},authorityLoader:async()=>({value:renewed?'new-session':'old-session',kind:'agentsam_local_studio_session',session:{host_origin:host}}),studioRequestImpl:async route=>{if(route.endsWith('/context')){checks++;if(!renewed)throw Object.assign(new Error('expired'),{status:401});return {authenticated:true,account_id:'acct_test'};}return {machines:[]};},selectFn:async()=> 'github',authenticateViaLocalStudioImpl:async opts=>{assert.equal(opts.loginProvider,'github');renewed=true;},confirmFn:async()=>true,runSetupRuntimeImpl:async()=>0,runConnectImpl:async()=>0});assert.equal(result,0);assert.equal(checks,2);} finally {rmSync(home,{recursive:true,force:true});}
});
test('runtime executable uses the conventional user bin and still discovers legacy installations',()=>{
 const home=mkdtempSync(join(tmpdir(),'agentsamd-path-'));
 try {const preferred=preferredAgentsamdPath(home,{},'darwin');const legacy=legacyAgentsamdPath(home,{},'darwin');assert.equal(preferred,join(home,'.local','bin','agentsamd'));assert.equal(legacy,join(home,'.agentsam','bin','agentsamd'));mkdirSync(join(home,'.agentsam','bin'),{recursive:true});writeFileSync(legacy,'fixture');if(process.platform!=='win32')assert.equal(installedAgentsamdPath(home,{}),legacy);mkdirSync(join(home,'.local','bin'),{recursive:true});writeFileSync(preferred,'fixture');if(process.platform!=='win32')assert.equal(installedAgentsamdPath(home,{}),preferred);assert.equal(preferredAgentsamdPath(home,{AGENTSAM_HOME:join(home,'isolated')},'darwin'),join(home,'isolated','bin','agentsamd'));} finally {rmSync(home,{recursive:true,force:true});}
});

test('explicit app host selection never falls through to the default or a saved session', async () => {
  const manifest = JSON.parse(readFileSync(new URL('apps/local-studio/agentsam.app.json', canonical)));
  const host = manifest.hosts[0];
  assert.equal(resolveLocalStudioHostOrigin({hostId:host.host_id,env:{AGENTSAM_HOST_ORIGIN:'https://other.example.test'}}), host.origin);
  assert.equal(resolveLocalStudioHostOrigin({hostId:'unregistered',env:{}}), '');
  assert.throws(() => resolveAuthorizedLocalStudioOrigin({hostId:'unregistered',sessionOrigin:host.origin}), {code:'app_host_not_found'});
  assert.throws(() => resolveAuthorizedLocalStudioOrigin({hostId:host.host_id,hostOrigin:'https://other.example.test'}), {code:'app_host_origin_mismatch'});
  let called = false;
  await assert.rejects(studioRequest('/api/sdk/context', {
    hostId:'unregistered',
    authorityLoader:async()=>({value:'fixture',session:{host_origin:host.origin}}),
    fetchImpl:async()=>{called=true;},
  }), {code:'app_host_not_found', status:400});
  assert.equal(called,false);
});

test('Studio account authority honors explicitly configured self-host origin', async () => {
  let origin;
  await studioRequest('/api/sdk/context', {
    env:{AGENTSAM_HOST_ORIGIN:'https://self-host.example.test'},
    authorityLoader:async()=>({value:'fixture'}),
    fetchImpl:async(url,init)=>{origin=url.origin; assert.equal(init.redirect,'error');return Response.json({ok:true});},
  });
  assert.equal(origin,'https://self-host.example.test');
});
