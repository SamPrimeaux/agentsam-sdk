import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { LocalReceiptSink } from '../receipts/sinks.js';
import { RECEIPT_SCHEMA_URL } from '../receipts/contract.js';
import { nativeOcctToolchainEnv, distributionOcctBinary } from './distribution-native-occt.js';

const SCHEMA = 'agentsam.distribution.workflow.v1';
// Portable operations run on any host. `distribution-all` is exactly these.
const PORTABLE_OPERATIONS = Object.freeze(['npm-install','npm-verify','npm-pack','pypi-prepare','pypi-test','pypi-build','pypi-smoke','crates-test','crates-package']);
// Desktop operations need a Mac (Xcode, codesign), so they are their own lane and never part of `all`.
const DESKTOP_OPERATIONS = Object.freeze(['desktop-prepare','desktop-build','desktop-verify']);
export const OPERATIONS = Object.freeze([...PORTABLE_OPERATIONS, ...DESKTOP_OPERATIONS]);
const KEY = /^distribution-(npm|pypi|crates|desktop|all)$/;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const git = (root, args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 120000, maxBuffer: 32 * 1024 * 1024 }).trim();
const expected = {
  npm: ['npm-install','npm-verify','npm-pack'],
  pypi: ['pypi-prepare','pypi-test','pypi-build','pypi-smoke'],
  crates: ['crates-test','crates-package'],
  desktop: DESKTOP_OPERATIONS,
  all: PORTABLE_OPERATIONS,
};
const prerequisites = {
  'npm-verify':['npm-install'],'npm-pack':['npm-verify'],
  'pypi-test':['pypi-prepare'],'pypi-build':['pypi-test'],'pypi-smoke':['pypi-build'],
  'crates-package':['crates-test'],
  'desktop-build':['desktop-prepare'],'desktop-verify':['desktop-build'],
};

export function validateDistributionWorkflow(flow) {
  if (flow?.schema !== SCHEMA || !KEY.test(flow.workflow_key) || flow.runtime !== 'local' || !Number.isInteger(flow.revision) || flow.revision < 1 || typeof flow.display_name !== 'string' || !Array.isArray(flow.steps)) throw Error('invalid_distribution_workflow');
  const lane = flow.workflow_key.slice('distribution-'.length);
  const required = expected[lane];
  const ids = new Set();
  for (const s of flow.steps) {
    if (s.id !== s.operation || !required.includes(s.operation) || ids.has(s.id) ||
      !Array.isArray(s.depends_on) || JSON.stringify(s.depends_on) !== JSON.stringify(prerequisites[s.id] || []) ||
      s.depends_on.some(dep => !ids.has(dep)) || !Number.isInteger(s.timeout_seconds) || s.timeout_seconds < 1 || s.timeout_seconds > 7200) throw Error('invalid_distribution_step:'+s.id);
    ids.add(s.id);
  }
  if (ids.size !== required.length || required.some(id => !ids.has(id))) throw Error('distribution_required_steps_missing');
  return flow;
}

function loadWorkflow(root, key) {
  if (!KEY.test(key)) throw Error('unknown_distribution_workflow');
  const file = path.join(root,'.agentsam/workflows',key+'.json');
  const bytes = fs.readFileSync(file);
  const flow = validateDistributionWorkflow(JSON.parse(bytes));
  if (flow.workflow_key !== key) throw Error('distribution_workflow_key_mismatch');
  return { flow, digest: hash(bytes) };
}

export async function executeSteps(flow, runStep) {
  validateDistributionWorkflow(flow);
  const results = [];
  for (const step of flow.steps) {
    if (step.depends_on.some(id => results.find(r => r.id === id)?.status !== 'passed')) {
      results.push({ id:step.id, status:'skipped', reason:'failed_dependency' }); continue;
    }
    const start = Date.now();
    try {
      const result = await runStep(step);
      results.push({ ...result,id:step.id,status:result.exit_code === 0 && !result.signal && !result.timed_out ? 'passed' : 'failed',duration_ms:Date.now()-start });
    } catch (error) {
      results.push({ id:step.id,status:'failed',error_code:error.code || 'step_execution_failed',duration_ms:Date.now()-start });
    }
  }
  return results;
}

