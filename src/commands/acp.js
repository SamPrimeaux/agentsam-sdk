/** External Agent Client Protocol v1 over stdio. Internal src/acp remains the run control plane. */
import { processError } from '../errors/index.js';
import { isExplicitModelKey } from '../acp/model-key.js';
import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { realpath, stat, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
const CLI = fileURLToPath(new URL('../../bin/agentsam', import.meta.url));
const REGISTRY = 'https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json';
const MAX = 1024 * 1024;
const err = (code, message) => Object.assign(processError(message, { command: 'agentsam acp', reason: [-32700, -32600, -32601, -32602].includes(code) ? 'input_invalid' : 'execution_failed' }), { rpcCode: code });
const fail = (message) => { throw err(-32602, message); };
const clean = (value) => typeof value === 'string' ? value.trim() : '';
const result = (id, value) => ({ jsonrpc:'2.0', id, result:value });
const failure = (id, error) => ({ jsonrpc:'2.0', id, error:{ code:error.rpcCode ?? -32603, message:error.rpcCode ? error.message : 'Agent operation failed. Inspect AgentSam diagnostics.' } });

export function acpRegistryManifest() {
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw processError('A stable registry entry requires a stable package version', { command: 'agentsam acp', reason: 'precondition_failed' });
  return {
    $schema:'https://cdn.agentclientprotocol.com/registry/v1/latest/agent.schema.json',
    id:'agentsam', name:'AgentSam', version:pkg.version,
    description:'Account-aware coding agent with scoped execution and AgentSam runtime receipts.',
    repository:'https://github.com/SamPrimeaux/agentsam-sdk',
    license:pkg.license || 'FSL-1.1-MIT',
    license_url:'https://github.com/SamPrimeaux/agentsam-sdk/blob/main/LICENSE',
    distribution:{ npx:{ package:pkg.name+'@'+pkg.version, args:['acp','serve'] } }
  };
}

export async function fetchAcpRegistry(fetchImpl=fetch) {
  const res=await fetchImpl(REGISTRY,{redirect:'error',signal:AbortSignal.timeout(15000)});
  if (!res.ok) throw processError('ACP registry unavailable: '+res.status, { command: 'agentsam acp', reason: 'transport_unreachable' });
  const data=await res.json();
  const agents=Array.isArray(data)?data:data.agents;
  if (!Array.isArray(agents)) throw processError('Invalid ACP registry response', { command: 'agentsam acp', reason: 'upstream_invalid_response' });
  return agents;
}

// A subprocess keeps all human diagnostics away from the JSON-RPC stdout.
async function cliProcess(args,{cwd,signal,env=process.env}={}) {
  return await new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[CLI,...args],{cwd,env,stdio:['ignore','pipe','pipe'],signal,killSignal:'SIGTERM'});
    let stdout='',stderr='';
    child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');
    child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>MAX*8)child.kill();});
    child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-MAX);});
    child.on('error',reject);
    child.on('close',(code,sig)=>resolve({code,sig,stdout,stderr}));
  });
}

async function workspaceIn(root, value) {
  if (!clean(value) || !path.isAbsolute(value)) fail('cwd must be an absolute workspace directory');
  const resolved=await realpath(value);
  const rel=path.relative(root,resolved);
  if (rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel)||!(await stat(resolved)).isDirectory()) fail('cwd lies outside the explicitly launched workspace');
  return resolved;
}

