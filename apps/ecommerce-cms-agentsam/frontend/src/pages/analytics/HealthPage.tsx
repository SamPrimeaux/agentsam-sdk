import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Icon, BasinOverviewPanel, LiveDiagnosticLogs } from "@inneranimalmedia/commerce-analytics";
import type {DiagnosticLogContext} from "@inneranimalmedia/commerce-analytics";
import { adminFetch } from "../../lib/api";
import { failurePercent, plotHealthTimeline, rankHealthOperations, readableOperation, type HealthOperation, type HealthRank, type HealthTimelinePoint } from "./health-view-model";
import type { RangeKey } from "../../lib/types";

type PageProps={range:RangeKey;tenant?:string};
type Failure={domain:string;operation:string;error_code:string|null;status:string;occurred_at:number};
type Basin={enabled:boolean;status:string;source:string;checkedAt:string|null;
  warehouses:Array<{id:string;label:string}>;pipelines:Array<{id:string;label:string;status:string;lastEventAt:string|null}>;
  catalogTables:Array<{name:string;namespace:string;rows:number|null}>};
type HealthResponse={
 ok:boolean;range:string;generatedAt:string;probeIntervalMinutes:number|null;
 edge:{available:boolean;reason?:string;source:string;requests:number|null;errors:number|null;
   errorRate:number|null;rpm:number|null;byStatus:Array<{status:string;requests:number}>};
 app:{available:boolean;reason?:string;source?:string;
   totals:{events:number;failures:number;successes:number;costUsd:number|null;avgDurationMs:number|null}|null;
   timeline:HealthTimelinePoint[];operations:HealthOperation[];failures:Failure[];repository:Failure[];
   probes:{samples:number;passed:number;lastSeen:number|null}|null};
 basin:Basin;
 workers:{available:boolean;status:string;reason?:string;source:string;service:string;retentionDays:number;
  invocations:number|null;errors:number|null;errorRate:number|null;avgCpuTimeMs:number|null;p95WallTimeMs:number|null};
 dataAvailability:{cloudflare:boolean;operations:boolean;basin:boolean;workersObservability:boolean};
};
const textOrDash=(value:number|null|undefined,digits=0)=>value==null||!Number.isFinite(value)?"—":value.toLocaleString(undefined,{maximumFractionDigits:digits});
const duration=(value:number|null|undefined)=>value==null?"—":value>=1000?textOrDash(value/1000,2)+" s":textOrDash(value)+" ms";
const percentage=(value:number|null|undefined)=>value==null?"—":textOrDash(value,2)+"%";
const stamp=(value:number|string|undefined|null)=>{
 const date=new Date(typeof value==="number"?value*1000:value??"");
 return Number.isFinite(date.getTime())?date.toLocaleString():"Not reported";
};
function Metric({label,value,note,attention=false}:{label:string;value:string;note:string;attention?:boolean}){
 return <div className="health-kpi" data-attention={attention}>
   <span>{label}</span><strong>{value}</strong><small>{note}</small>
 </div>;
}
const dateLabel=(bucket:string,range:RangeKey)=>{
 const date=new Date(bucket.length===10?`${bucket}T00:00:00Z`:bucket);
 if(!Number.isFinite(date.getTime()))return bucket;
 return range==="24h"
  ?date.toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit",hourCycle:"h23",timeZone:"UTC"})
  :date.toLocaleDateString(undefined,{month:"short",day:"numeric",timeZone:"UTC"});
};
function HealthTrend({timeline,range}:{timeline:HealthTimelinePoint[];range:RangeKey}){
 const [mode,setMode]=useState<"events"|"rate">("events");
 const [selected,setSelected]=useState<string|undefined>();
 const points=useMemo(()=>plotHealthTimeline(timeline),[timeline]);
 const active=points.find(point=>point.bucket===selected)??points[points.length-1];
 const maximum=mode==="events"?Math.max(1,...points.map(p=>p.events)):Math.max(1,...points.map(p=>p.rate??0));
 const axis=Array.from({length:3},(_,i)=>maximum*(2-i)/2);
 const fmt=(v:number)=>mode==="events"?textOrDash(v):percentage(v);
 const first=points[0],last=points[points.length-1];
 return <section className="card health-chart" aria-labelledby="health-trend-heading">
  <header className="health-panel-head">
   <div><h2 id="health-trend-heading">Operation trend</h2><p>Recorded AgentSam activity · UTC</p></div>
   <div className="health-switch" role="group" aria-label="Trend measure">
    <button type="button" aria-pressed={mode==="events"} onClick={()=>setMode("events")}>Activity</button>
    <button type="button" aria-pressed={mode==="rate"} onClick={()=>setMode("rate")}>Failure rate</button>
   </div>
  </header>
  {points.length?<>
   <div className="health-plot" aria-hidden="true">
    <div className="health-y-axis">{axis.map((v,i)=><span key={i}>{fmt(v)}</span>)}</div>
    <div className="health-plot-area">
     {axis.map((_,i)=><span className="health-gridline" key={i} style={{top:(i*50)+"%"}}/>)}
     {points.map(p=>{
      const val=mode==="events"?p.events:p.rate;
      if(val==null)return null;
      return <span key={p.bucket} className="health-plot-mark" data-mode={mode} data-selected={p.bucket===active?.bucket}
       title={dateLabel(p.bucket,range)+": "+fmt(val)}
       onPointerEnter={()=>setSelected(p.bucket)}
       style={{left:p.position+"%",height:(val/maximum*100)+"%",
        width:`min(14px, ${Math.max(.15,90/points.length)}%)`}}/>;
     })}
    </div>
   </div>
   <div className="health-x-axis"><span>{dateLabel(first.bucket,range)}</span>{first.bucket!==last.bucket&&<span>{dateLabel(last.bucket,range)}</span>}</div>
   {active&&<div className="health-chart-note">
    <label>Observed period <select value={active.bucket} onChange={e=>setSelected(e.target.value)}>
     {points.map(p=><option key={p.bucket} value={p.bucket}>{dateLabel(p.bucket,range)}{range==="24h"?" UTC":""}</option>)}
    </select></label>
    <span>{textOrDash(active.events)} operations · {textOrDash(active.failures)} failed</span>
   </div>}
   <p className="health-note">Gaps have no recorded data; they aren’t zero activity or downtime.</p>
  </>:<NoSource reason="No dated operation records were returned for this range."/>}
 </section>;
}
function OperationsRank({operations}:{operations:HealthOperation[]}){
 const [metric,setMetric]=useState<HealthRank>("failures");
 const ranked=rankHealthOperations(operations,metric);
 const top=Math.max(1,ranked[0]?.[metric]??1);
 return <section className="card health-rank" aria-labelledby="health-rank-heading">
  <header className="health-panel-head"><div><h2 id="health-rank-heading">Operations to inspect</h2><p>Top five among returned operations</p></div>
   <div className="health-switch" role="group" aria-label="Rank operations">
    <button type="button" aria-pressed={metric==="failures"} onClick={()=>setMetric("failures")}>Failures</button>
    <button type="button" aria-pressed={metric==="samples"} onClick={()=>setMetric("samples")}>Volume</button>
   </div>
  </header>
  {ranked.length?<ol className="health-rank-list">{ranked.map((row,i)=><li key={row.domain+":"+row.operation+":"+i}>
   <div><span title={row.operation}>{readableOperation(row.operation)}</span><strong>{textOrDash(row[metric])}</strong></div>
   <span className="health-rank-track" aria-hidden="true"><span data-metric={metric} style={{width:(row[metric]/top*100)+"%"}}/></span>
   <small>{metric==="failures"?textOrDash(row.samples)+" recorded · "+percentage(failurePercent(row.failures,row.samples)):duration(row.duration_ms)+" mean duration"}</small>
  </li>)}</ol>:<NoSource reason={metric==="failures"?"No failed operations in the returned operation list.":"No operation records in this range."}/>}
 </section>;
}
function NoSource({reason}:{reason:string}){
 return <div className="muted health-no-source">No verified telemetry for this panel. {reason}</div>;
}
function Status({tone,label}:{tone:"good"|"warn"|"bad"|"neutral";label:string}){
 const className=tone==="good"?"pill good":tone==="warn"?"pill warn":tone==="bad"?"pill bad":"pill";
 return <span className={className}><span className="dot" />{label}</span>;
}

