import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';

test('real workerd socket: authenticated account isolation, sequential actions, duplicate rejection',async()=>{
 const root=resolve(dirname(fileURLToPath(import.meta.url)),'../../../..');
 const impl=resolve(root,'apps/agentsam-go-worker/worker/src/browser-relay.js');
 const host=resolve(root,'apps/local-studio/backend/worker/browser-relay-host.js');
 const script=await build({stdin:{contents:`
 import {BrowserRelay} from ${JSON.stringify(impl)};
 import {handleBrowserRelay} from ${JSON.stringify(host)};
 export {BrowserRelay};
 export default {fetch(request,env){
  return handleBrowserRelay(request,{...env,IDENTITY_CHROME_EXTENSION_REDIRECT:'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.chromiumapp.org/oauth',DB:{prepare:()=>({bind:()=>({all:async()=>({results:[{tool_key:'browser_navigate',capability_key:'browser.navigate'},{tool_key:'browser_content',capability_key:'browser.read'}]})})})}},{
   resolveSession:async req=>{const token=req.headers.get('authorization');return token==='Bearer fixture-session-alpha-1'?{user:{id:'u1'},sessionId:'fixture-session-alpha-1',session:{account_id:'a1'}}:token==='Bearer fixture-session-bravo-2'?{user:{id:'u2'},sessionId:'fixture-session-bravo-2',session:{account_id:'a2'}}:null;},
   resolveAccount:async (user,account)=>user==='u1'&&account==='a1'||user==='u2'&&account==='a2'?account:null,
  });
 }};
 `,resolveDir:root,loader:'js'},bundle:true,format:'esm',write:false});
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:script.outputFiles[0].text,compatibilityDate:'2026-09-01',durableObjects:{BROWSER_RELAY:'BrowserRelay'}}));
 const origin='chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
 const action=(kind,requestId)=>({requestId,sessionId:'browser-session',tabId:'8',action:kind==='navigate'?{kind,url:'https://example.test/'}:{kind}});
 const dispatch=(token,value,site=origin)=>mf.dispatchFetch('http://localhost/api/browser-agent/action',{method:'POST',headers:{origin:site,authorization:'Bearer '+token,'content-type':'application/json'},body:JSON.stringify(value)});
 try{
  const rejected=await mf.dispatchFetch('http://localhost/api/browser-agent/socket',{headers:{origin:'https://evil.example',upgrade:'websocket','sec-websocket-protocol':'agentsam.browser.v1, session.fixture-session-alpha-1'}});
  assert.equal(rejected.status,403);
  const connected=await mf.dispatchFetch('http://localhost/api/browser-agent/socket',{headers:{origin,upgrade:'websocket','sec-websocket-protocol':'agentsam.browser.v1, session.fixture-session-alpha-1'}});
  assert.equal(connected.status,101);
  const ws=connected.webSocket;assert.ok(ws);ws.accept();const actions=[];
  ws.addEventListener('message',event=>{
   const request=JSON.parse(event.data);actions.push(request.action.kind);
   ws.send(JSON.stringify({requestId:request.requestId,sessionId:request.sessionId,tabId:request.tabId,ok:true,result:request.action.kind==='navigate'?{kind:'navigation',url:'https://example.test/'}:{kind:'page',url:'https://example.test/',text:'fixture page'}}));
  });
  assert.equal((await dispatch('wrong-token',action('read','x'))).status,401);
  assert.equal((await dispatch('fixture-session-bravo-2',action('read','y'))).status,503);
  assert.equal((await dispatch('fixture-session-alpha-1',action('read','z'),'https://evil.example')).status,403);
  assert.equal((await dispatch('fixture-session-alpha-1',action('navigate','one'))).status,200);
  const read=await dispatch('fixture-session-alpha-1',action('read','two'));assert.equal((await read.json()).result.text,'fixture page');
  assert.equal((await dispatch('fixture-session-alpha-1',action('navigate','one'))).status,409);
  assert.deepEqual(actions,['navigate','read']);ws.close();
 }finally{await mf.dispose();}
});
