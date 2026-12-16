import test from "node:test";
import assert from "node:assert/strict";
import {fetchCloudflareWorkersObservability} from "../backend/admin/analytics-live-logs.js";

const ACCOUNT="0123456789abcdef0123456789abcdef";
const TOKEN="test-token";
const NOW=Date.UTC(2026,11,16,1,0,0);
const ENV={CLOUDFLARE_ACCOUNT_ID:ACCOUNT,CLOUDFLARE_API_TOKEN:TOKEN};
function response(result,{status=200,success=true,errors=[]}={}){
 return {ok:status>=200&&status<300,status,json:async()=>({success,result,errors})};
}
test("queries real Workers Observability keys, calculations and errors with tenant-safe filters",async()=>{
 const calls=[];
 const events=[{
  timestamp:NOW-1000,
  $metadata:{service:"fuelnfreetime",level:"error",message:"Authorization: Bearer secret-token",requestId:"req-1",rayId:"ray-1",startTime:NOW-1000},
  $workers:{outcome:"exception",scriptName:"fuelnfreetime",wallTimeMs:42,event:{request:{url:"https://example.com/api/orders?token=secret"}}},
 }];
 const queue=[
  response([
   {key:"$metadata.service",type:"string"},
   {key:"$workers.event.request.url",type:"string"},
   {key:"$workers.outcome",type:"string"},
   {key:"$workers.cpuTimeMs",type:"number"},
   {key:"$workers.wallTimeMs",type:"number"},
  ]),
  response({calculations:[
   {alias:"invocations",aggregates:[{value:200}]},
   {alias:"avg_cpu_time_ms",aggregates:[{value:4.5}]},
   {alias:"p95_wall_time_ms",aggregates:[{value:120}]},
  ]}),
  response({calculations:[{alias:"errors",aggregates:[{value:3}]}]}),
  response({events:{count:3,events}}),
 ];
 const fetchImpl=async(url,init)=>{
  calls.push({url,body:JSON.parse(init.body)});
  return queue.shift();
 };
 const result=await fetchCloudflareWorkersObservability(ENV,{
  windowSeconds:86400,service:"fuelnfreetime",hosts:{host:"example.com",www:"www.example.com"},
  includeEvents:true,fetchImpl,now:NOW,
 });
 assert.equal(result.ok,true);
 assert.equal(result.available,true);
 assert.equal(result.status,"connected");
 assert.equal(result.invocations,200);
 assert.equal(result.errors,3);
 assert.equal(result.errorRate,1.5);
 assert.equal(result.avgCpuTimeMs,4.5);
 assert.equal(result.p95WallTimeMs,120);
 assert.equal(result.recentErrors.length,1);
 assert.equal(result.recentErrors[0].route,"/api/orders");
 assert.match(result.recentErrors[0].message,/\[redacted\]/);
 assert.equal(calls.length,4);
 assert.match(calls[0].url,/workers\/observability\/telemetry\/keys$/);
 assert.equal(calls[0].body.datasets[0],"cloudflare-workers");
 assert.equal(calls[1].body.timeframe.from,NOW-86400*1000);
 const filters=calls[1].body.parameters.filters;
 assert.ok(filters.some(filter=>filter.key==="$metadata.service"&&filter.value==="fuelnfreetime"));
 assert.ok(filters.some(filter=>filter.kind==="group"&&filter.filters.some(item=>item.value==="example.com")));
 assert.match(calls[1].url,/workers\/observability\/telemetry\/query$/);
});
test("does not issue a broad account query when tenant scoping keys are absent",async()=>{
 const result=await fetchCloudflareWorkersObservability(ENV,{
  windowSeconds:3600,service:"fuelnfreetime",hosts:{host:"example.com",www:"www.example.com"},
  fetchImpl:async()=>response([{key:"$metadata.service",type:"string"}]),now:NOW,
 });
 assert.equal(result.available,false);
 assert.equal(result.status,"schema_unavailable");
 assert.equal(result.reason,"workers_observability_host_filter_unavailable");
});
test("reports Cloudflare's seven-day retention limit without truncating the selected range",async()=>{
 let calls=0;
 const result=await fetchCloudflareWorkersObservability(ENV,{
  windowSeconds:30*86400,fetchImpl:async()=>{calls++;throw new Error("must not query");},now:NOW,
 });
 assert.equal(result.status,"retention_limit");
 assert.equal(result.maxDays,7);
 assert.equal(calls,0);
});
test("reports a missing existing service credential without creating another setup path",async()=>{
 let calls=0;
 const result=await fetchCloudflareWorkersObservability({},{
  fetchImpl:async()=>{calls++;throw new Error("must not query");},now:NOW,
 });
 assert.equal(result.status,"not_configured");
 assert.equal(result.reason,"cloudflare_logs_credential_required");
 assert.equal(calls,0);
});
test("maps a Cloudflare permission denial to an optional capability requirement",async()=>{
 const result=await fetchCloudflareWorkersObservability(ENV,{
  windowSeconds:3600,fetchImpl:async()=>response(null,{status:403,success:false,errors:[{message:"Missing Workers Observability Read"}]}),now:NOW,
 });
 assert.equal(result.status,"permission_required");
 assert.equal(result.reason,"cloudflare_workers_observability_permission_required");
 assert.equal(result.httpStatus,403);
});
