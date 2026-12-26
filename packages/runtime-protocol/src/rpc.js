/** Transport-neutral client for the agentsam.runtime.v1 operation wire.
 * The supplied transport owns I/O and handshake authentication; credentials
 * are never included in JSON requests. Retrying an admitted operation is
 * intentionally forbidden: only definite pre-admission overload is retried.
 */
export const RUNTIME_RPC_PROTOCOL = 'agentsam.runtime.rpc.v1';
export class RuntimeRpcError extends Error {
  constructor(code, message, data) {
    super(message); this.name = 'RuntimeRpcError'; this.code = code; this.data = data;
  }
}
export function createRuntimeRpcClient(transport, { timeoutMs = 15_000, maxPending = 20, retries = 3, random = Math.random } = {}) {
  if (!transport || typeof transport.send !== 'function' || typeof transport.subscribe !== 'function') throw new TypeError('RPC transport required');
  let serial=0, closed=false, initialized=false, initialization;
  const pending=new Map(), listeners=new Set();
  const finish=(id, error, result)=>{
    const item=pending.get(id); if(!item)return;
    pending.delete(id);clearTimeout(item.timer);
    if(error)item.reject(error);else item.resolve(result);
  };
  function failAll(error){
    closed=true;
    for(const id of pending.keys())finish(id,error);
  }
  const unsubscribe=transport.subscribe(text=>{
    let value;
    try{value=JSON.parse(text)}catch{return failAll(new RuntimeRpcError(-32700,'Invalid response framing.'));}
    if(value?.method && !Object.hasOwn(value,'id')){
      for(const fn of listeners){try{fn(value.method,value.params)}catch{/* observer failure is local */}}
      return;
    }
    if(!value||!Object.hasOwn(value,'id'))return;
    if(value.error)finish(value.id,new RuntimeRpcError(value.error.code,value.error.message,value.error.data));
    else if(Object.hasOwn(value,'result'))finish(value.id,null,value.result);
    else finish(value.id,new RuntimeRpcError(-32603,'Invalid RPC response.'));
  },error=>failAll(new RuntimeRpcError(-32004,error?.message||'RPC transport closed; outcome of admitted requests is unknown.')));
  const notify=(method,params)=>transport.send(JSON.stringify({method,params}));
  function once(method,params,deadline){
    if(closed)return Promise.reject(new RuntimeRpcError(-32004,'RPC transport closed.'));
    if(pending.size>=maxPending)return Promise.reject(new RuntimeRpcError(-32001,'Client ingress full; retry later.'));
    const id=++serial;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        // A timed-out admitted operation may already have completed; never
        // replay it automatically. Cancellation is best effort.
        Promise.resolve().then(()=>notify('runtime.cancel',{id})).catch(()=>{});
        finish(id,new RuntimeRpcError(-32800,'Request timed out; completion is not confirmed.'));
      },deadline);
      pending.set(id,{resolve,reject,timer});
      Promise.resolve().then(()=>transport.send(JSON.stringify({id,method,params}))).catch(e=>finish(id,new RuntimeRpcError(-32004,e?.message||'RPC send failed.')));
    });
  }
  async function request(method,params={},options={}){
    if(method!=='initialize'&&!initialized)throw new RuntimeRpcError(-32000,'Initialize first.');
    for(let attempt=0;;attempt++){
      try{return await once(method,params,options.timeoutMs??timeoutMs);}
      catch(error){
        if(error.code!==-32001||attempt>=retries)throw error;
        await new Promise(resolve=>setTimeout(resolve,Math.min(2000,100*2**attempt)+Math.floor(random()*100)));
      }
    }
  }
  return Object.freeze({
    initialize(options={}) {
      if(!initialization)initialization=request('initialize',options).then(result=>{
        if(result?.protocol!==RUNTIME_RPC_PROTOCOL || result.runtime_protocol!=='agentsam.runtime.v1')throw new RuntimeRpcError(-32603,'Runtime RPC contract mismatch.');
        initialized=true;return result;
      }).catch(error=>{initialization=undefined;throw error});
      return initialization;
    },
    request,
    health:options=>request('runtime.health',{},options),
    capabilities:options=>request('runtime.capabilities',{},options),
    invoke:(operation,input={},options)=>request('runtime.invoke',{operation,input},options),
    subscribe(listener){listeners.add(listener);return ()=>listeners.delete(listener);},
    close(){if(!closed)failAll(new RuntimeRpcError(-32004,'RPC client closed.'));unsubscribe?.();transport.close?.();},
  });
}