function lockedNode(root) {
  const version = fs.readFileSync(path.join(root,'.nvmrc'),'utf8').trim().replace(/^v/,'');
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error('invalid_locked_node_version');
  const candidates = [process.execPath, path.join(os.homedir(),'.nvm/versions/node','v'+version,'bin/node')];
  for (const bin of candidates) {
    try { if (execFileSync(bin,['--version'],{encoding:'utf8',timeout:5000}).trim() === 'v'+version) return bin; } catch {}
  }
  // Non-npm lanes need Node only as the deterministic orchestration runtime.
  throw Error('locked_node_unavailable:'+version);
}

function isolatedEnv(home, runDir, node) {
  const realHome=os.homedir();
  return {
    PATH: path.dirname(node)+path.delimiter+(process.env.PATH || '/usr/bin:/bin'),
    HOME:home, USERPROFILE:home, TMPDIR:path.join(runDir,'tmp'),
    LANG:'C.UTF-8', CI:'true', GIT_TERMINAL_PROMPT:'0',
    GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',
    GIT_CONFIG_NOSYSTEM:'1',
    NPM_CONFIG_USERCONFIG:path.join(home,'.npmrc'), NPM_CONFIG_GLOBALCONFIG:path.join(home,'npm-global.conf'),
    NPM_CONFIG_REGISTRY:'https://registry.npmjs.org/', NPM_CONFIG_CACHE:path.join(runDir,'npm-cache'),
    PIP_CONFIG_FILE:process.platform==='win32'?'NUL':'/dev/null', PIP_INDEX_URL:'https://pypi.org/simple', PIP_DISABLE_PIP_VERSION_CHECK:'1',
    CARGO_HOME:path.join(runDir,'cargo-home'), RUSTUP_HOME:process.env.RUSTUP_HOME || path.join(realHome,'.rustup'),
    CARGO_TARGET_DIR:path.join(runDir,'cargo-target'),
    AGENTSAM_CI_ARTIFACTS:path.join(runDir,'artifacts'), AGENTSAM_CI_STATE:path.join(runDir,'state'),
    ...nativeOcctToolchainEnv(process.env,{validate:false}),
    AGENTSAM_OCCT_BIN:distributionOcctBinary(path.join(runDir,'state')),
    ...(process.platform==='win32' ? { SYSTEMROOT:process.env.SYSTEMROOT, PATHEXT:process.env.PATHEXT } : {}),
  };
}

async function executeCommand({ step, cwd, env, node, log }) {
  return new Promise((resolve,reject)=>{
    const fd=fs.openSync(log,'wx',0o600);
    const child=spawn(node,['scripts/ci/distribution-steps.mjs',step.operation],{cwd,env,stdio:['ignore',fd,fd],detached:process.platform!=='win32',windowsHide:true});
    fs.closeSync(fd);
    let timedOut=false, cancelled=false, killTimer;
    const kill=signal=>{ try { process.platform==='win32'?child.kill(signal):process.kill(-child.pid,signal); } catch {} };
    const stop=()=>{cancelled=true; kill('SIGTERM');killTimer=setTimeout(()=>kill('SIGKILL'),3000);};
    const timer=setTimeout(()=>{timedOut=true;stop();},step.timeout_seconds*1000);
    const interrupt=()=>stop();
    process.once('SIGINT',interrupt); process.once('SIGTERM',interrupt);
    function cleanup(){clearTimeout(timer);clearTimeout(killTimer);process.removeListener('SIGINT',interrupt);process.removeListener('SIGTERM',interrupt);}
    child.once('error',e=>{cleanup();reject(e);});
    child.once('close',(code,signal)=>{cleanup();resolve({exit_code:code,signal,timed_out:timedOut,cancelled,log:path.basename(log)});});
  });
}

async function filesUnder(dir, base=dir) {
  const entries=await fsp.readdir(dir,{withFileTypes:true});
  const files=[];
  for(const e of entries){
    const absolute=path.join(dir,e.name);
    if(e.isDirectory()) files.push(...await filesUnder(absolute,base));
    else if(e.isFile()) {
      const digest=createHash('sha256'); let size=0;
      for await(const chunk of fs.createReadStream(absolute)){digest.update(chunk);size+=chunk.length;}
      files.push({path:path.relative(base,absolute).split(path.sep).join('/'),sha256:digest.digest('hex'),byte_size:size});
    } else throw Error('distribution_evidence_contains_nonregular_file');
  }
  return files.sort((a,b)=>a.path.localeCompare(b.path));
}

