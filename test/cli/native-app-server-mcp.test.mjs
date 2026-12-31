import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { test } from 'node:test';
import { listNativeMcpTools, nativeDiscoveryParams } from '../../src/mcp/native-app-server.js';
import { listMcpTools, callMcpTool } from '../../src/mcp/client.js';

const server = { protocol: 'streamable_http', url: 'https://example.test/mcp', auth: {
  type: 'oauth', resource: 'https://example.test/mcp', token: 'fixture-secret',
}};
const resolver = () => ({ available: true, path: '/verified/agentsam-app-server' });

function fakeSpawn({ protocol = 'agentsam.app.v1', error = null } = {}) {
  const messages = [];
  let invocation;
  const spawnImpl = (binary, args, options) => {
    invocation = { binary, args, options };
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.kill = () => { queueMicrotask(() => child.emit('close', 1)); };
    child.stdin = new Writable({
      write(chunk, encoding, cb) {
        const request = JSON.parse(String(chunk));
        messages.push(request);
        cb();
        queueMicrotask(() => {
          if (request.method === 'initialize') {
            child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,result:{protocol,methods:['mcp/tools/list','mcp/tools/call']}}) + '\n');
          } else {
            const response = error ? { error: { message: error } } : request.method === 'mcp/tools/call'
              ? { result:{transport:'streamable_http',tool_result:{content:[{type:'text',text:'ok'}]}} }
              : {result:{transport:'streamable_http',tools:[{name:'fixture'}]}};
            child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:2,...response}) + '\n');
            child.emit('close', 0);
          }
        });
      }
    });
    return child;
  };
  return { messages, spawnImpl, invocation: () => invocation };
}

test('only an explicit, eligible resource-bound connection is projected', () => {
  assert.equal(nativeDiscoveryParams({...server, protocol:'sse'}), null);
  assert.equal(nativeDiscoveryParams({...server, auth:{...server.auth, resource:'https://elsewhere.test/mcp'}}), null);
  assert.equal(nativeDiscoveryParams({...server, auth:{...server.auth, expires_at:'2000-01-01'}}), null);
  assert.equal(nativeDiscoveryParams({...server, url:'http://example.test/mcp'}), null);
  assert.equal(nativeDiscoveryParams({...server, auth:{type:'platform',token:'secret'}}), null);
  assert.equal(nativeDiscoveryParams(server).credential.resource, server.url);
});

test('SDK uses compatible managed native discovery and sends credential only via stdin after handshake', async () => {
  const fixture = fakeSpawn();
  const result = await listMcpTools(server, {resolveNativeAppServer:resolver, spawnImpl:fixture.spawnImpl});
  assert.equal(result.backend, 'native');
  assert.equal(result.count, 1);
  assert.equal(fixture.messages.length, 2);
  assert.deepEqual(fixture.messages[0], {jsonrpc:'2.0',id:1,method:'initialize'});
  assert.equal(fixture.messages[1].params.credential.bearer, 'fixture-secret');
  assert.equal(fixture.invocation().binary, '/verified/agentsam-app-server');
  assert.equal(fixture.invocation().options.shell, false);
  assert.ok(!JSON.stringify(fixture.invocation()).includes('fixture-secret'));
});

test('protocol mismatch does not disclose any credentials and does not fall back', async () => {
  const fixture = fakeSpawn({protocol:'wrong'});
  const result = await listMcpTools(server, {resolveNativeAppServer:resolver,spawnImpl:fixture.spawnImpl});
  assert.equal(result.error, 'native_app_server_protocol_mismatch');
  assert.equal(fixture.messages.length, 1);
  assert.ok(!JSON.stringify(fixture.messages).includes('fixture-secret'));
});

test('native discovery errors are redacted and not retried via another transport', async () => {
  const fixture = fakeSpawn({error:'unexpected fixture-secret'});
  const result = await listMcpTools(server, {resolveNativeAppServer:resolver,spawnImpl:fixture.spawnImpl});
  assert.equal(result.error, 'native_app_server_discovery_failed');
  assert.ok(!JSON.stringify(result).includes('fixture-secret'));
});

test('SDK tool invocation preserves result and dispatches only once', async () => {
  const fixture = fakeSpawn();
  const result = await callMcpTool(server, 'fixture_read', {key:'value'}, {resolveNativeAppServer:resolver,spawnImpl:fixture.spawnImpl,timeoutMs:5000});
  assert.equal(result.backend,'native');
  assert.equal(result.ok,true);
  assert.equal(result.result.content[0].text,'ok');
  assert.equal(fixture.messages.filter(msg=>msg.method==='mcp/tools/call').length,1);
  assert.deepEqual(fixture.messages[1].params.arguments,{key:'value'});
});

