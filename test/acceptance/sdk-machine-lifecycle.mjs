#!/usr/bin/env node
/** Real SDK CLI + Go daemon + Studio pairing/operation handlers with isolated HOME
 * and in-memory SQLite. Browser sign-in and tunnel transport are fixture boundaries.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createStudio } from './studio-harness.mjs';
import { saveAccountSession } from '../../src/lib/account-session.js';
import { readMachineConfig } from '../../src/remote-control/machine-connection.js';
import { authenticateMachine, rotateMachineCredential, redeemMachineEnrollment } from '../../apps/local-studio/backend/worker/machine-pairing.js';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-sdk-machine-ci-'));
const state = path.join(home, '.agentsam');
const studio = createStudio();
const counts = () => ({ instances: studio.sqlite.prepare('SELECT COUNT(*) n FROM terminal_instances').get().n, connections: studio.sqlite.prepare('SELECT COUNT(*) n FROM terminal_connections').get().n, credentials: studio.live() });
const daemon = path.join(state,'bin','agentsamd');
const freePort = async () => { const s = net.createServer(); await new Promise(r=>s.listen(0,'127.0.0.1',r)); const port=s.address().port; await new Promise(r=>s.close(r)); return port; };
let env;
const cli = args => new Promise((resolve,reject) => {
  const p = spawn(process.execPath,[path.join(repo,'bin/agentsam'),'remote',...args],{cwd:home,env,stdio:['ignore','pipe','pipe']});
  let output=''; p.stdout.on('data',x=>output+=x); p.stderr.on('data',x=>output+=x);
  const timer=setTimeout(()=>p.kill('SIGKILL'),60000);
  p.on('error',e=>{clearTimeout(timer);reject(e);}); p.on('close',code=>{clearTimeout(timer);resolve({code,output});});
});
const pass = name => console.log('PASS '+name);
function checkReady(result) { assert.equal(result.code,0,'SDK remote start failed'); assert.match(result.output,/Remote execution verified — AgentSam ran a command/); assert.doesNotMatch(result.output,/agentsam-rc@latest remote/); }
try {
  fs.mkdirSync(path.dirname(daemon),{recursive:true});
  if(process.env.AGENTSAMD_BIN) fs.copyFileSync(process.env.AGENTSAMD_BIN,daemon);
  else execFileSync('go',['build','-o',daemon,'./cmd/agentsamd'],{cwd:path.join(repo,'apps/agentsam-go-worker/runtime'),env:{...process.env,CGO_ENABLED:'0'},stdio:'inherit'});
  fs.chmodSync(daemon,0o755);
  await studio.listen(); const port=await freePort();
  // Do not inherit the developer's account tokens, SSH agent, local device config or credential paths.
  env={PATH:process.env.PATH,HOME:home,AGENTSAM_HOME:state,AGENTSAMD_LISTEN:'127.0.0.1:'+port,TERM:'dumb',NO_COLOR:'1',LANG:'C.UTF-8'};
  saveAccountSession({session_id:'sess-a',host_origin:studio.origin},{home,env});
  studio.tunnels.set('machine.accept.example.test',()=>`http://127.0.0.1:${port}`);
  const start=['start','--yes','--server',studio.origin,'--via','url','--address','https://machine.accept.example.test'];
  checkReady(await cli(start));
  const first=readMachineConfig(home,env); assert.ok(first?.connectionId && first.credential); assert.deepEqual(counts(),{instances:1,connections:1,credentials:1});
  pass('actual SDK command enrolls one device and proves hosted execution');
  const mark=studio.requests.length; checkReady(await cli(start));
  const second=readMachineConfig(home,env);
  assert.equal(second.connectionId,first.connectionId); assert.ok(second.credential===first.credential,'unexpected credential replacement');
  assert.deepEqual(counts(),{instances:1,connections:1,credentials:1});
  assert.ok(!studio.requests.slice(mark).some(r=>/^(POST|PUT|DELETE|PATCH) \/api\/machines(?!\/report)/.test(r)),'identical start must not mint a new pairing');
  pass('repeated start reuses pairing and credential without enrollment');
  const other=await fetch(studio.origin+'/api/machines',{headers:{authorization:'Bearer sess-b'}}); assert.equal(other.status,200); assert.deepEqual((await other.json()).machines,[]);
  for (const action of ['rotate','revoke']) { const denied=await fetch(studio.origin+'/api/machines/'+first.connectionId+'/'+action,{method:'POST',headers:{authorization:'Bearer sess-b','content-type':'application/json'},body:'{}'}); assert.equal(denied.status,404); } assert.ok(await authenticateMachine(studio.env,first.credential));
  pass('different account cannot discover or revoke the device');
  const replacement=await rotateMachineCredential(studio.env,'acct-a',first.connectionId); await redeemMachineEnrollment(studio.env,{code:replacement.code});
  assert.equal(await authenticateMachine(studio.env,first.credential),null);
  checkReady(await cli(start)); const recovered=readMachineConfig(home,env); assert.equal(recovered.connectionId,first.connectionId); assert.ok(recovered.credential!==first.credential); assert.equal(studio.live(),1);
  pass('confirmed credential drift repairs same connection and leaves one live credential');
  await studio.interrupt(); const unavailable=await cli(['doctor']); assert.notEqual(unavailable.code,0); assert.doesNotMatch(unavailable.output,/Remote execution verified — AgentSam ran a command/); assert.ok(readMachineConfig(home,env).credential===recovered.credential);
  const token=fs.readFileSync(path.join(state,'agentsamd.token'),'utf8').trim();
  const local=await fetch('http://127.0.0.1:'+port+'/v1/exec',{method:'POST',headers:{'X-Agentsamd-Token':token,'content-type':'application/json'},body:JSON.stringify({command:'/bin/sh',args:['-c','printf local-still-available']})});
  assert.equal(local.status,200); assert.equal((await local.json()).stdout,'local-still-available'); await studio.resume();
  checkReady(await cli(start)); assert.ok(readMachineConfig(home,env).credential===recovered.credential);
  pass('authority interruption fails closed; reconnect preserves credential');
  assert.equal((await cli(['stop'])).code,0); assert.ok(await authenticateMachine(studio.env,recovered.credential));
  checkReady(await cli(start));
  const logout=await cli(['--logout']); assert.equal(logout.code,0,'SDK logout failed'); assert.equal(await authenticateMachine(studio.env,recovered.credential),null); assert.equal(studio.live(),0);
  pass('stop preserves pairing, restart works, logout revokes credential');
} finally {
  if(env) await cli(['stop']).catch(()=>{});
  await studio.close(); studio.sqlite.close(); fs.rmSync(home,{recursive:true,force:true});
}
