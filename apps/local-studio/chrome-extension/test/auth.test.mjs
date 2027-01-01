import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';

test('extension PKCE sign-in, bearer-only requests and logout use canonical identity',async()=>{
 const originalFetch=globalThis.fetch, originalChrome=globalThis.chrome;
 const storage={};let challenge,redirect,exchanges=0;
 globalThis.chrome={identity:{
  getRedirectURL:path=>'https://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.chromiumapp.org/'+path,
  launchWebAuthFlow:async({url,interactive})=>{
   assert.equal(interactive,true);const start=new URL(url);assert.equal(start.pathname,'/api/oauth/google/start');
   challenge=start.searchParams.get('native_challenge');redirect=start.searchParams.get('native_redirect');
   return redirect+'?handoff=fixture-handoff';
  }},storage:{session:{get:async key=>({[key]:storage[key]}),set:async value=>Object.assign(storage,value),remove:async key=>{delete storage[key]}}}};
 globalThis.fetch=async(url,options)=>{
  const path=new URL(url).pathname;assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');
  if(path==='/api/oauth/native/exchange'){
   exchanges++;const body=JSON.parse(options.body);
   assert.equal(createHash('sha256').update(body.code_verifier).digest('base64url'),challenge);
   assert.equal(body.handoff,'fixture-handoff');
   return Response.json({session_id:'fixture-session-token',account_id:'account-fixture',user:{email:'test@example.test'}});
  }
  assert.equal(options.headers.get('authorization'),'Bearer fixture-session-token');return Response.json({ok:true});
 };
 try{
  const result=await build({entryPoints:[fileURLToPath(new URL('../src/auth.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node',define:{__AGENTSAM_SERVER_ORIGIN__:JSON.stringify('https://agentsam.example.test')}});
  const auth=await import('data:text/javascript;base64,'+Buffer.from(result.outputFiles[0].contents).toString('base64'));
  const session=await auth.login();assert.equal(session.account_id,'account-fixture');assert.equal(exchanges,1);
  await auth.api('/api/llm/inventory');await assert.rejects(auth.api('https://other.test/api/leak'));
  await auth.logout();assert.equal(await auth.getSession(),null);
  globalThis.chrome.identity.launchWebAuthFlow=async()=>redirect.replace('chromiumapp.org','evil.example')+'?handoff=bad';
  await assert.rejects(auth.login(),/Invalid sign-in callback/);assert.equal(exchanges,1);
 }finally{globalThis.fetch=originalFetch;globalThis.chrome=originalChrome;}
});
