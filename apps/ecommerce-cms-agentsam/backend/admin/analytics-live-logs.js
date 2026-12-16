/**
 * On-demand Cloudflare Worker diagnostics.
 * Workers Observability is the preferred API; Log Explorer SQL remains a
 * compatibility fallback for credentials that have not granted the newer
 * Workers Observability permission. Both paths use the existing deployment
 * Cloudflare service credential — never create a second user connection.
 */
import {normalizeDiagnosticLog} from "../../packages/commerce-analytics/src/diagnostic-log.js";

const SERVICE="fuelnfreetime";
const API="https://api.cloudflare.com/client/v4";
const WORKERS_DATASET="cloudflare-workers";
const MAX_OBSERVABILITY_SECONDS=7*24*60*60;
const bounded=(value,fallback=180)=>["120","180","300"].includes(String(value))?Number(value):fallback;
function readObject(raw){
 if(raw&&typeof raw==="object")return raw;
 if(typeof raw==="string"){try{const parsed=JSON.parse(raw);return parsed&&typeof parsed==="object"?parsed:{};}catch{}}
 return {};
}
function toMessage(x){
 if(typeof x==="string")return x;
 if(Array.isArray(x))return x.map(toMessage).join(" ");
 if(x&&typeof x==="object")return JSON.stringify(x);
 return String(x??"");
}
function redactLogText(value){
 return toMessage(value)
  .replace(/(bearer\s+)[A-Za-z0-9._~+\/-]+=*/gi,"$1[redacted]")
  .replace(/((?:token|secret|password|api[_-]?key|authorization)=)[^&\s]+/gi,"$1[redacted]")
  .slice(0,280);
}
function timestampIso(event){
 const meta=readObject(event?.$metadata);
 const raw=event?.timestamp??meta.endTime??meta.startTime;
 if(typeof raw==="string"&&!/^\d+(?:\.\d+)?$/.test(raw)){
  const parsed=Date.parse(raw);return Number.isFinite(parsed)?new Date(parsed).toISOString():null;
 }
 const n=Number(raw);
 if(!Number.isFinite(n)||n<=0)return null;
 return new Date(n>1e12?n:n*1000).toISOString();
}
function observabilityEvent(event){
 const meta=readObject(event?.$metadata);
 const workers=readObject(event?.$workers);
 const workerEvent=readObject(workers.event);
 const request=readObject(workerEvent.request||workerEvent.Request);
 const outcome=String(workers.outcome||"");
 const rawUrl=String(request.url||meta.url||"");
 let route="";
 try{route=rawUrl?new URL(rawUrl).pathname:"";}catch{route=rawUrl.split("?")[0].slice(0,160);}
 const timestamp=timestampIso(event);
 if(!timestamp)return null;
 const service=String(meta.service||workers.scriptName||SERVICE).slice(0,90);
 const message=redactLogText(meta.error||meta.message||meta.messageTemplate||outcome||"Worker error");
 return normalizeDiagnosticLog({
  source:"cloudflare-workers",service,timestamp,
  severity:String(meta.level||"error"),
  message,
  requestId:String(meta.requestId||workers.requestId||""),
  rayId:String(meta.rayId||""),
  route,
  durationMs:Number(meta.duration??workers.wallTimeMs)||null,
  errorCode:String(meta.errorTemplate||outcome||"worker_error"),
  metadata:{
   outcome,
   worker:service,
   status_code:Number(meta.statusCode||request.response?.status)||null,
  },
 });
}
function aggregateValue(result,alias){
 const rows=Array.isArray(result?.calculations)?result.calculations:[];
 const row=rows.find(item=>item?.alias===alias||item?.calculation===alias);
 const aggregate=Array.isArray(row?.aggregates)?row.aggregates[0]:null;
 const value=aggregate?.value??aggregate?.count;
 return value==null||!Number.isFinite(Number(value))?null:Number(value);
}
function unavailable(status,reason,extra={}){
 return {ok:false,available:false,status,reason,source:"Cloudflare Workers Observability API",service:SERVICE,
  retentionDays:7,invocations:null,errors:null,errorRate:null,avgCpuTimeMs:null,p95WallTimeMs:null,
  recentErrors:[],...extra};
}
function requestSignal(){
 return typeof AbortSignal!=="undefined"&&typeof AbortSignal.timeout==="function"
  ?AbortSignal.timeout(9000):undefined;
}