declare global {
 interface Window {
  openAgentsamDrawer?:()=>void;
  initAgentsamDrawer?:()=>void;
  setAgentsamPageContext?:(context:Record<string,unknown>)=>void;
 }
}
let assistantLoader:Promise<void>|null=null;
function ensureAssistant():Promise<void>{
 if(window.initAgentsamDrawer && window.setAgentsamPageContext)return Promise.resolve();
 if(!assistantLoader){
  assistantLoader=new Promise<void>((resolve,reject)=>{
   const script=document.createElement("script");
   script.src="/admin/js/agentsam.js";
   script.onload=()=>window.initAgentsamDrawer?resolve():reject(new Error("Assistant module did not initialize"));
   script.onerror=()=>reject(new Error("Side Assistant assets could not be loaded"));
   document.head.append(script);
   if(!document.getElementById("health-agentsam-styles")){
    const css=document.createElement("link");css.id="health-agentsam-styles";
    css.rel="stylesheet";css.href="/admin/css/agentsam.css";document.head.append(css);
   }
  }).catch(error=>{assistantLoader=null;throw error;});
 }
 return assistantLoader;
}
export async function askAgentSamAboutLogs(logs:DiagnosticLogContext[],context:Record<string,unknown>){
 await ensureAssistant();
 window.initAgentsamDrawer?.();
 window.setAgentsamPageContext?.(context);
 window.openAgentsamDrawer?.();
 const input=document.getElementById("agentsam-input") as HTMLTextAreaElement|null;
 if(!input)throw new Error("Side Assistant composer unavailable");
 input.value="Help me diagnose these selected logs. Explain what failed, the likely cause, which service/code path is involved, and the safest next check. Do not execute repairs without my approval.";
 input.dispatchEvent(new Event("input",{bubbles:true}));
 input.focus();
 // Deliberately no sendAgentsamMessage call.
}

