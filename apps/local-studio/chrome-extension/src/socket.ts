import {getSession,origin} from './auth.js';
import {isBrowserActionRequest} from '../../../../packages/agentsam-browser-surface/src/actions.js';
import {BrowserExecutor} from './executor.js';
export class BrowserSocket{
  private socket:WebSocket|null=null;
  private timer:ReturnType<typeof setTimeout>|null=null;
  private ping:ReturnType<typeof setInterval>|null=null;
  private stopped=false;
  private delay=1000;
  constructor(private executor:BrowserExecutor,private state:(status:string)=>void){}
  async start(){
    if(this.stopped)return;
    const session=await getSession();
    if(this.stopped||!session)return;
    const url=new URL('/api/browser-agent/socket',origin);url.protocol='wss:';
    const ws=new WebSocket(url,['agentsam.browser.v1','session.'+session.session_id]);this.socket=ws;
    ws.onopen=()=>{if(this.socket!==ws||this.stopped)return;this.delay=1000;this.state('Browser connected');this.ping=setInterval(()=>{if(ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify({type:'ping'}));},15000);};
    ws.onmessage=async event=>{
      if(this.stopped||this.socket!==ws||typeof event.data!=='string'||event.data.length>70000)return;
      let value:unknown;try{value=JSON.parse(event.data);}catch{return;}
      if(!isBrowserActionRequest(value))return;
      this.state('Browser action: '+value.action.kind);
      const result=await this.executor.execute(value);
      if(!this.stopped&&this.socket===ws&&ws.readyState===WebSocket.OPEN)ws.send(JSON.stringify(result));
    };
    ws.onclose=()=>{
      if(this.socket!==ws||this.stopped)return;
      if(this.ping)clearInterval(this.ping);this.ping=null;
      this.state('Browser disconnected; reconnecting');
      this.timer=setTimeout(()=>void this.start().catch(()=>this.stop()),this.delay);
      this.delay=Math.min(15000,this.delay*2);
    };
    ws.onerror=()=>ws.close();
  }
  ready(){return this.socket?.readyState===WebSocket.OPEN;}
  stop(){this.stopped=true;this.executor.stop();if(this.timer)clearTimeout(this.timer);if(this.ping)clearInterval(this.ping);this.socket?.close();this.socket=null;this.state('Browser control stopped');}
}