/**
 * Read actual Workers Logs telemetry. When hostnames are supplied, both the
 * Worker name and request hostname are server-side filters; callers cannot
 * broaden this to another tenant's Worker events.
 */
export async function fetchCloudflareWorkersObservability(env,{
 windowSeconds=86400,service=SERVICE,hosts=null,includeEvents=false,fetchImpl=fetch,now=Date.now(),
}={}){
 const account=String(env.CLOUDFLARE_ACCOUNT_ID||"").trim();
 const token=String(env.CLOUDFLARE_API_TOKEN||"").trim();
 const duration=Number.isFinite(Number(windowSeconds))?Math.max(1,Math.floor(Number(windowSeconds))):86400;
 if(!/^[a-f0-9]{32}$/i.test(account)||!token)
  return unavailable("not_configured","cloudflare_logs_credential_required");
 if(duration>MAX_OBSERVABILITY_SECONDS)
  return unavailable("retention_limit","workers_observability_retention_limit",{maxDays:7});
 const from=now-duration*1000,to=now;
 const timeframe={from:Math.max(0,Math.floor(from)),to:Math.max(0,Math.floor(to))};
 const endpoint=API+"/accounts/"+encodeURIComponent(account)+"/workers/observability/telemetry";
 const request=async(name,body)=>{
  const signal=requestSignal();
  const response=await fetchImpl(endpoint+"/"+name,{
   method:"POST",
   headers:{Authorization:"Bearer "+token,"content-type":"application/json","accept":"application/json"},
   body:JSON.stringify(body),
   ...(signal?{signal}:{})
  });
  const json=await response.json().catch(()=>null);
  if(!response.ok||json?.success===false){
   const error=new Error(json?.errors?.[0]?.message||"Cloudflare Workers Observability request failed");
   error.httpStatus=response.status;
   throw error;
  }
  return json?.result??{};
 };
 try{
  const keyResult=await request("keys",{datasets:[WORKERS_DATASET]});
  const keys=Array.isArray(keyResult)?keyResult:Array.isArray(keyResult?.keys)?keyResult.keys:[];
  if(!keys.length)return unavailable("no_data","workers_observability_no_keys");
  const keySet=new Set(keys.map(row=>String(row?.key||"")).filter(Boolean));
  const baseFilters=[];
  if(service){
   if(!keySet.has("$metadata.service"))
    return unavailable("schema_unavailable","workers_observability_service_filter_unavailable");
   baseFilters.push({kind:"filter",key:"$metadata.service",operation:"eq",type:"string",value:String(service)});
  }
  if(hosts){
   if(!keySet.has("$workers.event.request.url"))
    return unavailable("schema_unavailable","workers_observability_host_filter_unavailable");
   const hostFilters=[hosts.host,hosts.www].filter(Boolean).map(host=>({
    kind:"filter",key:"$workers.event.request.url",operation:"includes",type:"string",value:String(host),
   }));
   if(hostFilters.length===1)baseFilters.push(hostFilters[0]);
   else if(hostFilters.length>1)baseFilters.push({kind:"group",filterCombination:"or",filters:hostFilters});
  }
  const calculations=[{operator:"count",alias:"invocations"}];
  if(keySet.has("$workers.cpuTimeMs"))
   calculations.push({operator:"avg",key:"$workers.cpuTimeMs",keyType:"number",alias:"avg_cpu_time_ms"});
  if(keySet.has("$workers.wallTimeMs"))
   calculations.push({operator:"p95",key:"$workers.wallTimeMs",keyType:"number",alias:"p95_wall_time_ms"});
  const summary=await request("query",{
   queryId:"agentsam-health-workers-summary-v1",timeframe,view:"calculations",dry:true,
   chartType:"aggregate",ignoreSeries:true,limit:100,
   parameters:{datasets:[WORKERS_DATASET],filters:baseFilters,filterCombination:"and",calculations,limit:100},
  });
  const invocations=aggregateValue(summary,"invocations");
  const avgCpuTimeMs=aggregateValue(summary,"avg_cpu_time_ms");
  const p95WallTimeMs=aggregateValue(summary,"p95_wall_time_ms");
  const errorKey=keySet.has("$workers.outcome")?"$workers.outcome"
   :keySet.has("$metadata.error")?"$metadata.error"
   :keySet.has("$metadata.level")?"$metadata.level":null;
  let errors=null,recentErrors=[];
  if(errorKey){
   const errorFilter=errorKey==="$workers.outcome"
    ?{kind:"filter",key:errorKey,operation:"in",type:"string",value:"exception,exceededCpu,canceled"}
    :errorKey==="$metadata.error"
     ?{kind:"filter",key:errorKey,operation:"exists",type:"string"}
     :{kind:"filter",key:errorKey,operation:"in",type:"string",value:"error,ERROR"};
   const errorSummary=await request("query",{
    queryId:"agentsam-health-workers-errors-v1",timeframe,view:"calculations",dry:true,
    chartType:"aggregate",ignoreSeries:true,limit:1,
    parameters:{datasets:[WORKERS_DATASET],filters:[...baseFilters,errorFilter],filterCombination:"and",
     calculations:[{operator:"count",alias:"errors"}],limit:1},
   });
   errors=aggregateValue(errorSummary,"errors");
   if(includeEvents){
    const eventResult=await request("query",{
     queryId:"agentsam-health-workers-events-v1",timeframe,view:"events",dry:true,limit:80,
     parameters:{datasets:[WORKERS_DATASET],filters:[...baseFilters,errorFilter],filterCombination:"and",limit:80},
    });
    const eventRows=Array.isArray(eventResult?.events?.events)?eventResult.events.events:[];
    recentErrors=eventRows.map(observabilityEvent).filter(Boolean)
     .sort((a,b)=>b.timestamp.localeCompare(a.timestamp)).slice(0,80);
   }
  }
  return {
   ok:true,available:true,status:"connected",reason:null,
   source:"Cloudflare Workers Observability API · "+WORKERS_DATASET,
   service:String(service||"all workers"),retentionDays:7,
   windowStart:new Date(from).toISOString(),windowEnd:new Date(to).toISOString(),
   invocations,errors,
   errorRate:invocations>0&&errors!=null?100*errors/invocations:null,
   avgCpuTimeMs,p95WallTimeMs,recentErrors,
  };
 }catch(error){
  const status=Number(error?.httpStatus||error?.status||0);
  return unavailable(status===401||status===403?"permission_required":"unavailable",
   status===401||status===403?"cloudflare_workers_observability_permission_required":"cloudflare_workers_observability_unavailable",
   {httpStatus:status||null});
 }
}

