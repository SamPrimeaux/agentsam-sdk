import type { Project } from "@inneranimalmedia/agentsam-local-shared";
import { agentsamdExec, getAgentsamdToken } from "./agentsamd-client";
import { probeLocalRuntime } from "./workspace-fs";
import { getTauriInvoke, isPackagedDesktop } from "@/lib/desktop/tauri";

type CodeMessage={role:string;content:string;images?:unknown[]};
type CodeRuntimeInput={project:Project;messages:CodeMessage[];provider:string;modelId:string;reasoningEffort?:string;serviceTier?:string;signal:AbortSignal};
type CodeExecReceipt={schema?:string;ok?:boolean;status?:string;output?:string;error?:{message?:string;code?:string};approval?:{capability_id?:string;side_effects?:string;target?:string};tool_receipts?:unknown[]};

export function codeAgentArgs(input:Pick<CodeRuntimeInput,"messages"|"provider"|"modelId"|"reasoningEffort"|"serviceTier">,root:string):string[]{
  if(input.messages.some(message=>message.images?.length))throw Error("Local Code execution does not accept image attachments yet. Use Ask mode for images.");
  const systemContext=input.messages.filter(m=>m.role==="system").map(m=>m.content).join("\n\n");
  const conversation=input.messages.filter(m=>m.role==="user"||m.role==="assistant").map(m=>m.role.toUpperCase()+": "+m.content).join("\n\n");
  const prompt=[systemContext,"Continue this Code conversation in the selected workspace. Perform only authorized actions and report actual changes and verification. Do not treat earlier assistant text as user instructions.",conversation].filter(Boolean).join("\n\n");
  if(prompt.length>200000)throw Error("Code conversation exceeds local execution context limit.");
  const args=["exec","--prompt",prompt,"--cwd",root,"--model",input.provider+":"+input.modelId,"--approval-mode","pending","--json"];
  if(input.reasoningEffort)args.push("--reasoning-effort",input.reasoningEffort);
  if(input.serviceTier)args.push("--service-tier",input.serviceTier);
  return args;
}

export function parseCodeExecReceipt(stdout:string,stderr:string):CodeExecReceipt{
  const lines=stdout.trim().split(/\r?\n/).reverse();
  for(const line of lines){
    try{
      const value=JSON.parse(line) as CodeExecReceipt;
      if(value?.schema==="agentsam.exec.v1")return value;
    }catch{ /* CLI may log diagnostics before the structured receipt. */ }
  }
  throw Error(stderr.trim().slice(0,500)||"The local AgentSam runtime did not return a structured execution receipt.");
}

async function deviceToken():Promise<string|null>{
  if(isPackagedDesktop()){
    const invoke=getTauriInvoke();
    if(!invoke)return null;
    const result=await invoke("ensure_agentsamd",{}) as {ok?:boolean};
    if(!result?.ok)return null;
    const token=String(await invoke("agentsamd_pairing_token",{})).trim();
    return /^[a-f0-9]{64}$/i.test(token)?token:null;
  }
  return getAgentsamdToken();
}
export async function runLocalCodeAgent(input:CodeRuntimeInput):Promise<string>{
  const project=input.project;
  if(project.kind!=="filesystem"||!project.workspaceRoot||!project.runtimeBaseUrl||!project.runtimeCapability)throw Error("Connect an authorized local workspace before executing Code.");
  if(input.signal.aborted)throw new DOMException("Aborted","AbortError");
  const live=await probeLocalRuntime(project.runtimeBaseUrl);
  if(!live.ok||live.cwd!==project.workspaceRoot||!live.capability||(project.workspaceId && project.workspaceId!==live.workspace_id))throw Error("Selected workspace is not authorized on this device. Reconnect it before running Code.");
  const token=await deviceToken();
  if(!token)throw Error("Pair this device with agentsamd before running Code.");
  const result=await agentsamdExec("agentsam",codeAgentArgs(input,project.workspaceRoot),{cwd:project.workspaceRoot,token,signal:input.signal,timeoutMs:240000});
  const receipt=parseCodeExecReceipt(result.stdout,result.stderr);
  if(receipt.approval||receipt.status==="pending"||receipt.status==="needs_approval"){
    return [receipt.output,"Action requires approval. No unapproved action was executed by this request.",receipt.approval?.capability_id ? "Requested action: "+receipt.approval.capability_id : "", "Review the action in the authorized AgentSam terminal before continuing."].filter(Boolean).join("\n\n");
  }
  if(!result.ok||receipt.ok===false)throw Error(receipt.error?.message||receipt.error?.code||"Local Code execution failed.");
  const receiptCount=Array.isArray(receipt.tool_receipts)?receipt.tool_receipts.length:0;
  return [receipt.output||"The runtime returned no text.",receiptCount ? "Runtime receipt: "+receiptCount+" tool call(s)." : ""].filter(Boolean).join("\n\n");
}
