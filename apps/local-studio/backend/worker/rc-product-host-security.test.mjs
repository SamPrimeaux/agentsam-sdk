import assert from 'node:assert/strict';
import test from 'node:test';
import app from '../../agentsam.app.json' with {type:'json'};
import { handleAgentSamRcProduct } from './rc-product-host.js';
const origin=app.hosts.find(h=>h.role==='production').origin;
test('public RC routes fail closed without configured security; retired endpoints cannot fall through',async()=>{
  for(const path of ['/mcp','/.well-known/openid-configuration','/.well-known/oauth-authorization-server','/oauth/mcp/token']){
    const r=await handleAgentSamRcProduct(new Request(origin+path),{}, {});
    assert.equal(r.status,503,path);
  }
  for(const path of ['/oauth/mcp/connect','/mcp-oauth/authorize','/mcp-oauth/token','/mcp-oauth/register']){
    assert.equal((await handleAgentSamRcProduct(new Request(origin+path),{},{})).status,410,path);
  }
  assert.equal(await handleAgentSamRcProduct(new Request(origin+'/not-rc'),{},{}),null);
  assert.equal(await handleAgentSamRcProduct(new Request('https://independent.example.test/mcp'),{},{}),null);
});