function workerEvent(row){
 const get=(...keys)=>{for(const key of keys)if(row[key]!=null)return row[key];return null;};
 const stamp=Number(get("eventtimestampms","EventTimestampMs"));
 const timestamp=Number.isFinite(stamp)&&stamp>0?new Date(stamp).toISOString():null;
 if(!timestamp)return [];
 const service=String(get("scriptname","ScriptName")||SERVICE).slice(0,90);
 const info=readObject(get("event","Event"));
 const request=readObject(info.request||info.Request);
 const route=request.url?String(request.url).split("?")[0].replace(/^https?:\/\/[^/]+/,""):request.pathname||"";
 const cpu=get("cputimems","CPUTimeMs"),wall=get("walltimems","WallTimeMs");
 const version=readObject(get("scriptversion","ScriptVersion"));
 const meta={event_type:String(get("eventtype","EventType")||""),worker:service,
  cpu_time_ms:Number(cpu)||0,wall_time_ms:Number(wall)||0,script_version:String(version.id||"")};
 const rawLogs=get("logs","Logs");
 const logs=Array.isArray(rawLogs)?rawLogs:typeof rawLogs==="string"?readObject(rawLogs):[];
 const entries=Array.isArray(logs)?logs:[];
 const base={source:"cloudflare-workers",service,timestamp,route,
  rayId:request.cf?.ray||request.rayId||request.headers?.["cf-ray"]||"",requestId:request.headers?.["x-request-id"]||"",
  durationMs:wall!=null?Number(wall):null,metadata:meta};
 const result=entries.slice(0,16).map((log)=>{
  const raw=typeof log==="object"&&log?log:{message:log};
  return normalizeDiagnosticLog({...base,severity:raw.level||raw.Level||"info",
   message:redactLogText(raw.message??raw.Message??raw.data??""),timestamp:raw.timestamp||raw.Timestamp||timestamp});
 }).filter(Boolean);
 const exception=get("exceptions","Exceptions");
 if(Array.isArray(exception))for(const err of exception.slice(0,6)){
  result.push(normalizeDiagnosticLog({...base,severity:"error",message:redactLogText(err.message||err.Message||err),
   errorCode:err.name||err.type||"worker_exception"}));
 }
 if(result.length===0){
  const outcome=String(get("outcome","Outcome")||"ok");
  result.push(normalizeDiagnosticLog({...base,severity:outcome==="ok"?"info":"error",
   message:"Worker invocation: "+outcome,errorCode:outcome==="ok"?"":outcome}));
 }
 return result.filter(Boolean);
}
export function normalizeWorkerTraceRows(rows){
 if(!Array.isArray(rows))return [];
 const logs=rows.slice(0,80).flatMap(workerEvent);
 const unique=new Map();
 for(const log of logs)unique.set(log.id,log);
 return [...unique.values()].sort((a,b)=>b.timestamp.localeCompare(a.timestamp)).slice(0,180);
}
export async function fetchCloudflareLiveLogs(env,{windowSeconds=180,fetchImpl=fetch,now=Date.now()}={}){
 const account=String(env.CLOUDFLARE_ACCOUNT_ID||"").trim();
 const token=String(env.CLOUDFLARE_API_TOKEN||"").trim();
 if(!/^[a-f0-9]{32}$/i.test(account)||!token)
  return {ok:false,status:424,error:"cloudflare_logs_credential_required",logs:[],source:"Cloudflare Logs"};
 const duration=bounded(windowSeconds);
 const observed=await fetchCloudflareWorkersObservability(env,{
  windowSeconds:duration,service:SERVICE,includeEvents:true,fetchImpl,now,
 });
 if(observed.ok&&observed.available&&observed.status==="connected"){
  return {ok:true,source:observed.source,logs:observed.recentErrors,
   generatedAt:new Date(now).toISOString(),windowSeconds:duration};
 }
 const stamp=new Date(now-duration*1000);
 const date=stamp.toISOString().slice(0,10);
 // Compatibility fallback: the existing Log Explorer SQL API uses the same
 // deployment credential and is not a second connection or setup flow.
 const sql="SELECT EventTimestampMs, ScriptName, Outcome, EventType, Event, Logs, Exceptions, CPUTimeMs, WallTimeMs, ScriptVersion"+
  " FROM workers_trace_events WHERE date >= '"+date+"'"+
  " AND ScriptName = '"+SERVICE+"'"+
  " AND EventTimestampMs >= "+Math.floor(stamp.getTime())+
  " ORDER BY EventTimestampMs DESC LIMIT 80";
 try{
  const res=await fetchImpl(API+"/accounts/"+account+"/logs/explorer/query/sql",{
   method:"POST",headers:{Authorization:"Bearer "+token,"content-type":"text/plain","accept":"application/json"},
   body:sql,signal:requestSignal(),
  });
  if(!res.ok)return {ok:false,status:res.status===403?424:503,
   error:res.status===403?"cloudflare_logs_permission_required":"cloudflare_log_explorer_unavailable",
   logs:[],source:"Cloudflare Log Explorer",observabilityReason:observed.reason};
  const json=await res.json();
  if(!json?.success||!Array.isArray(json?.result))
   return {ok:false,status:424,error:"workers_trace_events_not_queryable",logs:[],source:"Cloudflare Log Explorer"};
  return {ok:true,source:"Cloudflare Log Explorer · workers_trace_events",logs:normalizeWorkerTraceRows(json.result),
   generatedAt:new Date(now).toISOString(),windowSeconds:duration,observabilityFallback:observed.reason||null};
 }catch{
  return {ok:false,status:503,error:"cloudflare_log_explorer_unavailable",logs:[],source:"Cloudflare Log Explorer"};
 }
}
