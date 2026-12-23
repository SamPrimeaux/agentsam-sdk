import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { LspHost } from '../../packages/agentsam-ide/src/lsp/host.mjs';

const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));

async function waitFor(host,sessionId,predicate,timeout=15000){
  const deadline=Date.now()+timeout;let cursor=0;
  while(Date.now()<deadline){
    const batch=host.poll(sessionId,cursor);
    if(!batch.ok)throw Error(batch.error);
    cursor=batch.cursor;
    const found=batch.messages.find(event=>predicate(event.message));
    if(found)return found.message;
    if(!batch.running)throw Error(batch.error||'language_server_exited');
    await delay(100);
  }
  throw Error('language_server_response_timeout');
}

test('agentsam-ide LSP host starts, exchanges JSON-RPC, and shuts down independently of PTY services',{timeout:30000},async t=>{
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'agentsam-ide-lsp-'));
  t.after(()=>fs.rm(root,{recursive:true,force:true}));
  await fs.mkdir(path.join(root,'src'));
  await fs.writeFile(path.join(root,'Cargo.toml'),'[package]\nname = "fixture"\nversion = "0.1.0"\nedition = "2021"\n');
  await fs.writeFile(path.join(root,'src','main.rs'),'fn main() { let value: i32 = "wrong"; }\n');
  const host=new LspHost({root,maxSessions:2});
  t.after(()=>host.close());
  if(!host.capabilities().rust.installed){t.skip('rust-analyzer is not installed on this machine');return;}

  const started=host.start('rust');
  assert.equal(started.ok,true);
  assert.equal(started.transport,'lsp.jsonrpc.v2');
  const uri=pathToFileURL(path.join(root,'src','main.rs')).href;
  assert.equal(host.send(started.session_id,{
    jsonrpc:'2.0',id:1,method:'initialize',params:{
      processId:process.pid,rootUri:pathToFileURL(root).href,
      capabilities:{textDocument:{publishDiagnostics:{relatedInformation:true}}},
      workspaceFolders:[{uri:pathToFileURL(root).href,name:'fixture'}],
    },
  }).ok,true);
  const initialized=await waitFor(host,started.session_id,message=>message.id===1&&message.result);
  assert.equal(initialized.jsonrpc,'2.0');
  host.send(started.session_id,{jsonrpc:'2.0',method:'initialized',params:{}});
  host.send(started.session_id,{jsonrpc:'2.0',method:'textDocument/didOpen',params:{
    textDocument:{uri,languageId:'rust',version:1,text:'fn main() { let value: i32 = "wrong"; }\n'},
  }});
  const diagnostics=await waitFor(host,started.session_id,message=>message.method==='textDocument/publishDiagnostics',20000);
  assert.equal(diagnostics.params.uri,uri);
  assert.ok(Array.isArray(diagnostics.params.diagnostics));

  host.send(started.session_id,{jsonrpc:'2.0',id:2,method:'shutdown',params:null});
  await waitFor(host,started.session_id,message=>message.id===2);
  host.send(started.session_id,{jsonrpc:'2.0',method:'exit',params:null});
});
