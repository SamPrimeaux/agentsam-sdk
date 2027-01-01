// Runtime binding probes, not another resource registry. The parity test
// compares this probe inventory with the Worker deployment configuration.
// Secret values, connection strings, object names and provider results never
// enter this response. Read-only probes only; mutations need a real workflow.
import { resolveCloudflareMemoryProfile, embedCloudflareMemoryText } from './studio-memory-cloudflare.js';

const unprobed = {
  EMAIL:'requires_intentional_email_delivery',
  AGENTSAM_ACTIVITY:'requires_verified_pipeline_event',
  CANVAS_WORKFLOW:'requires_owned_workflow_run',
  ONBOARDING_WORKFLOW:'requires_owned_workflow_run',
  EXECOS:'requires_authenticated_terminal_runtime_probe',
  PLUGIN_CATALOG:'requires_verified_catalog_consumer',
  PTY_SERVICE:'requires_verified_vpc_runtime_consumer',
  LOADER:'requires_code_mode_execution',
  ASSETS:'requires_asset_delivery_probe',
};
export const STUDIO_RESOURCE_BINDINGS=Object.freeze([
  'DB','HYPERDRIVE','WEBSITE_ASSETS','CMS_CONTENT','CAD_PROJECT_ASSETS','ARTIFACTS','COMMUNICATIONS',
  'EMAIL','AGENTSAM_ACTIVITY','CANVAS_WORKFLOW','ONBOARDING_WORKFLOW','AGENTSAM_WAI','AGENTSAM_MEMORY_VECTORIZE',
  'EXECOS','PLUGIN_CATALOG','ASRUST','PTY_SERVICE','LOADER','ASSETS','CF_VERSION_METADATA',
]);
const r2=new Set(['WEBSITE_ASSETS','CMS_CONTENT','CAD_PROJECT_ASSETS','ARTIFACTS','COMMUNICATIONS']);
export function declaredStudioBindings(env={}){
  return Object.fromEntries(STUDIO_RESOURCE_BINDINGS.map(name=>[name,Boolean(env[name])]));
}
export async function probeStudioBindings(env,{d1,probeHyperdrive}={}){
  const entries=await Promise.all(STUDIO_RESOURCE_BINDINGS.map(async name=>{
    const binding=env[name];
    if(!binding)return {name,status:'unavailable',reason:'binding_missing'};
    let probe;
    if(name==='DB')return {name,status:d1?'verified':'failed',operation:'SELECT 1',...(d1?{}:{reason:'d1_query_failed'})};
    if(r2.has(name))probe={operation:'list(limit=1)',run:()=>binding.list({limit:1})};
    if(name==='HYPERDRIVE'&&probeHyperdrive)probe={operation:'SELECT 1',run:()=>probeHyperdrive(env)};
    if(name==='AGENTSAM_MEMORY_VECTORIZE')probe={operation:'describe',run:async()=>{
      const info=await binding.describe();
      const profile=resolveCloudflareMemoryProfile();
      if(Number(info?.dimensions??info?.config?.dimensions)!==profile.dimensions)throw Error('profile_mismatch');
    }};
    if(name==='AGENTSAM_WAI')probe={operation:'embed',run:()=>embedCloudflareMemoryText(binding,'AgentSam binding readiness',resolveCloudflareMemoryProfile())};
    if(name==='ASRUST')probe={operation:'GET /health',run:async()=>{
      const res=await binding.fetch('https://auth.internal/health',{signal:AbortSignal.timeout(5000)});
      if(!res.ok)throw Error('service_unavailable');
      const data=await res.json();
      if(data?.project!=='asrust'||data?.status!=='ok')throw Error('invalid_health');
    }};
    if(name==='CF_VERSION_METADATA')return {name,status:binding.id?'verified':'failed',operation:'read_version_id',...(binding.id?{}:{reason:'version_metadata_missing_id'})};
    if(!probe)return {name,status:'unverified',reason:unprobed[name]||'no_safe_probe'};
    const started=Date.now();
    // Do not let an unresponsive bound service block diagnostics indefinitely.
    let timer;
    try{
      await Promise.race([Promise.resolve().then(probe.run),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('probe_timeout')),6000);})]);
      return {name,status:'verified',operation:probe.operation,latency_ms:Date.now()-started};
    }catch{
      return {name,status:'failed',operation:probe.operation,reason:'binding_probe_failed',latency_ms:Date.now()-started};
    }finally{clearTimeout(timer);}
  }));
  return {bindings:entries,verified:entries.filter(x=>x.status==='verified').length,count:entries.length};
}
