import { createHash } from 'node:crypto';
import { createAcpQueueExecutor } from '../../../../src/acp/queue-executor.js';
import { appendAgentRunEvent, requestAgentApproval } from '../../../../src/acp/dependencies.js';
import { selectRuntimeCandidate } from '../../../../src/acp/runtime-selection.js';
import { executeAgentSamTool } from '@inneranimalmedia/agentsam-sdk/plugins';
import { loadPluginRegistry } from './plugin-registry.js';
import { accountPolicyFor, evaluateAccountToolPolicy, getAccountToolGrants } from './account-policy.js';
import { createTerminalRuntimeHandlers, listAcpRuntimeCandidates } from './terminal-runtime-host.js';

const clean=value=>String(value??'').trim();
const fail=code=>Object.assign(new Error(code),{code});
const hash=value=>createHash('sha256').update(value).digest('hex');
const quote=value=>"'"+String(value).replaceAll("'", "'\\''")+"'";
const toolKey=lane=>`agentsam_terminal_${lane}`;
// Agent runs have a larger execution budget than discovery or a health probe.
import { EXECUTION_TIMEOUTS } from '../../../../packages/runtime-protocol/src/timeouts.js';
const timeout=EXECUTION_TIMEOUTS.maxExecutionMs;
const executableRuntime=runtime=>runtime.selectable&&runtime.connection_id&&runtime.default_root?.startsWith('/')&&runtime.os!=='windows';

function commandFor({objective,runId,accountId,runtime,model,reasoning,tier}) {
  if(!objective||objective.length>12000||objective.startsWith('--'))throw fail('acp_objective_invalid');
  const args=['agentsam','exec','--prompt',objective,'--cwd',runtime.default_root,'--approval-mode','pending','--expected-account',accountId,'--acp-run-id',runId];
  for(const [flag,value] of [['--model',model],['--reasoning-effort',reasoning],['--service-tier',tier]])if(value){if(!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/.test(value))throw fail('acp_model_option_invalid');args.push(flag,value);}
  args.push('--json');
  return args.map(quote).join(' ');
}

async function authorizedTool(env,accountId,lane){
  const registry=await loadPluginRegistry(env,accountId);
  const tool=registry.tools.find(t=>t.tool_key===toolKey(lane)&&t.handler_key==='terminal.execute'&&Number(t.is_active)===1&&!Number(t.is_degraded));
  if(!registry.toolsVerified||!tool)throw fail('acp_terminal_tool_unavailable');
  const capabilities=await env.DB.prepare(`SELECT c.capability_key,c.is_active FROM agentsam_tool_capabilities m JOIN agentsam_capabilities c ON c.capability_key=m.capability_key WHERE m.tool_id=? AND m.requirement_type='required'`).bind(tool.id).all();
  if(!capabilities.results?.length||capabilities.results.some(c=>Number(c.is_active)!==1))throw fail('acp_terminal_capability_unavailable');
  const grants=await getAccountToolGrants(env.DB,accountId,tool.tool_key);
  if(grants.some(grant=>grant.agent_id||grant.max_calls_per_day!=null||grant.risk_level_override))throw fail('acp_scoped_tool_grant_requires_executor_support');
  const decision=evaluateAccountToolPolicy(await accountPolicyFor(env.DB,accountId),tool,grants);
  if(!decision.allowed)throw fail('acp_terminal_policy_denied');
  return tool;
}

/** Prepare the existing approval queue for one exact job and connection. The
 * launch event is host-owned; public job/approval metadata never grants execution. */
export async function prepareAcpDispatch(env,accountId,runId){
  const row=await env.DB.prepare(`SELECT q.id,q.job_json,r.model_key,r.reasoning_effort,r.requested_service_tier FROM agentsam_queue_job q JOIN agentsam_agent_run r ON r.id=q.source_run_id AND r.account_id=q.account_id WHERE q.account_id=? AND q.source_run_id=? AND q.kind='agent.run' AND q.status='queued' AND r.status='queued' AND r.cancel_requested=0 LIMIT 1`).bind(accountId,runId).first();
  if(!row)throw fail('acp_queued_run_not_found');
  const existing=await env.DB.prepare("SELECT evidence_json FROM agentsam_agent_run_event WHERE run_id=? AND dedupe_key=? LIMIT 1").bind(runId,`dispatch:${row.id}`).first();
  if(existing)return JSON.parse(existing.evidence_json);
  const job=JSON.parse(row.job_json);
  const requirements=job.payload?.runtime_requirements||{};
  const exact=clean(requirements.connection_id||requirements.connectionId||requirements.runtime_id||requirements.runtimeId);
  const available=(await listAcpRuntimeCandidates(env,accountId)).filter(executableRuntime);
  // Without an explicit selection, honor a unique account default or a sole
  // matching runtime. Do not silently pick a provider by ranking.
  let candidates=available;
  if(!exact){const matching=available.filter(r=>{try{return selectRuntimeCandidate([r],requirements).runtime===r;}catch{return false;}});const defaults=matching.filter(r=>r.is_default);candidates=defaults.length===1?defaults:matching;if(candidates.length!==1)throw fail('acp_runtime_selection_required');}
  const selected=selectRuntimeCandidate(candidates,{...requirements,capabilities:['exec',...Object.keys(requirements.capabilities||{}).filter(k=>!Array.isArray(requirements.capabilities)&&requirements.capabilities[k]),...(Array.isArray(requirements.capabilities)?requirements.capabilities:[])]}).runtime;
  const tool=await authorizedTool(env,accountId,selected.execution_lane);
  const command=commandFor({objective:clean(job.payload.objective),runId,accountId,runtime:selected,model:row.model_key,reasoning:row.reasoning_effort,tier:row.requested_service_tier});
  const approvalId=`appr_acp_${hash(row.id).slice(0,32)}`;
  const approval=await requestAgentApproval(env.DB,{id:approvalId,account_id:accountId,agent_run_id:runId,tool_call_id:`acp-launch:${row.id}`,tool_key:tool.tool_key,tool_id:tool.id,approval_type:'terminal',risk_level:'high',action_summary:`Run AgentSam on ${selected.name}: ${clean(job.payload.objective).slice(0,350)}`,sanitized_input:{connection_id:selected.connection_id,cwd:selected.default_root,objective:clean(job.payload.objective).slice(0,12000),model_key:row.model_key,command_sha256:hash(command)},expires_at:Math.floor(Date.now()/1000)+3600});
  if(approval.status!=='pending'||approval.id!==approvalId||approval.runId!==runId||approval.toolKey!==tool.tool_key||approval.sanitizedInput?.command_sha256!==hash(command))throw fail('acp_approval_conflict');
  const evidence={approval_id:approvalId,connection_id:selected.connection_id,command_sha256:hash(command),tool_key:tool.tool_key,cwd:selected.default_root};
  await appendAgentRunEvent(env.DB,{runId,eventType:'run.dispatch_requested',phase:'waiting',label:'Runtime launch approval requested',evidence,dedupeKey:`dispatch:${row.id}`});
  return evidence;
}

