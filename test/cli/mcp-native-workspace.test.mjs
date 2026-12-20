import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createServer } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { serveNativeWorkspace } from '../../src/mcp/server/studio-host.js';
import { createAccountWorkspacePolicy } from '../../src/mcp/server/account-workspace-policy.js';
import { DatabaseSync } from 'node:sqlite';

function fixture(root) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(`
    CREATE TABLE accounts(id TEXT,status TEXT);
    CREATE TABLE terminal_connections(id TEXT,instance_id TEXT,account_id TEXT,is_active INTEGER);
    CREATE TABLE terminal_instances(id TEXT,account_id TEXT,provider TEXT);
    CREATE TABLE agentsam_workspace(id TEXT,tenant_id TEXT,root_path TEXT);
    CREATE TABLE workspace_members(workspace_id TEXT,tenant_id TEXT,user_id TEXT,is_active INTEGER);
    CREATE TABLE agentsam_workspace_blocklist(workspace_id TEXT,owner_user_id TEXT);
    CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,approval_mode TEXT,mcp_enabled INTEGER,max_tool_risk TEXT,rules_json TEXT);
    CREATE TABLE agentsam_user_policy(user_id TEXT,workspace_id TEXT,require_allowlist_for_mcp INTEGER,mcp_tools_protection INTEGER,external_file_protection INTEGER,tool_risk_level_max TEXT);
    CREATE TABLE agentsam_mcp_allowlist(user_id TEXT,workspace_id TEXT,tool_key TEXT,is_allowed INTEGER,requires_approval INTEGER,agent_id TEXT,max_calls_per_day INTEGER,risk_level_override TEXT);
    CREATE TABLE agentsam_tools(id TEXT,tool_key TEXT,is_active INTEGER,account_id TEXT,risk_level TEXT,requires_approval INTEGER,requires_confirmation INTEGER,max_calls_per_session INTEGER);
    CREATE TABLE agentsam_tool_policy(tool_id TEXT,risk_level TEXT,requires_approval INTEGER,requires_confirmation INTEGER,max_calls_per_session INTEGER);
    INSERT INTO accounts VALUES('a','active');
    INSERT INTO terminal_instances VALUES('i','a','local');
    INSERT INTO terminal_connections VALUES('c','i','a',1);
    INSERT INTO workspace_members VALUES('w','tenant','a',1);
    INSERT INTO agentsam_account_policy VALUES('a','auto',1,'low','{}');
    INSERT INTO agentsam_tools VALUES('t1','fs_read_file',1,NULL,'low',1,1,NULL);
    INSERT INTO agentsam_tools VALUES('t2','agentsam_filesystem_stat_many',1,NULL,'low',1,1,NULL);
    INSERT INTO agentsam_tools VALUES('t3','agentsam_filesystem_walk',1,NULL,'low',1,1,NULL);
    INSERT INTO agentsam_tool_policy VALUES('t1','low',1,1,NULL);
    INSERT INTO agentsam_tool_policy VALUES('t2','low',1,1,NULL);
    INSERT INTO agentsam_tool_policy VALUES('t3','low',1,1,NULL);
  `);
  sqlite.prepare('INSERT INTO agentsam_workspace VALUES(?,?,?)').run('w','tenant',root);
  const db={prepare(sql){return {bind(...args){return {async first(){return sqlite.prepare(sql).get(...args)},async all(){return {results:sqlite.prepare(sql).all(...args)}}}}}}};
  return {sqlite,db};
}

async function startAgentsamdFixture(root, token) {
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    const send=(status,value)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
    if(url.pathname==='/health'){send(200,{ok:true,implementation:'agentsamd'});return;}
    if(req.headers['x-agentsamd-token']!==token){send(401,{ok:false,error:{code:'auth_required'}});return;}
    const action=url.pathname.split('/').pop();
    const requested=url.searchParams.get('path')||'.';
    const base=url.searchParams.get('base')||root;
    const target=path.resolve(path.isAbsolute(requested)?requested:path.join(base,requested));
    try {
      if(action==='capabilities'){
        // Same document the real agentsamd serves at /v1/fs/capabilities.
        send(200,{schema:'agentsam.machine-fs.v1',engine:'agentsamd-go-fs-v1',operations:['list','read','stat','hash','write','create','patch','rename','remove','mkdir','search'],path_model:'operating_system',workspace_required:false,symlink_policy:'operating_system',permissions:'daemon_process_user'});return;
      }
      if(action==='stat'){
        const stat=await fs.lstat(target);
        const kind=stat.isSymbolicLink()?'symlink':stat.isDirectory()?'directory':'file';
        const bytes=stat.isFile()?stat.size:0;
        const content_hash=stat.isFile()?crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex'):null;
        send(200,{ok:true,entry:{path:target,kind,bytes,content_hash,modified_at:stat.mtime.toISOString()}});return;
      }
      if(action==='read'){
        const data=await fs.readFile(target);
        if(data.includes(0)){send(415,{ok:false,error:{code:'filesystem_binary_file'}});return;}
        send(200,{ok:true,path:target,content:data.toString('utf8'),bytes:data.length,sha256:crypto.createHash('sha256').update(data).digest('hex'),mtime:Date.now()});return;
      }
      if(action==='list'){
        const depth=Math.max(0,Number(url.searchParams.get('depth')||1));
        const limit=Math.max(1,Number(url.searchParams.get('limit')||100));
        const entries=[];let truncated=false;
        async function walk(dir,level){
          const children=await fs.readdir(dir,{withFileTypes:true});
          for(const child of children){
            if(entries.length>=limit){truncated=true;return;}
            const absolute=path.join(dir,child.name);
            const stat=await fs.lstat(absolute);
            const kind=stat.isSymbolicLink()?'symlink':stat.isDirectory()?'directory':'file';
            entries.push({path:absolute,kind,bytes:stat.isFile()?stat.size:0,modified_at:stat.mtime.toISOString()});
            if(kind==='directory'&&level<depth)await walk(absolute,level+1);
            if(truncated)return;
          }
        }
        await walk(target,1);
        send(200,{ok:true,root:base,entries,truncated});return;
      }
      send(404,{ok:false,error:{code:'not_found'}});
    } catch(error){send(error?.code==='ENOENT'?404:400,{ok:false,error:{code:error?.code||'filesystem_error',message:String(error?.message||error)}});}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {origin:`http://127.0.0.1:${server.address().port}`,close:()=>new Promise(resolve=>server.close(resolve))};
}

