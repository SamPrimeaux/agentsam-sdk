import {isBrowserActionRequest,isBrowserNavigationUrl,type BrowserActionRequest,type BrowserActionResult,type BrowserActionData,type BrowserActionErrorCode} from '../../../../packages/agentsam-browser-surface/src/actions.js';
import {chromeApi,type ChromeApi,type Tab} from './chrome-api.js';
import {executePageAction} from './page-actions.js';
const codes = new Set<BrowserActionErrorCode>(['invalid_action','unauthorized','origin_not_granted','tab_not_found','sensitive_field','element_not_found','unsupported','offline','busy','cancelled','timeout','failed']);
const cleanUrl = (value: string) => {const url=new URL(value);return url.origin+url.pathname};
export class BrowserExecutor {
  private tabs=new Set<number>();
  private completed=new Map<string,BrowserActionResult>();
  private current=false;
  private stopped=false;
  constructor(readonly sessionId:string,initialTab:number,private readonly api:ChromeApi=chromeApi){this.tabs.add(initialTab);}
  stop(){this.stopped=true;}
  async allow(url:unknown):Promise<string>{
    if(!isBrowserNavigationUrl(url))throw new Error('origin_not_granted');
    const origin=new URL(url).origin;
    if(!await this.api.permissions.contains({origins:[origin+'/*']}))throw new Error('origin_not_granted');
    if(this.stopped)throw new Error('cancelled');
    return origin;
  }
  async tab(id:string|undefined):Promise<Tab & {id:number;url:string}>{
    if(!id || !/^\d+$/.test(id)||!this.tabs.has(Number(id)))throw new Error('tab_not_found');
    const tab=await this.api.tabs.get(Number(id));
    if(tab.id===undefined||!tab.url)throw new Error('tab_not_found');
    await this.allow(tab.url);
    return tab as Tab & {id:number;url:string};
  }
  async execute(request:BrowserActionRequest):Promise<BrowserActionResult>{
    const key={requestId:request.requestId,sessionId:request.sessionId,...(request.tabId?{tabId:request.tabId}:{})};
    const fail=(code:BrowserActionErrorCode):BrowserActionResult=>({...key,ok:false,error:{code,message:code}});
    if(!isBrowserActionRequest(request))return fail('invalid_action');
    if(request.sessionId!==this.sessionId)return fail('unauthorized');
    if(this.stopped)return fail('cancelled');
    const prior=this.completed.get(request.requestId);
    // Never repeat an interaction because a socket reconnected.
    if(prior)return prior;
    if(this.current)return fail('busy');
    if(this.completed.size>=256)return fail('busy');
    this.current=true;
    let result:BrowserActionResult;
    try{
      const action=request.action;
      let data:BrowserActionData;
      if(action.kind==='tabs'){
        if(action.operation==='list'){
          const tabs=[];
          for(const id of this.tabs){try{const tab=await this.tab(String(id));tabs.push({tabId:String(id),url:cleanUrl(tab.url),title:tab.title?.slice(0,1024),active:!!tab.active});}catch{/* inaccessible tab */}}
          data={kind:'tabs',tabs};
        }else if(action.operation==='create'){
          await this.allow(action.url);
          const tab=await this.api.tabs.create({url:action.url,active:true});
          if(tab.id===undefined)throw new Error('tab_not_found');
          this.tabs.add(tab.id);
          data={kind:'tabs',tabs:[{tabId:String(tab.id),url:cleanUrl(action.url),active:true}]};
        }else{
          const tab=await this.tab(action.targetTabId);
          if(action.operation==='activate')await this.api.tabs.update(tab.id,{active:true});
          else {await this.api.tabs.remove(tab.id);this.tabs.delete(tab.id);}
          data={kind:'interaction',performed:true};
        }
      }else{
        const tab=await this.tab(request.tabId);
        if(action.kind==='navigate'){
          await this.allow(action.url);
          await this.api.tabs.update(tab.id,{url:action.url});
          // Never report a requested URL as a completed navigation. Recheck redirects
          // against the actual committed origin and wait for the load to settle.
          let loaded:Tab|undefined;
          const deadline=Date.now()+12000;
          while(Date.now()<deadline){
            if(this.stopped)throw new Error('cancelled');
            const current=await this.api.tabs.get(tab.id);
            if(current.pendingUrl)await this.allow(current.pendingUrl);
            if(current.status==='complete'&&current.url&&!current.pendingUrl){await this.allow(current.url);loaded=current;break;}
            await new Promise(resolve=>setTimeout(resolve,200));
          }
          if(!loaded?.url)throw new Error('timeout');
          data={kind:'navigation',url:cleanUrl(loaded.url)};
        }else if(action.kind==='screenshot'){
          // Chrome captureVisibleTab can include passwords, payment fields or a different tab
          // after a focus race. Do not expose it until reliable redaction is proven.
          throw new Error('unsupported');
        }else{
          const origin=await this.allow(tab.url);
          const [execution]=await this.api.scripting.executeScript({target:{tabId:tab.id},func:executePageAction,args:[action,origin]});
          if(!execution?.result)throw new Error('failed');
          data=execution.result;
        }
      }
      result=this.stopped?fail('cancelled'):{...key,ok:true,result:data};
    }catch(err){const code=(err instanceof Error?err.message:'failed') as BrowserActionErrorCode;result=fail(codes.has(code)?code:'failed');}
    finally{this.current=false;}
    this.completed.set(request.requestId,result);return result;
  }
}
