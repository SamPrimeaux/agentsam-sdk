import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createStudioMcpFetch } from './agentsam-rc-mcp-server.js';

const registrySource = readFileSync(new URL('./agentsam-rc-mcp-server.js', import.meta.url), 'utf8');

test('same-worker MCP requests dispatch internally while external providers use fetch',async()=>{
  const dispatched=[];
  const fetched=[];
  const env={marker:'local-env'};
  const mcpFetch=createStudioMcpFetch({
    origin:'https://agentsam.example',
    env,
    routes:{endpoint:'/mcp'},
    context:{accountId:'au_test'},
    dispatch:async(request,receivedEnv,context)=>{
      dispatched.push({url:request.url,env:receivedEnv,accountId:context.accountId,hasMcpFetch:typeof context.mcpFetch==='function'});
      if(new URL(request.url).pathname==='/mcp')return new Response('internal-mcp');
      return null;
    },
    fetcher:async request=>{
      fetched.push(request.url);
      return new Response('external-fetch');
    },
  });

  const internal=await mcpFetch('https://agentsam.example/mcp',{method:'POST',body:'{}',headers:{'content-type':'application/json'}});
  assert.equal(await internal.text(),'internal-mcp');
  assert.equal(dispatched.length,1);
  assert.equal(dispatched[0].env,env);
  assert.equal(dispatched[0].accountId,'au_test');
  assert.equal(dispatched[0].hasMcpFetch,true);

  const external=await mcpFetch('https://mcp.example.net/mcp');
  assert.equal(await external.text(),'external-fetch');
  assert.equal(fetched.length,1);

  const unrelated=await mcpFetch('https://agentsam.example/api/health');
  assert.equal(await unrelated.text(),'external-fetch');
  assert.equal(dispatched.length,1);
  assert.equal(fetched.length,2);
});

test('RC catalog registration does not advertise the retired direct-connect URL', () => {
  const metadataStart = registrySource.indexOf('const metadata = JSON.stringify');
  const metadataEnd = registrySource.indexOf('const capabilityKeys', metadataStart);
  const metadata = registrySource.slice(metadataStart, metadataEnd);
  assert.doesNotMatch(metadata, /connect_url:\\s*urls\\.connect|docs_url:\\s*urls\\.connect/);
  assert.match(registrySource, /auth_type='oauth',oauth_connect_url=NULL/);
  assert.match(registrySource, /'remote_jsonrpc','oauth',NULL,/);
});
