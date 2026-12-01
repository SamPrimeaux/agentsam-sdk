import test from 'node:test';
import assert from 'node:assert/strict';
import { listRemoteMcpTools } from './plugin-mcp-client.js';

function mockServer(){
  const requests=[];
  const fetcher=async(url,init={})=>{
    const body=init.body?JSON.parse(init.body):null;
    requests.push({url:String(url),method:init.method,headers:{...(init.headers||{})},body});
    if(body?.method==='initialize')return new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result:{
      protocolVersion:'2025-11-25',capabilities:{tools:{}},serverInfo:{name:'test-mcp',version:'1.0.0'},
    }}),{status:200,headers:{'content-type':'application/json'}});
    if(body?.method==='notifications/initialized')return new Response(null,{status:202});
    if(body?.method==='tools/list')return new Response(JSON.stringify({jsonrpc:'2.0',id:body.id,result:{tools:[
      {name:'read_status',description:'Read current status',inputSchema:{type:'object'},annotations:{readOnlyHint:true}},
      {name:'write_record',description:'Write a record',inputSchema:{type:'object'},annotations:{readOnlyHint:false}},
    ]}}),{status:200,headers:{'content-type':'application/json'}});
    throw new Error('unexpected_mcp_method:'+body?.method);
  };
  return {requests,fetcher};
}

test('supports an unauthenticated Streamable HTTP MCP session without sending Authorization',async()=>{
  const {requests,fetcher}=mockServer();
  const tools=await listRemoteMcpTools('https://mcp.example.com/mcp','https://mcp.example.com/mcp',null,fetcher);
  assert.deepEqual(tools.map(tool=>tool.name),['read_status','write_record']);
  assert.equal(requests.length,3);
  assert.ok(requests.every(request=>!Object.keys(request.headers).some(key=>key.toLowerCase()==='authorization')));
});

test('retains bearer authentication for OAuth MCP sessions',async()=>{
  const {requests,fetcher}=mockServer();
  await listRemoteMcpTools('https://mcp.example.com/mcp','https://mcp.example.com/mcp','access-token-1234567890',fetcher);
  assert.ok(requests.filter(request=>request.body?.method!=='notifications/initialized')
    .every(request=>request.headers.authorization==='Bearer access-token-1234567890'));
});
