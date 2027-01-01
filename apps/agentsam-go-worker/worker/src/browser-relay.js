// Private account/session-scoped Durable Object. No public Worker route delegates here.
import {isBrowserActionRequest,isBrowserActionResult} from '../../../../packages/agentsam-browser-surface/src/actions.ts';
const json=(value,status=200)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
export class BrowserRelay {
  constructor(){this.socket=null;this.pending=new Map();this.seen=new Set();}
  disconnect(socket){
    if(this.socket!==socket)return;
    this.socket=null;
    for(const [id,job] of this.pending){clearTimeout(job.timer);job.resolve(json({ok:false,error:'browser_disconnected',requestId:id},503));}
    this.pending.clear();
  }
  async fetch(request){
    const path=new URL(request.url).pathname;
    if(path==='/connect'&&request.headers.get('upgrade')?.toLowerCase()==='websocket'){
      if(this.socket){try{this.socket.close(1000,'replaced');}catch{}this.disconnect(this.socket);}
      const pair=new WebSocketPair(), [client,server]=Object.values(pair);
      this.socket=server;
      server.accept();
      server.addEventListener('message',event=>{
        if(this.socket!==server||typeof event.data!=='string'||event.data.length>8_100_000)return;
        let message;try{message=JSON.parse(event.data);}catch{return;}
        if(message?.type==='ping'){server.send(JSON.stringify({type:'pong'}));return;}
        if(!isBrowserActionResult(message))return;
        const job=this.pending.get(message.requestId);
        if(!job||message.sessionId!==job.sessionId||message.tabId!==job.tabId)return;
        this.pending.delete(message.requestId);clearTimeout(job.timer);job.resolve(json(message));
      });
      server.addEventListener('close',()=>this.disconnect(server));
      server.addEventListener('error',()=>this.disconnect(server));
      return new Response(null,{status:101,webSocket:client,headers:{'Sec-WebSocket-Protocol':'agentsam.browser.v1'}});
    }
    if(path!=='/dispatch'||request.method!=='POST')return json({ok:false,error:'not_found'},404);
    let action;try{action=await request.json();}catch{return json({ok:false,error:'invalid_action'},400);}
    if(!isBrowserActionRequest(action))return json({ok:false,error:'invalid_action'},400);
    if(!this.socket)return json({ok:false,error:'browser_offline'},503);
    // A timed-out mutation is ambiguous; never automatically replay it.
    if(this.seen.has(action.requestId))return json({ok:false,error:'duplicate_action'},409);
    if(this.pending.size||this.seen.size>=256)return json({ok:false,error:'browser_busy'},409);
    this.seen.add(action.requestId);
    return new Promise(resolve=>{
      const timer=setTimeout(()=>{this.pending.delete(action.requestId);resolve(json({ok:false,error:'browser_timeout'},504));},20000);
      this.pending.set(action.requestId,{resolve,timer,sessionId:action.sessionId,tabId:action.tabId});
      try{this.socket.send(JSON.stringify(action));}catch{this.disconnect(this.socket);}
    });
  }
}