export async function runDistributionWorkflow({root,key,source,write=console.log,outputRoot=path.join(os.homedir(),'.agentsam','distribution-ci')}) {
  if(!KEY.test(key)) throw Error('unknown_distribution_workflow');
  root=git(root,['rev-parse','--show-toplevel']);
  if (source && !/^[a-f0-9]{40,64}$/.test(source)) throw Error('source_must_be_full_commit_sha');
  source=git(root,['rev-parse','--verify',(source || 'HEAD')+'^{commit}']);
  // Only an explicitly trusted checkout may run; do not execute arbitrary refs.
  if (source!==git(root,['rev-parse','HEAD'])) throw Error('source_must_be_current_checkout_commit');
  if (git(root,['status','--porcelain','--untracked-files=normal'])) throw Error('distribution_source_dirty');
  const runId='dist_'+randomUUID().replaceAll('-','');
  const repoKey=hash(git(root,['config','--get','remote.origin.url'])).slice(0,32);
  const receiptRoot=path.join(outputRoot,repoKey);
  await fsp.mkdir(receiptRoot,{recursive:true,mode:0o700});
  const dir=await fsp.mkdtemp(path.join(receiptRoot,runId+'-'));
  const checkout=path.join(dir,'source'), home=path.join(dir,'home');
  for(const sub of ['home','tmp','state','artifacts','logs','receipts']) await fsp.mkdir(path.join(dir,sub),{mode:0o700});
  const started=Date.now();
  let flow, digest, results=[], failure=null, attached=false, sourceTree=null, nodeVersion=null, sourceBytes=0;
  try {
    git(root,['-c','core.hooksPath=/dev/null','worktree','add','--detach',checkout,source]); attached=true;
    ({flow,digest}=loadWorkflow(checkout,key));
    sourceTree=git(checkout,['rev-parse','HEAD^{tree}']);
    sourceBytes=git(checkout,['ls-tree','-rl','--full-tree',source]).split('\n').reduce((sum,line)=>sum+(Number(line.split('\t')[0].trim().split(/\s+/).at(-1))||0),0);
    const node=lockedNode(checkout); nodeVersion=execFileSync(node,['--version'],{encoding:'utf8'}).trim();
    const env=isolatedEnv(home,dir,node);
    let cancelled=false,sourceChanged=false;
    results=await executeSteps(flow,async step=>{
      if(cancelled||sourceChanged) return {exit_code:1,cancelled,source_changed:sourceChanged};
      write('RUN '+step.id);
      const outcome=await executeCommand({step,cwd:checkout,env,node,log:path.join(dir,'logs',step.id+'.log')});
      cancelled ||= outcome.cancelled;
      sourceChanged=git(checkout,['rev-parse','HEAD'])!==source || Boolean(git(checkout,['status','--porcelain','--untracked-files=no']));
      if(sourceChanged)failure='distribution_source_changed';
      const effective=sourceChanged?{...outcome,exit_code:1,source_changed:true}:outcome;
      write((effective.exit_code===0&&!effective.cancelled?'PASS ':'FAIL ')+step.id);
      return effective;
    });
    if(git(checkout,['rev-parse','HEAD'])!==source || git(checkout,['status','--porcelain','--untracked-files=no'])) failure='distribution_source_changed';
  } catch(error){failure=error.message;}
  const artifacts=await filesUnder(path.join(dir,'artifacts'));
  const logs=await filesUnder(path.join(dir,'logs'));
  const passed=Boolean(flow && !failure && results.length===flow.steps.length && results.every(r=>r.status==='passed'));
  const receipt={
    $schema:RECEIPT_SCHEMA_URL,schema:'agentsam.receipt.v1',receipt_id:runId,kind:'distribution_ci',
    status:passed?'passed':'failed',retention_class:passed?'ephemeral_success':'failure_bundle',
    identity:{account_id:'local-unverified',repository_id:'local-repository:'+repoKey,git_sha:source,run_id:runId,authority:'local_unverified'},
    metrics:{created_at_unix:Math.floor(started/1000),duration_ms:Date.now()-started,workspace_byte_size:sourceBytes,receipt_byte_size:0},
    evidence:{summary:{workflow_key:key,workflow_digest:digest??null,source_tree:sourceTree,workspace_size_scope:'tracked_git_blobs',node_version:nodeVersion,local_only:true,merge_authority:false},artifacts:[]},
    payload:{schema:'agentsam.distribution.ci.receipt.v1',steps:results,local_artifacts:artifacts,local_logs:logs,failure,authority:'local_execution_observation',published:false},
  };
  // Existing envelope requires a byte count; converge without inventing remote evidence.
  for(let i=0;i<5;i++){const count=Buffer.byteLength(JSON.stringify(receipt,null,2));if(count===receipt.metrics.receipt_byte_size)break;receipt.metrics.receipt_byte_size=count;}
  const sink=new LocalReceiptSink({baseDir:path.join(dir,'receipts')});
  const stored=await sink.write(receipt);
  await fsp.chmod(stored.local_path,0o600);
  write('RECEIPT '+stored.local_path);
  // Preserve failed source for forensics; successful worktree can be removed.
  if(passed && attached) {
    try {
      git(root,['worktree','remove','--force',checkout]);
      for(const name of ['home','tmp','state','npm-cache','cargo-home','cargo-target'])await fsp.rm(path.join(dir,name),{recursive:true,force:true});
    } catch {write('Temporary workspace cleanup deferred: '+dir);}
  }
  return {ok:passed,receipt,receipt_path:stored.local_path,run_directory:dir};
}