export default function HealthPage({range}:PageProps){
 useEffect(()=>()=>{window.setAgentsamPageContext?.({selected_logs:[],context_type:null,filters:null});},[]);
 const [data,setData]=useState<HealthResponse|null>(null);
 const [error,setError]=useState<string|null>(null);
 const [loading,setLoading]=useState(false);
 const [refresh,setRefresh]=useState(0);
 const [alertsOpen,setAlertsOpen]=useState(false);
 const [logsOpen,setLogsOpen]=useState(false);
 const failuresRef=useRef<HTMLDetailsElement|null>(null);
 const reload=useCallback(()=>setRefresh(v=>v+1),[]);
 useEffect(()=>{
  const ctl=new AbortController();setLoading(true);setError(null);setData(null);
  adminFetch<HealthResponse>("/api/analytics/health-dashboard?range="+encodeURIComponent(range),{signal:ctl.signal})
   .then(value=>{if(!ctl.signal.aborted)setData(value)})
   .catch(err=>{if(!ctl.signal.aborted)setError(err?.message||"Health data unavailable")})
   .finally(()=>{if(!ctl.signal.aborted)setLoading(false)});
  return ()=>ctl.abort();
 },[range,refresh]);
 const visibility=data?.edge.available||data?.app.available||data?.workers.available;
 const totals=data?.app.totals;
 const operations=data?.app.operations||[];
 const failures=data?.app.failures||[];
 const repo=data?.app.repository||[];
 const drift=repo.filter(x=>/drift|contract|schema/i.test(x.error_code||"")).length;
 const workersPermissionRequired=data?.workers.status==="permission_required";
 const workersRetentionLimited=data?.workers.status==="retention_limit";
 const workersNoData=data?.workers.status==="no_data";
 const showFailures=()=>{
  setAlertsOpen(true);
  requestAnimationFrame(()=>{
   failuresRef.current?.scrollIntoView({block:"start"});
   failuresRef.current?.querySelector("summary")?.focus({preventScroll:true});
  });
 };
 const fetchLogs=useCallback(async (signal:AbortSignal)=>{
  return adminFetch<{ok:boolean;logs:DiagnosticLogContext[];source:string;error?:string}>(
   "/api/analytics/logs/recent?window=180",{signal});
 },[]);

 return <section className="analytics-health health-at-a-glance" aria-busy={loading}>
  <div className="page-head health-head">
   <div><h1 className="page-title">Health</h1>
    <p className="page-sub">AgentSam operations and Cloudflare traffic · {range}</p></div>
   <div className="page-actions health-actions">
    <button type="button" className="btn" onClick={reload} disabled={loading}><Icon name="refresh" size={12}/> {loading?"Refreshing…":"Refresh"}</button>
    <button type="button" className="btn" onClick={showFailures} disabled={!data} aria-controls="health-recent-failures"><Icon name="bell" size={12}/> Review failures{totals?" ("+textOrDash(totals.failures)+")":""}</button>
   </div>
  </div>
  {error&&<div className="card health-error" role="alert">{error}</div>}
  {loading&&!data&&<p className="health-note" role="status">Loading account telemetry…</p>}
  {data&&<>
   <div className="health-overview-meta">
    <Status tone={data.edge.available&&data.app.available?"good":visibility?"warn":"bad"} label={data.edge.available&&data.app.available?"All sources reporting":visibility?"Partial telemetry":"Telemetry unavailable"}/>
    <span>Updated {stamp(data.generatedAt)}</span>
    <a href="/admin/analytics/security">Security assessments</a>
   </div>
   <div className="health-hero card" aria-label="AgentSam operations summary">
    <Metric label="Operations recorded" value={textOrDash(totals?.events)} note="Account activity"/>
    <Metric label="Failed operations" value={textOrDash(totals?.failures)} note={totals?.events?percentage(failurePercent(totals.failures,totals.events))+" of operations":"No measured denominator"} attention={Boolean(totals?.failures)}/>
    <Metric label="Mean duration" value={duration(totals?.avgDurationMs)} note="Recorded operation latency"/>
    <Metric label="Estimated model cost" value={totals?.costUsd==null?"—":"$"+textOrDash(totals.costUsd,4)} note={totals?.costUsd==null?"Not reported":"Recorded estimate · USD"}/>
   </div>
   <div className="health-lead">
    <HealthTrend timeline={data.app.timeline} range={range}/>
    <OperationsRank operations={operations}/>
   </div>
   <section className="card health-edge" aria-labelledby="health-edge-heading">
    <header className="health-panel-head"><div><h2 id="health-edge-heading">Cloudflare traffic</h2><p>HTTP traffic, separate from AgentSam operation counts</p></div>
     <Status tone={data.edge.available?"good":"neutral"} label={data.edge.available?"Cloudflare Analytics SQL":"Unavailable"}/>
    </header>
    {data.edge.available?<div className="health-edge-metrics">
     <Metric label="Requests" value={textOrDash(data.edge.requests)} note="In this range"/>
     <Metric label="HTTP 5xx rate" value={data.edge.requests?percentage(data.edge.errorRate):"—"} note={textOrDash(data.edge.errors)+" HTTP 5xx responses"}/>
     <Metric label="Throughput" value={textOrDash(data.edge.rpm)} note="Mean requests per minute"/>
    </div>:<div className="health-panel-empty">
     {data.edge.reason==="analytics_sql_binding_not_configured"?"Cloudflare Analytics SQL binding is not configured for this deployment.":
      data.edge.reason==="company_domain_not_configured"?"A company domain is required to scope HTTP analytics.":
      "Cloudflare HTTP analytics couldn’t be read."}
    </div>}
   </section>

   <section className="card health-edge" aria-labelledby="health-workers-heading">
    <header className="health-panel-head"><div><h2 id="health-workers-heading">Worker execution</h2>
     <p>Cloudflare Workers Logs · {data.workers.service} · {data.workers.retentionDays}-day retention</p></div>
     <Status tone={data.workers.available?"good":workersPermissionRequired?"warn":"neutral"}
      label={data.workers.available?"Observability connected":workersPermissionRequired?"Permission required":workersRetentionLimited?"Retention limit":workersNoData?"No worker data":"Unavailable"}/>
    </header>
    {data.workers.available?<div className="health-edge-metrics">
     <Metric label="Observed invocations" value={textOrDash(data.workers.invocations)} note="Counts may reflect configured log sampling"/>
     <Metric label="Observed errors" value={textOrDash(data.workers.errors)} note={data.workers.invocations?percentage(data.workers.errorRate)+" of observed invocations":"No measured denominator"} attention={Boolean(data.workers.errors)}/>
     <Metric label="Mean CPU time" value={duration(data.workers.avgCpuTimeMs)} note="Worker runtime CPU"/>
     <Metric label="p95 wall time" value={duration(data.workers.p95WallTimeMs)} note="Observed invocation duration"/>
    </div>:<div className="health-panel-empty">
     {workersPermissionRequired?"The deployment’s existing Cloudflare monitoring credential does not have Workers Observability Read. This is an internal service permission, not another user connection.":
      workersRetentionLimited?"Workers Logs are retained for up to 7 days. Select 7d or 24h to inspect this source.":
      workersNoData?"No Workers Logs keys were returned. Check that Workers Logs are enabled for this Worker and that events exist in this range.":
      data.workers.reason==="workers_observability_service_filter_unavailable"||data.workers.reason==="workers_observability_host_filter_unavailable"?"Cloudflare did not return the fields required to safely scope telemetry to this Worker and domain.":
      "Cloudflare Workers Observability is unavailable for this deployment."}
    </div>}
    <p className="health-note">Worker telemetry is separate from HTTP Analytics and AgentSam’s own operation ledger.</p>
   </section>

   <section className="health-drilldowns" aria-labelledby="health-details-heading">
    <h2 id="health-details-heading">Inspect details</h2>
    <details className="card health-disclosure" id="health-recent-failures" ref={failuresRef} open={alertsOpen}
     onToggle={event=>setAlertsOpen(event.currentTarget.open)}>
     <summary><span>Recent failures</span><small>{failures.length} returned</small></summary>
     {failures.length?<ul className="health-record-list">{failures.map((f,i)=><li key={`${f.domain}:${f.operation}:${f.occurred_at}:${i}`}>
      <div><strong>{readableOperation(f.operation)}</strong><span>{f.error_code==="object_object"?"Unclassified error":f.error_code||"Unclassified error"}</span></div><time>{stamp(f.occurred_at)}</time>
     </li>)}</ul>:<NoSource reason={data.app.available?"No failure details were returned in this range.":"The operations ledger is unavailable."}/>}
    </details>
    <details className="card health-disclosure">
     <summary><span>All returned operations</span><small>{operations.length} rows</small></summary>
     {operations.length?<ul className="health-record-list">{operations.map((o,i)=><li key={i}>
      <div><strong>{o.operation}</strong><span>{o.domain}</span></div>
      <span>{textOrDash(o.samples)} recorded · {textOrDash(o.failures)} failed · {duration(o.duration_ms)} mean</span>
     </li>)}</ul>:<NoSource reason="No operation records were returned."/>}
    </details>
    <details className="card health-disclosure">
     <summary><span>Repository events</span><small>{repo.length?drift+" drift-classified in "+repo.length+" returned":"None returned"}</small></summary>
     {repo.length?<ul className="health-record-list">{repo.map((f,i)=><li key={i}>
      <div><strong>{f.operation}</strong><span>{f.error_code==="object_object"?"Unclassified error":f.error_code||"No error code"}</span></div><span>{f.status}</span>
     </li>)}</ul>:<NoSource reason="No classified repository events were returned."/>}
    </details>
    {data.basin.enabled&&<details className="card health-disclosure"><summary><span>Basin catalog and pipelines</span>
     <small>{data.basin.status==="connected"?textOrDash(data.basin.pipelines.length)+" pipelines · "+textOrDash(data.basin.warehouses.length)+" warehouses":"Discovery unavailable"}</small></summary>
     <div className="health-disclosure-body"><BasinOverviewPanel basin={data.basin}/></div>
    </details>}
    <details className="card health-disclosure" onToggle={event=>setLogsOpen(event.currentTarget.open)}>
     <summary><span>Live diagnostic logs</span><small>On demand</small></summary>
     {logsOpen&&<div className="health-disclosure-body"><LiveDiagnosticLogs range={range} poll={fetchLogs}
       onAsk={(selected,context)=>askAgentSamAboutLogs(selected,context as unknown as Record<string,unknown>)}/></div>}
    </details>
    <details className="card health-disclosure"><summary><span>Sources and coverage</span><small>What these numbers mean</small></summary>
     <div className="health-disclosure-body"><p>Operations: {data.app.available?data.app.source:"D1 analytics unavailable"}.</p>
      <p>HTTP traffic: {data.edge.available?data.edge.source:"Cloudflare coverage unavailable"}.</p>
      <p>Worker execution: {data.workers.available?data.workers.source:"Cloudflare Workers Observability unavailable"}.</p>
      <p>{data.app.probes?.samples?`${data.app.probes.passed}/${data.app.probes.samples} observed probe checks passed.`:"No scheduled probe data was returned. Recorded operations don’t measure uptime."}</p></div>
    </details>
   </section>
  </>}
 </section>;
}
