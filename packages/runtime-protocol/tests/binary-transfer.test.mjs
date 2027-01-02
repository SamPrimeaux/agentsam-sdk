import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { dispatch } from '../src/dispatch.js';
const chunk=new Uint8Array(64*1024).fill(0xab);
const count=384, bytes=chunk.length*count;
const hash=createHash('sha256');
for(let i=0;i<count;i++)hash.update(chunk);
const sha256=hash.digest('hex');
const files={schema:'agentsam.machine-fs.v1',operations:['write','create'],binary_create:true};
const response=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
for(const lane of ['local','remote','sandbox'])test('verified 24 MiB binary transfer via '+lane+' retries the same selected machine',async()=>{
  const connection={id:'conn_'+lane,runtime_adapter:'agentsamd',base_url:'https://'+lane+'.test',token:'test-token',filesystem_capabilities:files,execution_lane:lane};
  let opens=0,writes=0;
  const binarySource={bytes,sha256,async open(){
    opens++;let sent=0;
    return new ReadableStream({pull(controller){if(sent===count)controller.close();else{controller.enqueue(chunk);sent++;}}});
  }};
  const result=await dispatch({connection,job:{operation:'filesystem.write',input:{path:'/selected/name.bin',overwrite:false},binarySource},maxAttempts:2,sleep:async()=>{},fetch:async(url,init)=>{
    const request=new URL(url);
    assert.equal(request.hostname,lane+'.test');
    assert.equal(init.headers['X-Agentsamd-Token'],'test-token');
    if(request.pathname==='/v1/fs/capabilities')return response(files);
    assert.equal(request.pathname,'/v1/fs/create');
    assert.equal(request.searchParams.get('path'),'/selected/name.bin');
    assert.equal(request.searchParams.get('bytes'),String(bytes));
    assert.equal(request.searchParams.get('sha256'),sha256);
    assert.equal(init.headers['Content-Type'],'application/octet-stream');
    const actual=createHash('sha256');let n=0;
    for await(const page of init.body){actual.update(page);n+=page.length;}
    assert.equal(n,bytes);assert.equal(actual.digest('hex'),sha256);
    if(++writes===1)throw Error('response lost after successful publish');
    return response({ok:true,path:'/selected/name.bin',bytes,sha256,created:false});
  }});
  assert.equal(result.ok,true);assert.equal(opens,2);assert.equal(writes,2);
});
test('unsupported daemon does not open original or fall back to JSON write',async()=>{
  let opens=0,requests=0;
  const out=await dispatch({connection:{id:'conn',runtime_adapter:'agentsamd',base_url:'https://test.local',filesystem_capabilities:files},job:{operation:'filesystem.write',input:{path:'/selected/name.bin',overwrite:false},binarySource:{bytes,sha256,open:async()=>{opens++;throw Error('unexpected original read');}}},fetch:async()=>{requests++;return response({...files,binary_create:false});}});
  assert.equal(out.ok,false);assert.equal(out.error.code,'binary_transfer_unsupported');assert.equal(opens,0);assert.equal(requests,1);
});