test('native workspace MCP delegates reads to paired agentsamd and rechecks account policy on every call', {timeout:15000}, async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentsam-mcp-native-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.writeFile(path.join(root,'sample.txt'),'verified file');
  await fs.writeFile(path.join(root,'.env'),'fixture secret');
  await fs.mkdir(path.join(root,'.agentsam'));
  await fs.writeFile(path.join(root,'.agentsam','private.txt'),'fixture secret');
  await fs.symlink(path.join(root,'.agentsam'),path.join(root,'alias'));
  const token='a'.repeat(64);
  const daemon=await startAgentsamdFixture(root,token);
  t.after(()=>daemon.close());
  const {sqlite,db}=fixture(root);
  t.after(()=>sqlite.close());
  const policy=createAccountWorkspacePolicy({db,accountId:'a',workspaceId:'w',connectionId:'c'});
  const fetchImpl=async url=>{
    const operation=new URL(url).searchParams.get('operation');
    const result=await policy({principal:{kind:'oauth',account_id:'a'},operation});
    return result.allowed?Response.json({ok:true,accountId:'a',workspaceId:'w',connectionId:'c',instanceId:result.instanceId,root:result.root}):Response.json({ok:false,error:result.reason},{status:403});
  };
  let paired=true;
  const collectDeviceContext=async()=>({instances:paired?[{instance_id:'i',connection_id:'c',account_id:'a',status:'paired'}]:[]});
  const [clientTransport,serverTransport]=InMemoryTransport.createLinkedPair();
  const options={
    root,workspaceId:'w',connectionId:'c',resolveAuthorityImpl:async()=>({value:'aak_fixture'}),
    fetchImpl,collectDeviceContext,agentsamdOrigin:daemon.origin,readToken:()=>token,
  };
  const server=await serveNativeWorkspace({...options,transport:serverTransport});
  const client=new Client({name:'acceptance',version:'1'});
  await client.connect(clientTransport);
  t.after(async()=>{await client.close();await server.close()});
  const call=(name,filePath='sample.txt')=>client.callTool({name,arguments:{path:filePath}});
  assert.equal((await call('workspace.read')).structuredContent.content,'verified file');
  assert.equal((await call('workspace.stat')).structuredContent.type,'file');
  assert.equal((await call('workspace.list','.')).structuredContent.entries.some(e=>e.path==='sample.txt'),true);
  for(const bad of ['.env','alias/private.txt','../outside'])assert.equal((await call('workspace.read',bad)).isError,true);
  paired=false;assert.equal((await call('workspace.read')).isError,true);
  paired=true;
  sqlite.exec("UPDATE agentsam_account_policy SET mcp_enabled=0 WHERE account_id='a'");
  assert.equal((await call('workspace.read')).isError,true);
  sqlite.exec("UPDATE agentsam_account_policy SET mcp_enabled=1;UPDATE workspace_members SET is_active=0");
  assert.equal((await call('workspace.read')).isError,true);
  sqlite.exec("UPDATE workspace_members SET is_active=1;UPDATE terminal_connections SET is_active=0");
  assert.equal((await call('workspace.read')).isError,true);
});

test('CLI registration uses the canonical plugin registry and requires explicit trust',async()=>{
  const {runMcp}=await import('../../src/commands/mcp.js');
  await assert.rejects(()=>runMcp(['register','Fixture MCP','--url','https://example.com/mcp','--json'],{
    write(){},resolveAuthorityImpl:async()=>({value:'aak_fixture'}),fetchImpl:async()=>{throw new Error('must_not_fetch');},
  }),/mcp_risk_acknowledgement_required/);
  let requestCount=0;
  const result=await runMcp(['register','Fixture MCP','--url','https://example.com/mcp','--trust-server','--json'],{
    write(){},resolveAuthorityImpl:async()=>({value:'aak_fixture',source:'agentsam_api_key'}),
    fetchImpl:async(url,init)=>{
      requestCount++;
      assert.equal(new URL(url).pathname,'/api/plugins/mcp');
      assert.equal(init.method,'POST');
      assert.deepEqual(JSON.parse(init.body),{name:'Fixture MCP',url:'https://example.com/mcp',authMode:'oauth',connectionMode:'server_url',riskAcknowledged:true});
      return Response.json({ok:true,pluginId:'plg_fixture',pluginKey:'mcp-fixture',name:'Fixture MCP',status:'requires_connection',authType:'oauth',connectionMode:'server_url'});
    },
  });
  assert.equal(requestCount,1);
  assert.equal(result.status,'requires_connection');
  assert.equal(result.pluginKey,'mcp-fixture');
});