async function defaultSession(cwd) {
  const {readAccountSession}=await import('../lib/account-session.js');
  const {createLocalSession}=await import('../lib/local-sessions.js');
  const {findCliProjectRoot}=await import('../lib/cli-preferences.js');
  const account=readAccountSession()?.account_id;
  if (!account) throw err(-32000,'AgentSam account login required');
  const projectRoot=findCliProjectRoot(cwd);
  return createLocalSession({cwd,project_root:projectRoot,account_id:account,status:'active'},{projectRoot});
}
async function defaultResume(id,cwd) {
  const {readAccountSession}=await import('../lib/account-session.js');
  const {loadScopedLocalSession}=await import('../lib/local-sessions.js');
  const accountId=readAccountSession()?.account_id;
  if(!accountId)throw err(-32000,'AgentSam account login required');
  const stored=loadScopedLocalSession(id,{cwd,accountId});
  if(!stored||await realpath(stored.cwd)!==cwd)throw err(-32002,'Session not found in this account and working directory');
  return stored;
}
async function defaultPrompt({session,prompt,signal,modelKey=null}) {
  const temp=await mkdtemp(path.join(os.tmpdir(),'agentsam-acp-'));
  try {
    const file=path.join(temp,'prompt.txt');
    await writeFile(file,prompt,{mode:0o600});
    const turn=await cliProcess(['exec','--cwd',session.cwd,'--session-id',session.id,'--prompt-file',file,'--approval-mode','pending',...(modelKey===null?[]:['--model',modelKey]),'--json'],{cwd:session.cwd,signal});
    let payload;
    try { payload=JSON.parse(turn.stdout.trim()); } catch { throw processError('Invalid execution result', { command: 'agentsam acp', reason: 'upstream_invalid_response' }); }
    if (payload.ok!==true) {
      if (payload.approval || payload.status==='pending') throw err(-32001,'Execution awaits approval in AgentSam. No unapproved action was run.');
      throw err(-32603,'AgentSam execution failed; inspect session and run receipts.');
    }
    return payload.output || '';
  } finally {await rm(temp,{recursive:true,force:true});}
}
async function defaultLogin() {
  const auth=await cliProcess(['login','--json']);
  if (auth.code!==0) throw err(-32000,'Sign-in did not complete. Run agentsam login and retry.');
}
export async function serveAcp({input=process.stdin,output=process.stdout,cwd=process.cwd(),createSession=defaultSession,resumeSession=defaultResume,executePrompt=defaultPrompt,authenticate=defaultLogin,modelKey=null}={}) {
  if(modelKey!==null&&!isExplicitModelKey(modelKey))fail('Provide a valid catalog model key');
  const root=await realpath(cwd);
  if (!(await stat(root)).isDirectory()) fail('Invalid workspace');
  const sessions=new Map(), active=new Map(), pending=new Set();
  let initialized=false;
  const emit=msg=>output.write(JSON.stringify(msg)+'\n');
  const dispatch=async(request)=>{
    const hasId=Object.hasOwn(request,'id');
    const {id,method,params={}}=request;
    if(request.jsonrpc!=='2.0'||typeof method!=='string'||(hasId&&typeof id!=='string'&&typeof id!=='number'&&id!==null)){
      emit(failure(id??null,err(-32600,'Invalid request')));return;
    }
    try {
      if(method==='initialize') {
        if(!Number.isInteger(params.protocolVersion))fail('protocolVersion must be an integer');
        initialized=true;
        if(hasId)emit(result(id,{
          protocolVersion:1,agentInfo:{name:'agentsam',title:'AgentSam',version:pkg.version},
          agentCapabilities:{loadSession:false,sessionCapabilities:{resume:{},close:{}},promptCapabilities:{image:false,audio:false,embeddedContext:false},mcpCapabilities:{http:false,sse:false}},
          authMethods:[{id:'agentsam-login',name:'AgentSam login',description:'Sign in through the existing browser login flow'},...(params.clientCapabilities?.auth?.terminal===true?[{id:'terminal-login',name:'Sign in in terminal',type:'terminal',args:['--login']}]:[])]
        }));
        return;
      }
      if(!initialized)throw err(-32600,'Initialize first');
      if(method==='authenticate'){
        if(params.methodId!=='agentsam-login')fail('Unknown authentication method');
        await authenticate();if(hasId)emit(result(id,{}));return;
      }
      if(method==='session/new'||method==='session/resume'){
        if(params.additionalDirectories?.length||params.systemPrompt||params.configOptions?.length)fail('Additional roots and session configuration overrides are not advertised');
        if(params.mcpServers?.length)fail('Configure MCP servers in AgentSam before connecting; client-supplied servers are not automatically trusted');
        const directory=await workspaceIn(root,params.cwd);
        const resuming=method==='session/resume';
        if(resuming&&(!clean(params.sessionId)||active.has(params.sessionId)))fail('Session ID missing or active');
        const session=resuming?await resumeSession(params.sessionId,directory):await createSession(directory);
        if(!session?.id)throw processError('Session was not created', { command: 'agentsam acp', reason: 'execution_failed' });
        sessions.set(session.id,{...session,cwd:directory});
        if(hasId)emit(result(id,resuming?{}:{sessionId:session.id}));return;
      }
      if(method==='session/close'){
        active.get(params.sessionId)?.abort();
        sessions.delete(params.sessionId);
        if(hasId)emit(result(id,{}));return;
      }
      if(method==='session/cancel'){
        active.get(params.sessionId)?.abort();
        return;
      }
      if(method==='session/prompt'){
        const session=sessions.get(params.sessionId);
        if(!session)fail('Unknown session');
        if(active.has(session.id))fail('Session is already processing a prompt');
        if(!Array.isArray(params.prompt)||!params.prompt.length||params.prompt.some(x=>x.type!=='text'||typeof x.text!=='string'))fail('Only text prompt parts are supported');
        const prompt=params.prompt.map(x=>x.text).join('\n');
        if(!prompt.trim()||prompt.length>200000)fail('Prompt must contain 1–200000 text characters');
        const controller=new AbortController();active.set(session.id,controller);
        try{
          const text=await executePrompt({session,prompt,signal:controller.signal,...(modelKey===null?{}:{modelKey})});
          if(!controller.signal.aborted&&text)emit({jsonrpc:'2.0',method:'session/update',params:{sessionId:session.id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:String(text)}}}});
          if(hasId)emit(result(id,{stopReason:controller.signal.aborted?'cancelled':'end_turn'}));
        }catch(error){
          if(controller.signal.aborted){if(hasId)emit(result(id,{stopReason:'cancelled'}));}
          else throw error;
        }finally{active.delete(session.id);}
        return;
      }
      throw err(-32601,'Method not supported');
    }catch(error){if(hasId)emit(failure(id,error));}
  };
  const lines=createInterface({input,crlfDelay:Infinity});
  for await(const line of lines){
    if(!line.trim())continue;
    if(line.length>MAX){emit(failure(null,err(-32600,'Message too large')));continue;}
    let req;
    try{req=JSON.parse(line);}catch{emit(failure(null,err(-32700,'Parse error')));continue;}
    if(!req||Array.isArray(req)||typeof req!=='object'){emit(failure(null,err(-32600,'Invalid request')));continue;}
    const task=dispatch(req);pending.add(task);task.finally(()=>pending.delete(task));
  }
  for(const controller of active.values())controller.abort();
  await Promise.allSettled(pending);
}

