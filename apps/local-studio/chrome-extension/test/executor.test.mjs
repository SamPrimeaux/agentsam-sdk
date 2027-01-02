import test from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';
const bundle=await build({entryPoints:[fileURLToPath(new URL('../src/executor.ts',import.meta.url))],bundle:true,write:false,format:'esm',platform:'node'});
const {BrowserExecutor}=await import('data:text/javascript;base64,'+Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
function fixture(){
  let writes=0, authorized=true;
  const api={permissions:{contains:async({origins})=>authorized&&origins[0]==='https://example.test/*'},tabs:{get:async id=>({id,url:'https://example.test/page',active:true}),update:async()=>{writes++}},scripting:{executeScript:async()=>{writes++;return [{result:{kind:'interaction',performed:true}}]}}};
  const ex=new BrowserExecutor('session',8,api);
  const req=(action,requestId='one',tabId='8',sessionId='session')=>({requestId,sessionId,tabId,action});
  return {ex,req,writes:()=>writes,revoke:()=>{authorized=false}};
}
test('session, tab and current origin must be authorized',async()=>{
  const {ex,req,writes,revoke}=fixture();
  assert.equal((await ex.execute(req({kind:'click',selector:'button'},'a','9'))).error.code,'tab_not_found');
  assert.equal((await ex.execute(req({kind:'click',selector:'button'},'b','8','wrong'))).error.code,'unauthorized');
  assert.equal((await ex.execute(req({kind:'navigate',url:'https://elsewhere.test/'},'c'))).error.code,'origin_not_granted');
  revoke();assert.equal((await ex.execute(req({kind:'click',selector:'button'},'d'))).error.code,'origin_not_granted');
  assert.equal(writes(),0);
});
test('reconnect duplicates cannot repeat clicks; stop prevents subsequent actions',async()=>{
  const {ex,req,writes}=fixture();
  const action=req({kind:'click',selector:'button'});
  assert.equal((await ex.execute(action)).ok,true);
  assert.equal((await ex.execute(action)).ok,true);assert.equal(writes(),1);
  ex.stop();assert.equal((await ex.execute(req({kind:'click',selector:'button'},'two'))).error.code,'cancelled');
});
test('screenshots remain disabled until safe redaction exists',async()=>{
  const {ex,req,writes}=fixture();
  assert.equal((await ex.execute(req({kind:'screenshot'}))).error.code,'unsupported');
  assert.equal(writes(),0);
});