test('ambiguous native tool failure is not replayed or downgraded', async () => {
  const fixture=fakeSpawn({error:'mcp_tool_call_outcome_unknown'});
  const result=await callMcpTool(server,'fixture_write',{}, {resolveNativeAppServer:resolver,spawnImpl:fixture.spawnImpl,timeoutMs:5000});
  assert.equal(result.ok,false);
  assert.equal(result.outcome,'unknown');
  assert.equal(fixture.messages.filter(msg=>msg.method==='mcp/tools/call').length,1);
});

test('managed runtime integrity failure cannot silently fall back', async () => {
  const result = await listMcpTools(server, {resolveNativeAppServer:()=>({available:false,reason:'managed-app-server-integrity-failed'})});
  assert.equal(result.error,'native_app_server_integrity_failed');
});

test('absence of a managed native runtime leaves legacy transport available', async () => {
  assert.equal(await listNativeMcpTools(server, {resolveNativeAppServer:()=>({available:false})}), null);
});

// Explicit integration fixture: ordinary SDK unit tests need no Rust compiler.
// Release validation builds the exact candidate binary and supplies its path.
test('real SDK → app-server stdio → RMCP → resource-bound MCP server', {
  skip: !process.env.AGENTSAM_TEST_NATIVE_APP_SERVER,
}, async () => {
  const { createServer } = await import('node:http');
  const observed = [];
  const http = createServer(async (req, res) => {
    if (req.method !== 'POST') { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const input = JSON.parse(Buffer.concat(chunks));
    observed.push({method:input.method, authorized:req.headers.authorization === 'Bearer fixture-live-token'});
    if (req.headers.authorization !== 'Bearer fixture-live-token') { res.writeHead(401).end(); return; }
    if (input.method === 'notifications/initialized') { res.writeHead(202).end(); return; }
    let result;
    if (input.method === 'initialize' && input.params.protocolVersion !== '2025-11-25') { res.writeHead(400).end(); return; }
    if (input.method === 'initialize') {
      result = {protocolVersion:input.params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'local-conformance',version:'1'}};
    } else if (input.method === 'tools/list') {
      const offset = Number(input.params?.cursor ?? 0);
      result = {
        tools: Array.from({length:100},(_,i)=>({
          name: offset+i===0?'fixture_read':'fixture_'+(offset+i),
          description:'Read fixture ' + 'x'.repeat(1800),
          inputSchema:{type:'object'},
        })),
        ...(offset+100<3000?{nextCursor:String(offset+100)}:{}),
      };
    } else if (input.method === 'tools/call' && input.params?.name === 'fixture_read') {
      result = {content:[{type:'text',text:'fixture value'}]};
    } else { res.writeHead(400).end(); return; }
    res.writeHead(200, {'Content-Type':'application/json'}).end(JSON.stringify({jsonrpc:'2.0',id:input.id,result}));
  });
  await new Promise(resolve => http.listen(0,'127.0.0.1',resolve));
  try {
    const url = 'http://127.0.0.1:' + http.address().port + '/mcp';
    const result = await listMcpTools({protocol:'streamable_http',url,auth:{type:'oauth',resource:url,token:'fixture-live-token'}}, {
      resolveNativeAppServer:()=>({available:true,path:process.env.AGENTSAM_TEST_NATIVE_APP_SERVER}),
      timeoutMs:5000,
    });
    assert.equal(result.backend,'native');
    assert.equal(result.tools[0]?.name,'fixture_read');
    assert.equal(result.count,3000);
    assert.equal(result.tools.at(-1).name,'fixture_2999');
    assert.ok(Buffer.byteLength(JSON.stringify(result.tools))>4*1024*1024);
    // The legacy JS transport must walk all pages too.
    const legacy=await listMcpTools({protocol:'streamable_http',url,auth:{type:'oauth',resource:url,token:'fixture-live-token'}},{
      resolveNativeAppServer:()=>({available:false,reason:'desktop-bundle-not-installed'}),timeoutMs:5000,
    });
    assert.equal(legacy.count,3000);
    assert.ok(observed.some(item=>item.method==='initialize'));
    assert.ok(observed.some(item=>item.method==='tools/list'));
    const call=await callMcpTool({protocol:'streamable_http',url,auth:{type:'oauth',resource:url,token:'fixture-live-token'}},'fixture_read',{}, {
      resolveNativeAppServer:()=>({available:true,path:process.env.AGENTSAM_TEST_NATIVE_APP_SERVER}),timeoutMs:5000,
    });
    assert.equal(call.backend,'native');
    assert.equal(call.ok,true);
    assert.equal(call.result.content[0].text,'fixture value');
    assert.equal(observed.filter(item=>item.method==='tools/call').length,1);
    assert.ok(observed.every(item=>item.authorized));
  } finally { await new Promise(resolve=>http.close(resolve)); }
});