export async function verifyLocalDistributionReceipt(receiptPath) {
  const receipt=JSON.parse(await fsp.readFile(receiptPath,'utf8'));
  if(receipt.schema!=='agentsam.receipt.v1'||receipt.payload?.schema!=='agentsam.distribution.ci.receipt.v1'||receipt.evidence?.summary?.merge_authority!==false)throw Error('invalid_local_distribution_receipt');
  const dir=path.dirname(path.dirname(path.resolve(receiptPath)));
  for(const [folder,field] of [['artifacts','local_artifacts'],['logs','local_logs']]){
    const actual=await filesUnder(path.join(dir,folder));
    if(JSON.stringify(actual)!==JSON.stringify(receipt.payload[field]))throw Error('distribution_evidence_mismatch:'+folder);
  }
  const lane=receipt.evidence.summary.workflow_key?.slice('distribution-'.length);
  const steps=receipt.payload.steps;
  if(receipt.status==='passed'&&(!expected[lane]||steps.length!==expected[lane].length||expected[lane].some(id=>steps.filter(x=>x.id===id&&x.status==='passed').length!==1)||receipt.payload.failure))throw Error('distribution_verdict_incomplete');
  return {integrity:'verified',status:receipt.status,source_sha:receipt.identity.git_sha,merge_authority:false};
}

export async function runLocalDistribution(argv, {root=process.cwd(),write=v=>process.stdout.write(v+'\n')}={}) {
  const [verb='list',key,...rest]=argv;
  if(verb==='help'||argv.includes('--help')){write('agentsam workflows local list | review <distribution-name> | run <distribution-name> [--source <full SHA>] | verify <receipt.json>');return 0;}
  try{
    const repo=git(root,['rev-parse','--show-toplevel']);
    if(verb==='list'){for(const name of Object.keys(expected)) {const {flow}=loadWorkflow(repo,'distribution-'+name);write(flow.workflow_key+' · '+flow.display_name+' · '+flow.steps.length+' steps');}return 0;}
    if(verb==='review'){if(rest.length)throw Error('unexpected_arguments');write(JSON.stringify(loadWorkflow(repo,key),null,2));return 0;}
    if(verb==='verify'){if(!key||rest.length)throw Error('unexpected_arguments');write(JSON.stringify(await verifyLocalDistributionReceipt(key),null,2));return 0;}
    if(verb==='run'){if(rest.length && (rest.length!==2||rest[0]!=='--source'))throw Error('unexpected_arguments');const r=await runDistributionWorkflow({root:repo,key,source:rest[1],write});return r.ok?0:1;}
    throw Error('unknown_local_workflow_command');
  }catch(error){write('Distribution workflow: '+error.message);return 2;}
}
