/** Agent2Agent 1.0 JSON-RPC adapter over the existing authenticated AgentSam run authority. */
import { processError } from '../errors/index.js';
import { isExplicitModelKey } from '../acp/model-key.js';
import http from 'node:http';
import { randomUUID, createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { readFileSync } from 'node:fs';
const pkg=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8'));
const CARD='/.well-known/agent-card.json';
const VERSION='1.0';
const MAX=1024*1024;
const SOURCE='agentsam-a2a';
const clean=v=>typeof v==='string'?v.trim():'';
const error=(rpcCode,message)=>Object.assign(processError(message, { command: 'agentsam a2a', reason: [-32700, -32600, -32601, -32602].includes(rpcCode) ? 'input_invalid' : 'execution_failed' }),{rpcCode});
const invalid=message=>{throw error(-32602,message);};
const unknown=()=>error(-32001,'Task not found');
function assertDedicatedCredential(token) {
  if (typeof token === 'string' && /^(aak_|brk_)/.test(token.trim())) {
    throw processError('Use a resource-specific A2A credential, not a platform account or bridge key', { command: 'agentsam a2a', reason: 'input_invalid' });
  }
}
const hash=s=>createHash('sha256').update(s).digest('hex');
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const states=new Set(['UNSPECIFIED','SUBMITTED','WORKING','COMPLETED','FAILED','CANCELED','INPUT_REQUIRED','REJECTED','AUTH_REQUIRED'].map(s=>'TASK_STATE_'+s));
const terminal=s=>['TASK_STATE_COMPLETED','TASK_STATE_FAILED','TASK_STATE_CANCELED','TASK_STATE_REJECTED'].includes(s);
const settled=s=>terminal(s)||['TASK_STATE_INPUT_REQUIRED','TASK_STATE_AUTH_REQUIRED'].includes(s);

export function safeA2aUrl(input){
  let url;
  try{url=new URL(input);}catch{invalid('A valid HTTPS or loopback HTTP URL is required');}
  if(url.username||url.password||url.hash)invalid('URL credentials or fragments are not allowed');
  if(url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname)))invalid('HTTPS is required except for local loopback HTTP');
  return url;
}
export function makeAgentCard(endpoint,{historicalList=true}={}){
  return {name:'AgentSam',description:'Account-authorized engineering agent; delegates through existing AgentSam runs and receipts. '+(historicalList?'ListTasks reads account-scoped history when supported by the control plane.':'ListTasks includes only tasks observed by this running service, not complete account history.'),
    version:pkg.version,supportedInterfaces:[{url:safeA2aUrl(endpoint).href,protocolBinding:'JSONRPC',protocolVersion:VERSION}],
    capabilities:{streaming:true,pushNotifications:false,extendedAgentCard:false},
    securitySchemes:{bearer:{httpAuthSecurityScheme:{scheme:'Bearer'}}},securityRequirements:[{schemes:{bearer:{list:[]}}}],
    defaultInputModes:['text/plain'],defaultOutputModes:['text/plain'],
    skills:[{id:'engineering',name:'Engineering task',description:'Execute a scoped AgentSam engineering task and retrieve run output.',tags:['coding','engineering'],inputModes:['text/plain'],outputModes:['text/plain']}]
  };
}
export async function discoverA2a(input,{fetchImpl=fetch}={}){
  const source=safeA2aUrl(input);
  const cardUrl=source.pathname.endsWith('.json')?source:new URL(CARD,source.origin);
  const res=await fetchImpl(cardUrl,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{accept:'application/json'}});
  if(!res.ok)throw processError('Agent Card request failed: '+res.status, { command: 'agentsam a2a', reason: 'transport_unreachable' });
  const card=await res.json();
  if(!clean(card.name)||!Array.isArray(card.supportedInterfaces)||!card.supportedInterfaces.some(i=>i.protocolBinding==='JSONRPC'&&i.protocolVersion===VERSION))throw processError('Agent Card does not advertise A2A 1.0 JSON-RPC', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
  for(const iface of card.supportedInterfaces)safeA2aUrl(iface.url);
  return card;
}
export async function callA2a(url,method,params,{token=process.env.AGENTSAM_A2A_CLIENT_TOKEN,fetchImpl=fetch,onEvent=()=>{},signal}={}){
  const endpoint=safeA2aUrl(url);const id=randomUUID();
  const stream=['SendStreamingMessage','SubscribeToTask'].includes(method);
  const headers={'content-type':'application/json','accept':stream?'text/event-stream':'application/json','A2A-Version':VERSION};
  assertDedicatedCredential(token);
  if(token)headers.authorization='Bearer '+token;
  const res=await fetchImpl(endpoint,{method:'POST',redirect:'error',signal,headers,body:JSON.stringify({jsonrpc:'2.0',id,method,params})});
  if(!res.ok)throw processError('A2A endpoint returned HTTP '+res.status, { command: 'agentsam a2a', reason: 'transport_unreachable' });
  const unwrap=value=>{
    if(value?.jsonrpc!=='2.0'||value.id!==id)throw processError('Invalid A2A response', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
    if(value.error)throw error(value.error.code,String(value.error.message||'A2A request failed'));
    if(!Object.hasOwn(value,'result'))throw processError('Missing A2A result', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
    return value.result;
  };
  if(!stream)return unwrap(await res.json());
  if(!res.body||!res.headers.get('content-type')?.includes('text/event-stream'))throw processError('Expected A2A event stream', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
  const decoder=new TextDecoder();let buffer='',last;
  for await(const chunk of res.body){
    buffer+=decoder.decode(chunk,{stream:true});
    if(buffer.length>MAX*8)throw processError('A2A event too large', { command: 'agentsam a2a', reason: 'process_output_limit' });
    let match;
    while((match=/\r?\n\r?\n/.exec(buffer))){
      const raw=buffer.slice(0,match.index);buffer=buffer.slice(match.index+match[0].length);
      const data=raw.split(/\r?\n/).filter(l=>l.startsWith('data:')).map(l=>l.slice(5).trimStart()).join('\n');
      if(!data)continue;
      last=unwrap(JSON.parse(data));onEvent(last);
    }
  }
  if(buffer.trim()||last===undefined)throw processError('Incomplete A2A event stream', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
  return last;
}

function statusOf(run){
  const states={queued:'SUBMITTED',pending:'SUBMITTED',running:'WORKING',waiting_child:'WORKING',awaiting_approval:'INPUT_REQUIRED',completed:'COMPLETED',failed:'FAILED',cancelled:'CANCELED',canceled:'CANCELED',timed_out:'FAILED',partial:'FAILED'};
  return 'TASK_STATE_'+(states[run.status]||'UNSPECIFIED');
}
function outputArtifact(receipt,id){
  if(!receipt?.execution?.result)return [];
  const payload=receipt.execution.result;
  // Expose only agent output, not raw queue evidence/credentials.
  const output=[payload.output,payload.output_text,payload.result?.output,payload.result?.output_text].find(x=>typeof x==='string');
  return output===undefined?[]:[{artifactId:id+'-output',name:'Agent output',parts:[{text:output}]}];
}
export function taskFromRun(run,receipt){
  const state=statusOf(run);
  const time=run.updatedAt||run.completedAt||run.createdAt;
  const status={state,...(time&&Number.isFinite(new Date(time).getTime())?{timestamp:new Date(time).toISOString()}:{})};
  if(state==='TASK_STATE_INPUT_REQUIRED')status.message={messageId:run.id+'-approval',role:'ROLE_AGENT',parts:[{text:'AgentSam approval required. Review pending permissions in AgentSam.'}]};
  return {id:run.id,contextId:run.conversationId||run.id,status,artifacts:outputArtifact(receipt,run.id),...(run.cancelRequested?{metadata:{cancelRequested:true}}:{})};
}
function safeEq(a,b){const aa=Buffer.from(a),bb=Buffer.from(b);return aa.length===bb.length&&timingSafeEqual(aa,bb);}
async function parseBody(req){
  let size=0;const chunks=[];
  for await(const chunk of req){size+=chunk.length;if(size>MAX)throw error(-32600,'Request too large');chunks.push(chunk);}
  try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}
  catch{throw error(-32700,'Invalid JSON');}
}
function json(res,value,status=200){
  res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});res.end(JSON.stringify(value));
}
const result=(id,value)=>({jsonrpc:'2.0',id,result:value});
const failure=(id,e)=>({jsonrpc:'2.0',id:id??null,error:{code:e.rpcCode??-32603,message:e.rpcCode?e.message:'AgentSam run operation failed. Inspect account and runtime diagnostics.'}});

export function createA2aServer({client,token,endpoint,modelKey=null,pollMs=500,runListLimit=1000,waitTimeoutMs=60000}={}){
  if(modelKey!==null&&!isExplicitModelKey(modelKey))invalid('Provide a valid catalog model key');
  if(!client||typeof client.start!=='function'||typeof client.getRun!=='function')throw new TypeError('Authorized AgentSam run client required');
  assertDedicatedCredential(token);
  if(typeof token!=='string'||token.length<32)throw processError('Set AGENTSAM_A2A_TOKEN to a dedicated service credential of at least 32 characters', { command: 'agentsam a2a', reason: 'auth_missing', hints: { next: 'Set AGENTSAM_A2A_TOKEN to a dedicated service credential.' } });
  if(!Number.isInteger(runListLimit)||runListLimit<1||runListLimit>10000)throw new RangeError('runListLimit must be 1–10000');
  const scope=createHmac('sha256',token).update('agentsam-a2a-service-v1').digest('hex').slice(0,24);
  const prefix='arun_a2a_'+scope+'_';
  const known=new Map(), launches=new Map();
  function remember(id,fingerprint){
    if(known.has(id)){if(fingerprint)known.set(id,fingerprint);return;}
    if(known.size>=runListLimit)known.delete(known.keys().next().value);
    known.set(id,fingerprint||null);
  }
  async function authorizedRun(id){
    if(!clean(id))invalid('Task id required');
    if(!id.startsWith(prefix)||!(/^[a-f0-9]{32}$/).test(id.slice(prefix.length)))throw unknown();
    let run;
    try{run=await client.getRun(id);}catch(e){if(e?.status===404||e?.code==='run_not_found')throw unknown();throw e;}
    if(!run||run.sourceClient!==SOURCE||run.surface!=='a2a')throw unknown();
    return run;
  }
  async function get(id,includeArtifacts=true){
    const run=await authorizedRun(id);
    remember(id);
    const receipt=includeArtifacts&&terminal(statusOf(run))&&typeof client.receipt==='function'?await client.receipt(id):null;
    return taskFromRun(run,receipt);
  }
  async function verifyReplay(run,objective,context,fingerprint){
    if(modelKey!==null&&run.modelKey!==modelKey)invalid('messageId already used with a different model; use a new messageId');
    const cached=known.get(run.id);
    if(cached){if(cached!==fingerprint)invalid('messageId already used for different content or context');return;}
    if(typeof client.events!=='function')invalid('Cannot verify replay; use a new messageId');
    const response=await client.events(run.id,{limit:1});
    const first=(Array.isArray(response)?response:response?.events)?.find(e=>(e.eventType||e.event_type)==='run.created');
    if(!first||first.evidence?.objective!==objective||(run.conversationId||null)!==context)invalid('messageId already used for different content or context');
  }
  async function start(params){
    const m=params?.message;
    if(!object(m)||!clean(m.messageId)||m.messageId.length>512||m.role!=='ROLE_USER'||!Array.isArray(m.parts)||!m.parts.length||m.parts.some(p=>!object(p)))invalid('A2A user message requires messageId and parts');
    if(m.parts.some(p=>typeof p.text!=='string'||Object.hasOwn(p,'file')||Object.hasOwn(p,'data')||p.mediaType&&p.mediaType!=='text/plain'))throw error(-32005,'Only text/plain message parts are supported');
    if(m.taskId){await authorizedRun(m.taskId);throw error(-32004,'Task continuation is not supported by this execution lane; send a new message in its context');}
    if(m.referenceTaskIds!==undefined&&(!Array.isArray(m.referenceTaskIds)||m.referenceTaskIds.length))invalid('Task references are not supported; send a message in its context');
    const objective=m.parts.map(p=>p.text).join('\n').trim();
    if(!objective||objective.length>12000||objective.startsWith('--'))invalid('Message must contain 1–12000 text characters and not start with --');
    const cfg=params.configuration;
    if(cfg!==undefined&&!object(cfg))invalid('Invalid message configuration');
    if(cfg?.taskPushNotificationConfig)throw error(-32003,'Push notifications are not supported');
    if(cfg?.returnImmediately!==undefined&&typeof cfg.returnImmediately!=='boolean')invalid('returnImmediately must be boolean');
    if(cfg?.acceptedOutputModes!==undefined&&(!Array.isArray(cfg.acceptedOutputModes)||cfg.acceptedOutputModes.some(x=>typeof x!=='string')))invalid('Invalid acceptedOutputModes');
    if(cfg?.acceptedOutputModes?.length&&!cfg.acceptedOutputModes.includes('text/plain'))throw error(-32005,'Only text/plain is supported');
    let context=null;
    if(m.contextId!==undefined){const prior=await authorizedRun(m.contextId);context=prior.conversationId||prior.id;}
    const runId=prefix+hash(m.messageId).slice(0,32);
    const fingerprint=hash(JSON.stringify(modelKey===null?[objective,context]:[objective,context,modelKey]));
    const inflight=launches.get(runId);
    if(inflight){
      if(inflight.fingerprint!==fingerprint)invalid('messageId already used for different content or context');
      return inflight.work;
    }
    const work=(async()=>{
      try{
        const existing=await authorizedRun(runId);
        await verifyReplay(existing,objective,context,fingerprint);
        remember(runId,fingerprint);return {id:existing.id};
      }catch(e){if(e.rpcCode!==-32001)throw e;}
      try{
        const started=await client.start({run_id:runId,conversation_id:context,objective,source_client:SOURCE,surface:'a2a',...(modelKey===null?{}:{model_key:modelKey,selected_by:'manual'})});
        if(started.run_id!==runId)throw processError('Unexpected run identity', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
      }catch(e){
        // Concurrent servers may race to insert the same durable id.
        let existing;
        try{existing=await authorizedRun(runId);}catch{throw e;}
        await verifyReplay(existing,objective,context,fingerprint);
      }
      remember(runId,fingerprint);return{id:runId};
    })();
    launches.set(runId,{work,fingerprint});
    try{return await work;}finally{launches.delete(runId);}
  }
  async function wait(id,res){
    const deadline=Date.now()+waitTimeoutMs;
    for(;;){
      const task=await get(id);
      if(settled(task.status.state))return task;
      if(res.destroyed)throw processError('Client disconnected', { command: 'agentsam a2a', reason: 'cancelled' });
      if(Date.now()>=deadline)throw error(-32603,'Task still running; use task list or task get to check its state');
      await sleep(pollMs);
    }
  }
  async function stream(id,requestId,res,initial=null,stopOnInput=true){
    let task=initial||await get(id);
    res.writeHead(200,{'content-type':'text/event-stream','cache-control':'no-cache','connection':'keep-alive'});
    const emit=data=>res.write('data: '+JSON.stringify(result(requestId,data))+'\n\n');
    emit({task});
    let state=JSON.stringify(task.status),artifactCount=task.artifacts.length;
    while(!(stopOnInput?settled(task.status.state):terminal(task.status.state))&&!res.destroyed){
      await sleep(pollMs);
      if(res.destroyed)break;
      const next=await get(id);
      if(JSON.stringify(next.status)!==state){state=JSON.stringify(next.status);emit({statusUpdate:{taskId:id,contextId:next.contextId,status:next.status}});}
      for(let i=artifactCount;i<next.artifacts.length;i++)emit({artifactUpdate:{taskId:id,contextId:next.contextId,artifact:next.artifacts[i],lastChunk:true}});
      artifactCount=next.artifacts.length;task=next;
    }
    if(!res.destroyed)res.end();
  }
  return http.createServer(async(req,res)=>{
    let id=null;
    try{
      if(req.method==='GET'&&req.url===CARD){
        const address=endpoint||'http://127.0.0.1:'+req.socket.localPort+'/a2a';
        return json(res,makeAgentCard(address,{historicalList:typeof client.listRuns==='function'}));
      }
      if(req.method!=='POST'||req.url!=='/a2a'){return json(res,{error:'Not found'},404);}
      if(!safeEq(req.headers.authorization||'','Bearer '+token)){
        res.setHeader('www-authenticate','Bearer');return json(res,{error:'Authentication required'},401);
      }
      if(req.headers['a2a-version']&&req.headers['a2a-version']!==VERSION)throw error(-32009,'Supported A2A version is 1.0');
      if(!/^application\/(?:json|a2a\+json)(?:;|$)/i.test(req.headers['content-type']||''))return json(res,{error:'Expected application/json'},415);
      const rpc=await parseBody(req);id=rpc?.id;
      if(!rpc||rpc.jsonrpc!=='2.0'||id==null||!['string','number'].includes(typeof id)||typeof rpc.method!=='string')throw error(-32600,'Invalid JSON-RPC request');
      const p=rpc.params??{};
      if(!object(p))invalid('Invalid method parameters');
      if(p.tenant!==undefined&&p.tenant!=='')invalid('Tenant selector is not supported');
      if(rpc.method==='SendMessage'||rpc.method==='SendStreamingMessage'){
        const {id:taskId}=await start(p);
        if(rpc.method==='SendStreamingMessage')return await stream(taskId,id,res);
        const task=p.configuration?.returnImmediately?await get(taskId):await wait(taskId,res);
        return json(res,result(id,{task}));
      }
      if(rpc.method==='GetTask'){
        if(p.historyLength!==undefined&&(!Number.isInteger(p.historyLength)||p.historyLength<0))invalid('Invalid historyLength');
        return json(res,result(id,await get(p.id)));
      }
      if(rpc.method==='CancelTask'){
        const current=await get(p.id);
        if(current.status.state==='TASK_STATE_CANCELED')return json(res,result(id,current));
        if(terminal(current.status.state))throw error(-32002,'Task cannot be canceled');
        await client.cancel(p.id);
        return json(res,result(id,await get(p.id)));
      }
      if(rpc.method==='SubscribeToTask'){
        const current=await get(p.id);
        if(terminal(current.status.state))throw error(-32004,'Task already terminal');
        return await stream(p.id,id,res,current,false);
      }
      if(rpc.method==='ListTasks'){
        const size=p.pageSize??50;
        if(!Number.isInteger(size)||size<1||size>100)invalid('pageSize must be 1–100');
        if(p.pageToken!==undefined&&typeof p.pageToken!=='string')invalid('Invalid page token');
        const offset=p.pageToken?Number(p.pageToken):0;
        if(p.status!==undefined&&!states.has(p.status))invalid('Invalid task state');
        if(p.statusTimestampAfter!==undefined&&(typeof p.statusTimestampAfter!=='string'||!Number.isFinite(Date.parse(p.statusTimestampAfter))))invalid('Invalid statusTimestampAfter');
        if(p.includeArtifacts!==undefined&&typeof p.includeArtifacts!=='boolean')invalid('includeArtifacts must be boolean');
        if(p.historyLength!==undefined&&(!Number.isInteger(p.historyLength)||p.historyLength<0))invalid('Invalid historyLength');
        if(typeof client.listRuns==='function'){
          const storageStates={TASK_STATE_SUBMITTED:'queued',TASK_STATE_WORKING:'running,waiting_child',TASK_STATE_COMPLETED:'completed',TASK_STATE_FAILED:'failed,timed_out,partial',TASK_STATE_CANCELED:'cancelled',TASK_STATE_INPUT_REQUIRED:'awaiting_approval'};
          if(p.status&&!storageStates[p.status])return json(res,result(id,{tasks:[],nextPageToken:'',pageSize:size,totalSize:0}));
          if(p.pageToken&&(!p.pageToken.startsWith(prefix)||!(/^[a-f0-9]{32}$/).test(p.pageToken.slice(prefix.length))))invalid('Invalid page token');
          if(p.contextId!==undefined&&(!clean(p.contextId)||!p.contextId.startsWith(prefix)))invalid('Invalid contextId');
          let listing;
          try{listing=await client.listRuns({sourceClient:SOURCE,surface:'a2a',idPrefix:prefix,contextId:p.contextId??null,status:storageStates[p.status]||null,statusTimestampAfter:p.statusTimestampAfter?Date.parse(p.statusTimestampAfter):null,limit:size,cursor:p.pageToken||null});}
          catch(e){if([404,405,501].includes(e?.status))throw error(-32004,'Historical ListTasks requires an updated AgentSam control plane');if(e?.status===400)invalid('Invalid list parameters');throw e;}
          if(!Array.isArray(listing?.runs)||!Number.isSafeInteger(listing.totalSize)||typeof listing.nextCursor!=='string')throw processError('Invalid control plane run listing', { command: 'agentsam a2a', reason: 'upstream_invalid_response' });
          const tasks=[];
          for(const run of listing.runs){
            if(!run?.id?.startsWith(prefix)||run.sourceClient!==SOURCE||run.surface!=='a2a')throw processError('Unexpected run scope', { command: 'agentsam a2a', reason: 'permission_denied' });
            const task=p.includeArtifacts?await get(run.id):taskFromRun(run,null);
            if(!p.includeArtifacts)delete task.artifacts;
            tasks.push(task);
          }
          return json(res,result(id,{tasks,nextPageToken:listing.nextCursor,pageSize:size,totalSize:listing.totalSize}));
        }
        if(p.pageToken&&!/^\d+$/.test(p.pageToken)||!Number.isSafeInteger(offset)||offset<0)invalid('Invalid page token');
        const tasks=[];
        for(const k of [...known.keys()]){try{const task=await get(k,false);if(p.contextId&&task.contextId!==p.contextId||p.status&&task.status.state!==p.status)continue;
          if(p.statusTimestampAfter&&!(Date.parse(task.status.timestamp||'')>Date.parse(p.statusTimestampAfter)))continue;
          delete task.artifacts;tasks.push(task);
        }catch(e){if(e.rpcCode!==-32001)throw e;}}
        const page=tasks.slice(offset,offset+size);
        if(p.includeArtifacts)for(let i=0;i<page.length;i++)page[i]=await get(page[i].id);
        return json(res,result(id,{tasks:page,nextPageToken:offset+size<tasks.length?String(offset+size):'',pageSize:size,totalSize:tasks.length}));
      }
      if(/PushNotification/.test(rpc.method))throw error(-32003,'Push notifications are not supported');
      if(rpc.method==='GetExtendedAgentCard')throw error(-32004,'Extended Agent Card is not supported');
      throw error(-32601,'Method not supported');
    }catch(e){if(!res.headersSent)json(res,failure(id,e));else if(!res.destroyed)res.end('data: '+JSON.stringify(failure(id,e))+'\n\n');}
  });
}

const LOCAL_ENDPOINT = 'http://127.0.0.1:8788/a2a';
const HELP = [
  'AgentSam · Agent-to-Agent (A2A 1.0)',
  'Delegate tasks to another agent and follow their progress.',
  '',
  '  Local service (two terminals; same dedicated A2A credential):',
  '    agentsam a2a serve',
  '    agentsam a2a discover --local',
  '    agentsam a2a task list --local',
  '    agentsam a2a send --local --prompt "Describe this workspace" --async',
  '    agentsam a2a task get --local <task-id>',
  '    agentsam a2a task watch --local <task-id>',
  '    agentsam a2a task cancel --local <task-id>',
  '',
  '  Remote agent (use its HTTPS endpoint and resource-specific client credential):',
  '    agentsam a2a discover <origin-or-card-url>',
  '    agentsam a2a send <endpoint> --prompt "Describe the task"',
  '    agentsam a2a send <endpoint> --prompt "Describe the task" --stream',
  '    agentsam a2a send <endpoint> --prompt "Describe the task" --async',
  '    agentsam a2a task list <endpoint>',
  '    agentsam a2a task get <endpoint> <task-id>',
  '    agentsam a2a task watch <endpoint> <task-id>',
  '    agentsam a2a task cancel <endpoint> <task-id>',
  '',
  '  Authentication:',
  '    The run control plane uses your AgentSam account session or scoped AGENTSAM_API_KEY.',
  '    Local service: dedicated AGENTSAM_A2A_TOKEN; --local reuses it on loopback.',
  '    Remote client: AGENTSAM_A2A_CLIENT_TOKEN for the selected resource.',
  '    Never send a platform account or bridge key to an arbitrary A2A endpoint.',
  '    agentsam a2a serve --port 8789   (custom loopback port; specify the URL as a client)',
  '    agentsam a2a serve --model <catalog-model-key>   (operator-selected model)',
  '    Task history requires a compatible control plane.',
  '',
].join('\n');

// The explicit local shortcut may reuse the dedicated service credential, but
// never sends a platform account/service key or the local secret to a remote URL.
function a2aCliTarget(value, options) {
  const env = options.env || process.env;
  if (value !== '--local') return { url: value, options: { ...options, token: options.token ?? env.AGENTSAM_A2A_CLIENT_TOKEN ?? '' } };
  const token = options.token ?? env.AGENTSAM_A2A_TOKEN ?? env.AGENTSAM_A2A_CLIENT_TOKEN;
  return { url: LOCAL_ENDPOINT, options: { ...options, token: token || '' } };
}
export async function runA2a(argv=[],options={}){
  const write=options.write||((s)=>process.stdout.write(s));
  const sub=argv[0]||'help';
  if(sub==='help'||argv.includes('--help')||argv.includes('-h')){write(HELP);return 0;}
  if(sub==='discover'){
    if(!argv[1]||argv.slice(2).some(x=>x!=='--json'))invalid('Specify an agent origin or card URL');
    write(JSON.stringify(await discoverA2a(a2aCliTarget(argv[1],options).url,options),null,2)+'\n');return 0;
  }
  if(sub==='send'){
    const target=a2aCliTarget(argv[1],options);let prompt='',stream=false,asyncMode=false;
    for(let i=2;i<argv.length;i++){
      if(argv[i]==='--prompt'&&i+1<argv.length)prompt=argv[++i];
      else if(argv[i]==='--stream')stream=true;
      else if(argv[i]==='--async')asyncMode=true;
      else if(argv[i]!=='--json')invalid('Unknown A2A send option');
    }
    if(!clean(prompt)||stream&&asyncMode)invalid('Provide --prompt and choose one execution mode');
    const v=await callA2a(target.url,stream?'SendStreamingMessage':'SendMessage',{message:{messageId:randomUUID(),role:'ROLE_USER',parts:[{text:prompt}]},configuration:{returnImmediately:asyncMode}},{...target.options,onEvent:x=>write(JSON.stringify(x)+'\n')});
    if(!stream)write(JSON.stringify(v,null,2)+'\n');return 0;
  }
  if(sub==='task'){
    const method={get:'GetTask',cancel:'CancelTask',list:'ListTasks',watch:'SubscribeToTask'}[argv[1]];
    if(!method||!argv[2]||(method!=='ListTasks'&&!argv[3])||argv.slice(method==='ListTasks'?3:4).some(x=>x!=='--json'))invalid('Choose a task action: get, cancel, watch or list. Run agentsam a2a --help for individual commands.');
    const target=a2aCliTarget(argv[2],options);
    const x=await callA2a(target.url,method,method==='ListTasks'?{}:{id:argv[3]},{...target.options,onEvent:e=>write(JSON.stringify(e)+'\n')});
    if(method!=='SubscribeToTask')write(JSON.stringify(x,null,2)+'\n');return 0;
  }
  if(sub==='serve'){
    let port=8788,modelKey=null;
    for(let i=1;i<argv.length;i++){
      if(argv[i]==='--port'&&i+1<argv.length)port=Number(argv[++i]);
      else if(argv[i]==='--model'&&i+1<argv.length&&modelKey===null)modelKey=argv[++i];
      else invalid('Unknown A2A serve option');
    }
    if(!Number.isInteger(port)||port<1||port>65535)invalid('Port must be 1–65535');
    if(modelKey!==null&&!isExplicitModelKey(modelKey))invalid('Provide a valid catalog model key');
    const token=options.token||process.env.AGENTSAM_A2A_TOKEN;
    if(!token||token.length<32)throw processError('Provide a dedicated AGENTSAM_A2A_TOKEN (minimum 32 characters)', { command: 'agentsam a2a', reason: 'auth_missing', hints: { next: 'Set AGENTSAM_A2A_TOKEN to a dedicated service credential.' } });
    const client=options.client||await (await import('../acp/client.js')).createAuthorizedAgentControlClient({cwd:options.cwd});
    const server=createA2aServer({client,token,modelKey,endpoint:'http://127.0.0.1:'+port+'/a2a'});
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve);});
    process.stderr.write('AgentSam A2A · listening on loopback port '+port+' (Ctrl+C to stop)\n');
    return 0;
  }
  invalid('Unknown A2A command');
}
