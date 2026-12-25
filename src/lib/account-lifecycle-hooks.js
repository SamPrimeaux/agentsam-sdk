/** Best effort delivery of explicitly enabled lifecycle observations. */
import { randomUUID } from 'node:crypto';
import { resolveAccountAuthority } from './auth.js';
import { resolveHostedOrigin } from '../remote-control/hosted-account.js';

const events=['session_start','session_end','agent_stop'];
const validSession=/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
export function registerAccountLifecycleHooks(runtime,{home,fetchImpl=fetch,resolveAuthority=resolveAccountAuthority,now=Date.now}={}) {
  let cached=null;
  async function request(origin,token,method,body) {
    const response=await fetchImpl(origin+'/api/lifecycle/hooks',{
      method,headers:{accept:'application/json',authorization:'Bearer '+token,...(body?{'content-type':'application/json'}:{})},
      ...(body?{body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(1200),
    });
    if(response.status===404||response.status===401)return null;
    if(!response.ok)throw new Error('account_lifecycle_unavailable');
    const result=await response.json();
    if(!result?.ok)throw new Error('account_lifecycle_unavailable');
    return result;
  }
  for(const hook of events)runtime.register(hook,{
    id:'account-lifecycle-'+hook,priority:110,failure_mode:'open',timeout_ms:4000,
    handler:async envelope=>{
      const sessionId=envelope.invocation?.session_id;
      if(typeof sessionId!=='string'||!validSession.test(sessionId)||envelope.input?.status==='reloading_hooks')return {};
      try{
        const auth=await resolveAuthority({credentialRole:'session',home,fetchImpl});
        if(!auth?.value)return {};
        const {origin}=resolveHostedOrigin({},auth);
        if(!origin||!origin.startsWith('https://')||new URL(origin).origin!==origin)return {};
        const event='agentsam.'+hook;
        if(!cached||cached.origin!==origin||cached.token!==auth.value||cached.expires<=now()){
          const config=await request(origin,auth.value,'GET');
          cached={origin,token:auth.value,expires:now()+30000,events:Array.isArray(config?.events)?config.events:[]};
        }
        if(!cached.events.includes(event))return {};
        const result=await request(origin,auth.value,'POST',{event,eventId:randomUUID(),sessionId});
        if(!result){cached=null;return {};}
        return {metadata:{account_lifecycle:{accepted:result.accepted===true,dispatched:Number(result.dispatched)||0,duplicates:Number(result.duplicates)||0}}};
      }catch{
        cached=null;
        throw new Error('account_lifecycle_unavailable');
      }
    },
  });
}
