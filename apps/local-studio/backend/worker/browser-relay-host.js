import {isBrowserActionRequest} from '../../../../packages/agentsam-browser-surface/src/actions.ts';
import {browserToolsForAccount,browserToolAdapters} from '../../../../packages/agentsam-browser-surface/src/registered-tools.ts';
const json=(value,status)=>Response.json(value,{status,headers:{'cache-control':'no-store'}});
function extensionOrigin(env){
  const value=String(env.IDENTITY_CHROME_EXTENSION_REDIRECT||'');
  const match=/^https:\/\/([a-p]{32})\.chromiumapp\.org\/oauth$/.exec(value);
  return match?'chrome-extension://'+match[1]:null;
}
export async function handleBrowserRelay(request,env,{resolveSession,resolveAccount}){
  const path=new URL(request.url).pathname, connect=path==='/api/browser-agent/socket';
  if(!env.BROWSER_RELAY)return json({ok:false,error:'browser_relay_unavailable'},503);
  const expected=extensionOrigin(env);
  if(!expected||request.headers.get('origin')!==expected)return json({ok:false,error:'invalid_extension_origin'},403);
  let authRequest=request;
  if(connect){
    if(request.method!=='GET'||request.headers.get('upgrade')?.toLowerCase()!=='websocket')return json({ok:false,error:'upgrade_required'},426);
    const protocols=(request.headers.get('sec-websocket-protocol')||'').split(',').map(v=>v.trim());
    const credentials=protocols.filter(v=>v.startsWith('session.'));
    if(!protocols.includes('agentsam.browser.v1')||credentials.length!==1||!/^session\.[A-Za-z0-9._~-]{16,512}$/.test(credentials[0]))return json({ok:false,error:'unauthorized'},401);
    const bearer=credentials[0].slice(8);
    authRequest=new Request(request.url,{headers:{authorization:'Bearer '+bearer}});
  }else{
    if(path!=='/api/browser-agent/action'||request.method!=='POST')return json({ok:false,error:'not_found'},404);
    if(!request.headers.get('authorization')?.startsWith('Bearer '))return json({ok:false,error:'unauthorized'},401);
    // Do not permit fallback to ambient session cookies.
    authRequest=new Request(request.url,{headers:{authorization:request.headers.get('authorization')}});
  }
  const ctx=await resolveSession(authRequest);
  const account=ctx?.user?.id&&await resolveAccount(ctx.user.id,ctx.session?.account_id);
  if(!account||!ctx?.sessionId)return json({ok:false,error:'unauthorized'},401);
  // Never put an actual session bearer into the Durable Object address or request.
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(account+'\0'+ctx.sessionId));
  const key=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
  const stub=env.BROWSER_RELAY.get(env.BROWSER_RELAY.idFromName(key));
  if(connect)return stub.fetch(new Request('https://private.browser/connect',{headers:{upgrade:'websocket','sec-websocket-protocol':'agentsam.browser.v1'}}));
  const length=Number(request.headers.get('content-length')||0);
  if(length>70000)return json({ok:false,error:'action_too_large'},413);
  const raw=await request.text();
  if(raw.length>70000)return json({ok:false,error:'action_too_large'},413);
  let action;try{action=JSON.parse(raw);}catch{return json({ok:false,error:'invalid_action'},400);}
  if(!isBrowserActionRequest(action))return json({ok:false,error:'invalid_action'},400);
  const available=await browserToolsForAccount(env.DB,account);
  const offered=available.some(tool=>browserToolAdapters[tool.name].kind===action.action.kind);
  if(!offered)return json({ok:false,error:'browser_tool_not_authorized'},403);
  return stub.fetch(new Request('https://private.browser/dispatch',{method:'POST',headers:{'content-type':'application/json'},body:raw}));
}
