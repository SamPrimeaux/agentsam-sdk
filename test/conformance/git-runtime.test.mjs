// Real daemon conformance: no mocks, no Go sidecar for Rust or Python.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';
import test from 'node:test';
const root=join(dirname(fileURLToPath(import.meta.url)),'..','..');
const catalog=JSON.parse(readFileSync(join(root,'packages/agentsam-contracts/schemas/runtime-operations.v1.json')));
const skip=new Set((process.env.AGENTSAM_CONFORMANCE_SKIP||'').split(','));
const work=mkdtempSync(join(tmpdir(),'agentsam-git-conformance-'));
const env={...process.env,GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_CONFIG_NOSYSTEM:'1'};
function git(cwd,...args){return execFileSync('git',args,{cwd,env,encoding:'utf8'}).trim()}
async function port(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p}
function build(language){
  if(language==='go'&&process.env.AGENTSAM_CONFORMANCE_GO_BIN) return [process.env.AGENTSAM_CONFORMANCE_GO_BIN,[],{}];
  if(language==='rust'&&process.env.AGENTSAM_CONFORMANCE_RUST_BIN) return [process.env.AGENTSAM_CONFORMANCE_RUST_BIN,['daemon-serve'],{}];
  if(language==='go'){const bin=join(work,'agentsamd-go');execFileSync('go',['build','-o',bin,'./cmd/agentsamd'],{cwd:join(root,'apps/agentsam-go-worker/runtime'),stdio:'inherit'});return [bin,[],{}]}
  if(language==='rust'){execFileSync('cargo',['build','--quiet','-p','agentsam-machine-cli'],{cwd:join(root,'native/agentsam-machine'),stdio:'inherit'});return [join(root,'native/agentsam-machine/target/debug/agentsam-machine'),['daemon-serve'],{}]}
  return [process.env.PYTHON||'python3',['-m','agentsam_sdk.runtime.pty_daemon'],{PYTHONPATH:join(root,'python')}]
}
for(const language of ['go','rust','python']) test('native Git conformance: '+language,{skip:skip.has(language)},async t=>{
  const [bin,args,extra]=build(language);
  const home=mkdtempSync(join(work,language+'-home-')),cwd=mkdtempSync(join(work,language+'-repo-'));
  git(cwd,'init','-b','main');git(cwd,'config','user.name','AgentSam Test');git(cwd,'config','user.email','test@example.test');
  writeFileSync(join(cwd,'a.txt'),'alpha\n');writeFileSync(join(cwd,'binary.dat'),Buffer.from([0,255,1]));
  git(cwd,'add','.');git(cwd,'commit','-m','first');git(cwd,'tag','first');git(cwd,'config','alias.sam-check','status --short');
  const address='127.0.0.1:'+await port(),base='http://'+address;
  const child=spawn(bin,[...args,'--listen',address],{env:{...env,...extra,AGENTSAM_HOME:home},stdio:['ignore','pipe','pipe']});
  let logs='';child.stderr.on('data',b=>logs+=b);child.stdout.on('data',b=>logs+=b);
  t.after(()=>child.kill('SIGKILL'));
  let health;for(let i=0;i<300;i++){try{const r=await fetch(base+'/health');if(r.ok){health=await r.json();break}}catch{}if(child.exitCode!==null)break;await new Promise(r=>setTimeout(r,100))}
  assert.equal(health?.language,language,logs);
  const token=readFileSync(join(home,'agentsamd.token'),'utf8').trim();
  const capabilities=(await (await fetch(base+'/v1/capabilities')).json()).capabilities;
  assert.equal(capabilities.git,true);
  const installed=new Set(git(cwd,'--list-cmds=main,others,builtins').split(/\s+/));
  const expected=catalog.groups.git.filter(o=>!o.nativeCommand||installed.has(o.nativeCommand)).map(o=>o.id);
  for(const id of expected)assert.ok(capabilities.operations.includes(id),language+' missing '+id);
  async function request(operation,input={},auth=true){const response=await fetch(base+'/v1/runtime/invoke',{method:'POST',headers:{'content-type':'application/json',...(auth?{'X-Agentsamd-Token':token}:{})},body:JSON.stringify({operation,input:{cwd,...input}})});return [response.status,await response.json()]}
  async function call(operation,input={}){const [status,body]=await request(operation,input);assert.equal(status,200,operation+' '+JSON.stringify(body));assert.equal(body.ok,true);assert.equal(body.operation,operation);return body.result}
  assert.equal((await request('git.command.commit',{args:['--allow-empty','-m','unauthorized']},false))[0],401);
  assert.equal((await request('git.command.not-a-real-command',{}))[0],404);
  const discovered=await call('git.discover');const names=new Set(discovered.commands.map(o=>o.name));for(const command of installed)assert.ok(names.has(command),command);
  assert.ok(names.has('sam-check'));
  assert.deepEqual(discovered.domains.map(d=>d.name),catalog.gitExecution.domains.map(d=>d.name));
  for(const feature of Object.keys(catalog.gitExecution.featureVersions)) assert.equal(typeof discovered.features[feature],'boolean',feature);
  assert.equal((await call('git.execute',{args:['sam-check']})).exitCode,0);
  const head=git(cwd,'rev-parse','HEAD');
  assert.equal((await call('git.command.rev-parse',{args:['HEAD']})).stdout.trim(),head);
  assert.equal((await call('git.resolve')).commit,head);
  assert.equal((await call('git.log')).commits[0].commit,head);
  assert.equal((await call('git.inspect')).head.commit,head);
  assert.equal((await call('git.show')).subject,'first');
  assert.ok((await call('git.refs')).refs.some(r=>r.ref==='refs/tags/first'));
  assert.ok((await call('git.branches')).branches.some(r=>r.ref==='refs/heads/main'));
  assert.equal((await call('git.worktrees')).worktrees[0].HEAD,head);
  assert.equal((await call('git.tree')).entries.length,2);
  assert.equal((await call('git.index')).entries.length,2);
  assert.equal((await call('git.reflog')).entries[0].commit,head);
  assert.equal((await call('git.blame',{path:'a.txt'})).lines[0].content,'alpha');
  const binary=await call('git.object',{ref:'HEAD:binary.dat'});assert.equal(binary.encoding,'base64');assert.equal(binary.content,'AP8B');
  assert.equal((await call('git.object',{ref:'HEAD:a.txt'})).content,'alpha\n');
  writeFileSync(join(cwd,'a.txt'),'beta\n');
  assert.equal((await call('git.status')).files[0].status,'modified');
  const diff=await call('git.diff',{path:'a.txt'});assert.equal(diff.originalText,'alpha\n');assert.equal(diff.modifiedText,'beta\n');
  const legacy=await fetch(base+'/v1/git/status?cwd='+encodeURIComponent(cwd),{headers:{'X-Agentsamd-Token':token}});assert.equal(legacy.status,200);assert.equal((await legacy.json()).status.files[0].path,'a.txt');
  assert.equal((await call('git.command.add',{args:['a.txt']})).exitCode,0);
  assert.equal((await call('git.commit',{args:['-m','second']})).exitCode,0);
  assert.equal((await call('git.command.branch',{args:['feature']})).exitCode,0);
  assert.equal((await call('git.command.checkout',{args:['feature']})).exitCode,0);
  writeFileSync(join(cwd,'a.txt'),'stash me\n');
  assert.equal((await call('git.command.stash',{args:['push','-m','conformance']})).exitCode,0);
  assert.equal((await call('git.command.stash',{args:['pop']})).exitCode,0);
  assert.equal((await call('git.command.restore',{args:['a.txt']})).exitCode,0);
  assert.equal((await call('git.command.checkout',{args:['main']})).exitCode,0);
  assert.equal((await call('git.command.merge',{args:['--ff-only','feature']})).exitCode,0);
  const remote=mkdtempSync(join(work,language+'-bare-'));git(remote,'init','--bare');
  assert.equal((await call('git.command.remote',{args:['add','origin',remote]})).exitCode,0);
  assert.equal((await call('git.command.push',{args:['-u','origin','main']})).exitCode,0);
  assert.equal((await call('git.command.fetch',{args:['origin']})).exitCode,0);
  assert.equal((await call('git.command.pull',{args:['--ff-only']})).exitCode,0);
  assert.equal((await call('git.command.fsck',{args:['--no-progress']})).exitCode,0);
  assert.equal((await call('git.command.update-ref',{args:['refs/heads/conformance',head]})).exitCode,0);
  assert.equal((await call('git.command.rev-parse',{args:['refs/heads/conformance']})).stdout.trim(),head);
  assert.equal((await call('git.command.clean',{args:['-n']})).exitCode,0);

  const small=await call('git.command.log',{args:['--oneline'],maxOutputBytes:3});assert.equal(small.stdoutTruncated,true);assert.ok(Buffer.byteLength(small.stdout)<=3);
  for(const [op,input,code,status] of [['git.execute',{args:['-C',cwd,'status']},'git_global_option_denied',400],['git.command.rebase',{args:['-i','HEAD']},'git_requires_terminal',409],['git.command.rebase',{args:['--exec','true','HEAD']},'git_code_execution_not_allowed',403]]){
    const [http,body]=await request(op,input);assert.equal(http,status,JSON.stringify(body));assert.equal(body.error.code,code);
  }
  git(cwd,'config','alias.sam-sleep','!sleep 2');
  let [http,body]=await request('git.execute',{args:['sam-sleep']});assert.equal(http,403);assert.equal(body.error.code,'git_code_execution_not_allowed');
  const timed=await call('git.execute',{args:['sam-sleep'],allowCodeExecution:true,timeoutMs:50});assert.equal(timed.timedOut,true);assert.notEqual(timed.exitCode,0);
});
test.after(()=>rmSync(work,{recursive:true,force:true}));
