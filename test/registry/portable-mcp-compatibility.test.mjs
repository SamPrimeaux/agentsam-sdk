import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fetchMcpServerCatalog, listKnownServers, writeMcpServer } from '../../src/mcp/authority.js';
import { IAM_MCP_RESOURCE, IAM_MCP_SCOPE, IAM_MCP_WRITE_SCOPE, mcpOAuthHasWriteScope, resolveMcpResourceServer } from '../../src/mcp/oauth-connection.js';
import { createMcpD1Bridge, MCP_D1_READ_TOOLS } from '../../src/capabilities/mcp-d1-bridge.js';

const homeFor = t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-portability-'));
  t.after(() => fs.rmSync(home, {recursive:true,force:true}));
  return home;
};
const setup = (home, auth) => writeMcpServer('inneranimalmedia', {
  url:IAM_MCP_RESOURCE, clients:['agentsam'], auth
}, {home});
const oauth = (overrides={}) => ({
  type:'oauth', token:'fixture', refresh_token:'fixture-refresh', client_id:'fixture-client',
  scope:IAM_MCP_WRITE_SCOPE, resource:IAM_MCP_RESOURCE,
  expires_at:new Date(Date.now()-300000).toISOString(), ...overrides
});
const writeInput = {database_id:'9fd6ff92-e407-4b51-8b01-3c93f3845bb2',sql:'UPDATE example SET value=1'};

test('catalog discovery does not contact a hardcoded remote endpoint without opt-in', async t => {
  const home=homeFor(t);
  const calls=[];
  const fetchImpl=async url=>{calls.push(url);throw new Error('unexpected fetch');};
  assert.deepEqual(await fetchMcpServerCatalog({home,fetchImpl}),listKnownServers({home}));
  assert.deepEqual(calls,[]);
});

test('catalog cache fallback is bound to the explicitly selected catalog', async t => {
  const home=homeFor(t);
  const catalogUrl='https://catalog.example.test/servers';
  const servers=[{name:'custom-fixture',url:'https://resource.example.test/mcp'}];
  const calls=[];
  const first=await fetchMcpServerCatalog({home,catalogUrl,fetchImpl:async url=>{
    calls.push(url);return {ok:true,json:async()=>({ok:true,servers})};
  }});
  assert.deepEqual(calls,[catalogUrl]);
  assert.deepEqual(first,servers);
  const offline=async()=>{throw new Error('offline');};
  assert.deepEqual(await fetchMcpServerCatalog({home,catalogUrl,fetchImpl:offline}),servers);
  const other=await fetchMcpServerCatalog({home,catalogUrl:'https://other.example.test/catalog',fetchImpl:offline});
  assert.ok(!other.some(row=>row.name==='custom-fixture'));
  assert.ok(!listKnownServers({home,catalogUrl:'https://other.example.test/catalog'}).some(row=>row.name==='custom-fixture'));
});

test('non-OAuth bearer does not imply write consent and direct bridge mutation fails before transport', async t => {
  const home=homeFor(t);
  setup(home,{type:'bearer',token:'fixture'});
  assert.equal(mcpOAuthHasWriteScope(null),false);
  assert.equal(mcpOAuthHasWriteScope({auth:{type:'bearer',token:'fixture'}}),false);
  assert.equal(mcpOAuthHasWriteScope({auth:{type:'oauth',scope:IAM_MCP_WRITE_SCOPE}}),false);
  let calls=0;
  const bridge=createMcpD1Bridge({home,callTool:async()=>{calls++;return {ok:true};}});
  assert.deepEqual(bridge.allowedTools,MCP_D1_READ_TOOLS);
  await assert.rejects(bridge.invoke('agentsam_d1_write',writeInput),/mcp_d1_write_scope_missing/);
  assert.equal(calls,0);
  await bridge.invoke('agentsam_d1_query',{...writeInput,sql:'SELECT 1'});
  assert.equal(calls,1);
});

test('refresh preserves or narrows previously authorized scopes but never expands them', async t => {
  const home=homeFor(t);
  setup(home,oauth());
  const reduced=await resolveMcpResourceServer({home,refresh:async()=>({
    access_token:'fixture-new',refresh_token:'fixture-rotated',expires_in:3600,scope:IAM_MCP_SCOPE
  })});
  assert.equal(mcpOAuthHasWriteScope(reduced),false);
  setup(home,oauth({scope:IAM_MCP_SCOPE}));
  const expanded=await resolveMcpResourceServer({home,refresh:async()=>({
    access_token:'fixture-new',expires_in:3600,scope:IAM_MCP_WRITE_SCOPE
  })});
  assert.equal(mcpOAuthHasWriteScope(expanded),false);
  assert.equal(expanded.auth.scope,IAM_MCP_SCOPE);
});

test('refresh cannot change resource or discard the required tool scope', async t => {
  const home=homeFor(t);
  setup(home,oauth());
  for (const grant of [
    {audience:'https://wrong.example.test/mcp'},
    {resource:IAM_MCP_RESOURCE,audience:'https://wrong.example.test/mcp'},
    {scope:'openid'}
  ]) {
    await assert.rejects(resolveMcpResourceServer({home,refresh:async()=>({
      access_token:'fixture-new',expires_in:3600,...grant
    })}),/mcp_d1_oauth_(wrong_audience|scope_missing)/);
  }
});

test('mutation rechecks actual write consent after credential refresh', async t => {
  const home=homeFor(t);
  setup(home,oauth());
  let calls=0;
  const bridge=createMcpD1Bridge({
    home,callTool:async()=>{calls++;return {ok:true};},
    resolveServer:()=>resolveMcpResourceServer({home,refresh:async()=>({
      access_token:'fixture-new',expires_in:3600,scope:IAM_MCP_SCOPE
    })})
  });
  assert.ok(bridge.allowedTools.includes('agentsam_d1_write'));
  await assert.rejects(bridge.invoke('agentsam_d1_write',writeInput),/mcp_d1_write_scope_missing/);
  assert.equal(calls,0);
});