// A local subprocess is a trust boundary. Never copy AgentSam's credentials to it.
export function externalAgentEnv(env=process.env,names=[]) {
  const allow=new Set(['PATH','HOME','USERPROFILE','USER','LOGNAME','SHELL','TMPDIR','TEMP','TMP','LANG','LC_ALL','TERM','SystemRoot','ComSpec','PATHEXT',...names]);
  return Object.fromEntries(Object.entries(env).filter(([k,v])=>allow.has(k)&&typeof v==='string'));
}

export async function promptExternalAcp({command,args=[],cwd=process.cwd(),prompt,env=externalAgentEnv(),onUpdate=()=>{},signal}) {
  if(!clean(command)||!clean(prompt))fail('External program and prompt required');
  const child=spawn(command,args,{cwd,env,stdio:['pipe','pipe','pipe'],shell:false,signal});
  let seq=0,closed=false;
  const pending=new Map();
  const send=value=>child.stdin.write(JSON.stringify(value)+'\n');
  const close=error=>{closed=true;for(const p of pending.values()){clearTimeout(p.timer);p.reject(error);}pending.clear();};
  child.on('error',close);child.on('close',()=>close(processError('External ACP agent disconnected', { command: 'agentsam acp', reason: 'transport_unreachable' })));
  child.stdin.on('error',close);
  // Drain stderr without leaking external-agent credentials into the user's terminal.
  child.stderr.resume();
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity});
  lines.on('line',line=>{
    try{
      if(line.length>MAX)throw processError('ACP message too large', { command: 'agentsam acp', reason: 'process_output_limit' });
      const msg=JSON.parse(line);
      if(msg.jsonrpc!=='2.0')throw processError('Invalid ACP frame', { command: 'agentsam acp', reason: 'upstream_invalid_response' });
      if(msg.method){
        if(msg.method==='session/update'&&!Object.hasOwn(msg,'id'))onUpdate(msg.params);
        else if(Object.hasOwn(msg,'id')){
          // Untrusted external agent requests cannot grant local permissions.
          if(msg.method==='session/request_permission')send(result(msg.id,{outcome:{outcome:'cancelled'}}));
          else send(failure(msg.id,err(-32601,'Client capability not granted')));
        }
        return;
      }
      const item=pending.get(msg.id);
      if(!item)return;
      pending.delete(msg.id);clearTimeout(item.timer);
      if(msg.error)item.reject(err(msg.error.code||-32603,String(msg.error.message||'ACP request failed')));
      else item.resolve(msg.result);
    }catch(error){close(error);child.kill();}
  });
  function call(method,params,timeout=120000){
    if(closed)return Promise.reject(processError('External ACP agent disconnected', { command: 'agentsam acp', reason: 'transport_unreachable' }));
    const id=++seq;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{pending.delete(id);reject(processError('ACP '+method+' timeout', { command: 'agentsam acp', reason: 'execution_timeout' }));child.kill();},timeout);
      pending.set(id,{resolve,reject,timer});
      send({jsonrpc:'2.0',id,method,params});
    });
  }
  try{
    const init=await call('initialize',{protocolVersion:1,clientCapabilities:{fs:{readTextFile:false,writeTextFile:false},terminal:false},clientInfo:{name:'agentsam',version:pkg.version}},15000);
    if(init?.protocolVersion!==1)throw processError('External agent does not support ACP v1', { command: 'agentsam acp', reason: 'unsupported_operation' });
    const session=await call('session/new',{cwd:await realpath(cwd),mcpServers:[]});
    if(!clean(session?.sessionId))throw processError('External agent did not create a session', { command: 'agentsam acp', reason: 'upstream_invalid_response' });
    const turn=await call('session/prompt',{sessionId:session.sessionId,prompt:[{type:'text',text:prompt}]},2147483647);
    return {agent: init.agentInfo,sessionId:session.sessionId,stopReason:turn.stopReason};
  }finally{lines.close();child.stdin.end();child.kill();}
}
export function registryLaunchPlan(agent) {
  const version=clean(agent?.version);
  if(!/^\d+\.\d+\.\d+$/.test(version))fail('Registry entry lacks a stable version');
  for(const kind of ['npx','uvx']){
    const row=agent.distribution?.[kind];if(!row)continue;
    let packageName=clean(row.package);
    if(kind==='npx'){
      const match=/^((?:@[a-z0-9_.-]+\/)?[a-z0-9_.-]+)(?:@(\d+\.\d+\.\d+))?$/i.exec(packageName);
      if(!match||match[1].startsWith('-'))fail('Registry package is not a safe pinned npm package');
      packageName=match[1]+'@'+(match[2]||version);
    }else{
      const match=/^([a-z0-9][a-z0-9_.-]*)(?:==(\d+\.\d+\.\d+))?$/i.exec(packageName);
      if(!match)fail('Registry package is not a safe pinned Python package');
      packageName=match[1]+'=='+(match[2]||version);
    }
    if(row.args&&!Array.isArray(row.args)||row.args?.some(x=>typeof x!=='string'))fail('Invalid registry arguments');
    const env={};
    for(const [key,val] of Object.entries(row.env||{})){
      if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)||typeof val!=='string'||/^(PATH|HOME|SHELL|USERPROFILE|NODE_OPTIONS|NPM_CONFIG_.*|LD_.*|DYLD_.*|PYTHON.*|BASH_ENV|ENV|.*PROXY|SSL_CERT_.*|AGENTSAM_.*)$/i.test(key))fail('Registry environment requires explicit manual review: '+key);
      env[key]=val;
    }
    return {kind,command:kind,args:[...(kind==='npx'?['--yes']:[]),packageName,...(row.args||[])],env};
  }
  const platform=process.platform==='darwin'?'darwin':process.platform==='win32'?'windows':process.platform;
  const arch=process.arch==='arm64'?'aarch64':process.arch==='x64'?'x86_64':process.arch;
  const target=agent.distribution?.binary?.[platform+'-'+arch];
  if(target)return {kind:'binary',target,manual:true};
  fail('No compatible registry distribution');
}
const HELP = [
  'AgentSam · Agent Client Protocol (ACP v1)',
  'Connect a coding agent to an editor or another ACP client.',
  '',
  '  Browse agents:',
  '    agentsam acp registry',
  '    agentsam acp registry --json',
  '',
  '  Use AgentSam as an agent (stdio; the editor launches this command):',
  '    agentsam acp serve',
  '    agentsam acp serve --model <catalog-model-key>   (operator-selected model)',
  '    agentsam acp serve --login',
  '    agentsam acp serve --login --github',
  '    agentsam acp serve --login --google',
  '    agentsam acp manifest',
  '',
  '  Prompt a trusted, already installed ACP agent:',
  '    agentsam acp connect --trust-agent --prompt "Describe this workspace" -- agentsam acp serve',
  '    Replace the program after -- with your reviewed ACP executable and its arguments.',
  '',
  '  Install and launch a registry agent (review the registry entry first):',
  '    agentsam acp registry <id>',
  '    agentsam acp launch <id> --trust-agent --install --prompt "Describe this workspace"',
  '',
  '  No external executable is silently installed; your platform credentials are not forwarded.',
  '',
].join('\n');
export async function runAcp(argv=[],options={}){
  const write=options.write||((s)=>process.stdout.write(s));
  const sub=argv[0]||'help';
  if(sub==='help'||argv.includes('--help')||argv.includes('-h')){write(HELP);return 0;}
  if(sub==='serve'){
    if(argv[1]==='--login'){await (options.loginImpl || (await import('./account-auth.js')).runLogin)(argv.slice(2));return 0;}
    let modelKey=options.modelKey??null;
    for(let i=1;i<argv.length;i++){
      if(argv[i]==='--model'&&i+1<argv.length&&modelKey===null)modelKey=argv[++i];
      else if(!['--non-interactive','--quiet','--no-color'].includes(argv[i]))fail('Unknown ACP serve option');
    }
    await serveAcp({...options,modelKey});return 0;
  }
  if(sub==='manifest'||sub==='registry'){
    const positional=argv.slice(1).filter(x=>x!=='--json');
    if(positional.length>(sub==='registry'?1:0)||positional.some(x=>x.startsWith('-')))fail('Unknown ACP option');
    let v=sub==='manifest'?acpRegistryManifest():await fetchAcpRegistry(options.fetchImpl);
    if(sub==='registry'&&positional[0]){
      v=v.find(x=>x.id===positional[0]);if(!v)fail('Agent not found in ACP registry');
    }
    if(sub==='manifest'||argv.includes('--json')||!Array.isArray(v))write(JSON.stringify(v,null,2)+'\n');
    else write(v.map(x=>String(x.id)+'  '+String(x.name)+'  '+String(x.version)).join('\n')+'\n');
    return 0;
  }
  if(sub==='launch'){
    const id=argv[1];let prompt='',trusted=false,install=false,json=false;
    for(let i=2;i<argv.length;i++){
      if(argv[i]==='--trust-agent')trusted=true;
      else if(argv[i]==='--install')install=true;
      else if(argv[i]==='--json')json=true;
      else if(argv[i]==='--prompt'&&i+1<argv.length)prompt=argv[++i];
      else fail('Unknown ACP launch option');
    }
    if(!id||!trusted||!install||!prompt.trim())fail('Registry launch requires --trust-agent --install and --prompt. The package will execute locally.');
    const agent=(await fetchAcpRegistry(options.fetchImpl)).find(a=>a.id===id);
    if(!agent)fail('Agent not found in ACP registry');
    const plan=registryLaunchPlan(agent);
    if(plan.manual)fail('Binary distribution: verify the registry archive checksum, install it explicitly, then use acp connect --trust-agent -- <program>');
    const updates=[];
    const data=await promptExternalAcp({command:plan.command,args:plan.args,cwd:options.cwd||process.cwd(),prompt,env:{...externalAgentEnv(),...plan.env},onUpdate:p=>{if(json)updates.push(p);else if(p?.update?.sessionUpdate==='agent_message_chunk')write(p.update.content?.text||'');}});
    write(json?JSON.stringify({...data,updates},null,2)+'\n':'\n');return 0;
  }
  if(sub==='connect'){
    const sep=argv.indexOf('--');
    if(sep<0||!argv[sep+1])fail('Use -- followed by the trusted program and its arguments');
    const opts=argv.slice(1,sep);let prompt='',trusted=false,json=false;
    for(let i=0;i<opts.length;i++){
      if(opts[i]==='--trust-agent')trusted=true;
      else if(opts[i]==='--json')json=true;
      else if(opts[i]==='--prompt'&&i+1<opts.length)prompt=opts[++i];
      else fail('Unknown ACP connect option: '+opts[i]);
    }
    if(!trusted||!prompt.trim())fail('--trust-agent and --prompt are required');
    const updates=[];
    const data=await promptExternalAcp({command:argv[sep+1],args:argv.slice(sep+2),cwd:options.cwd||process.cwd(),prompt,onUpdate:p=>{if(json)updates.push(p);else if(p?.update?.sessionUpdate==='agent_message_chunk')write(p.update.content?.text||'');}});
    write(json?JSON.stringify({...data,updates},null,2)+'\n':'\n');return 0;
  }
  fail('Unknown ACP command: '+sub);
}