async function executeHostedRun(env,request,context){
  const {account_id:accountId,authorization}=context;
  const runtime=request.runtimeSelection?.runtime;
  if(!runtime||runtime.connection_id!==authorization.connection_id||runtime.default_root!==authorization.cwd||!executableRuntime(runtime))throw fail('acp_runtime_changed');
  const command=commandFor({objective:request.objective,runId:request.runId,accountId,runtime,model:context.model_key,reasoning:context.reasoning_effort,tier:context.service_tier});
  if(hash(command)!==authorization.command_sha256)throw fail('acp_approved_command_changed');
  const tool=await authorizedTool(env,accountId,runtime.execution_lane);
  if(tool.tool_key!==authorization.tool_key)throw fail('acp_approved_tool_changed');
  const approval=await env.DB.prepare("SELECT status,sanitized_input_json FROM agentsam_approval_queue WHERE id=? AND account_id=? AND agent_run_id=? AND tool_key=?").bind(authorization.approval_id,accountId,request.runId,tool.tool_key).first();
  if(approval?.status!=='approved'||JSON.parse(approval.sanitized_input_json).command_sha256!==hash(command))throw fail('acp_launch_not_approved');
  const current=await env.DB.prepare("SELECT status,cancel_requested FROM agentsam_agent_run WHERE id=? AND account_id=?").bind(request.runId,accountId).first();
  if(current?.status!=='running'||current.cancel_requested)throw fail('acp_run_not_executable');
  const handlers=createTerminalRuntimeHandlers(env,{accountId,sourceClient:'agentsam-acp'});
  const args={command,cwd:runtime.default_root,connection_id:runtime.connection_id,timeout_ms:timeout};
  // The same registered tool, authorization and receipt path as ordinary
  // terminal execution, with the exact persisted human approval as authority.
  const result=await executeAgentSamTool({tool,args,db:env.DB,accountId,context:{accountId,agentRunId:request.runId,sourceClient:'agentsam-acp',idempotencyKey:request.job.id},authorizeTool:()=>true,requireApproval:()=>true,resolveDispatcher:()=>handlers['terminal.execute']});
  const receipt={connection_id:result.connection_id,terminal_job_id:result.job_id,output_available:result.output_available,exit_code:result.exit_code};
  const reject=code=>{throw Object.assign(fail(code),{receipt});};
  if(result.connection_id!==runtime.connection_id||result.timed_out||result.exit_code!==0)reject(result.timed_out?'acp_runtime_timeout':'acp_runtime_exit_failed');
  let stdout=result.stdout;
  if(result.stdout_truncated){if(!result.output_available)reject('acp_runtime_receipt_truncated');stdout='';let offset=0;for(let i=0;i<70;i++){const page=await handlers['terminal.output.get']({args:{job_id:result.job_id,stream:'stdout',offset,limit:16000},context:{accountId}});if(!page.output_available)reject('acp_runtime_receipt_unavailable');stdout+=page.text;if(!page.has_more)break;if(page.next_offset<=offset)reject('acp_runtime_receipt_invalid');offset=page.next_offset;}}
  let execution;try{execution=JSON.parse(stdout.trim());}catch{reject('acp_runtime_receipt_invalid');}
  if(execution.schema!=='agentsam.exec.v1'||execution.run_id!==request.runId||execution.account_id!==accountId||execution.ok!==true)reject('acp_runtime_receipt_invalid');
  return {...receipt,ok:true,model:execution.model,output:String(execution.output||'').slice(0,40000),usage:execution.usage,cost_usd:execution.cost_usd,model_calls:execution.model_calls,tool_calls:Array.isArray(execution.tool_receipts)?execution.tool_receipts.length:0,tool_receipts:(execution.tool_receipts||[]).slice(0,100)};
}

export async function drainHostedAcpQueue(env){
  if(!env?.DB)return null;
  return createAcpQueueExecutor({database:env.DB,runtimeRegistry:({account_id})=>listAcpRuntimeCandidates(env,account_id).then(rows=>rows.filter(executableRuntime)),execute:(request,context)=>executeHostedRun(env,request,context)}).drainOne();
}
