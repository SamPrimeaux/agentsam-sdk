import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { localWorkflowCanvasPlugin } from './workflow-canvas-dev.mjs';

test('local workflow drafts persist graph layout and reject stale or invalid writes atomically', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(),'workflow-canvas-test-'));
  const root = join(temporary,'apps','studio');
  await mkdir(root,{recursive:true});
  let middleware;
  const httpServer = createServer((req,res)=>middleware(req,res,()=>res.writeHead(404).end()));
  t.after(async()=>{await new Promise(resolve=>httpServer.close(resolve));await rm(temporary,{recursive:true,force:true});});
  localWorkflowCanvasPlugin().configureServer({httpServer,config:{root,logger:{error:message=>t.diagnostic(message)}},middlewares:{use:handler=>{middleware=handler;}}});
  await new Promise(resolve=>httpServer.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+httpServer.address().port;
  const endpoint=origin+'/api/local/workflow-canvas';
  const put=(graph,requestOrigin=origin)=>fetch(endpoint,{method:'PUT',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(graph)});
  const graph={id:'wf_'+randomUUID(),revision:0,displayName:'Client intake',entryNodeKey:'review',nodes:[
    {nodeKey:'review',kind:'approval',title:'Review brief',ui:{position:{x:40,y:60}}},
    {nodeKey:'handoff',kind:'output',title:'Hand off approved brief'},
  ],edges:[{fromNodeKey:'review',toNodeKey:'handoff',conditionType:'always'}]};
  const created=await put(graph);
  assert.equal(created.status,200);
  const draft=await created.json();
  assert.equal(draft.revision,1);
  assert.equal(draft.nodes[0].ui.position.y,60);
  assert.equal((await put(graph)).status,409);
  assert.equal((await put({...draft,displayName:'Invalid write',edges:[{fromNodeKey:'review',toNodeKey:'missing',conditionType:'always'}]})).status,422);
  assert.equal((await put(draft,'http://127.0.0.1:1')).status,403);
  assert.equal((await fetch(endpoint,{headers:{origin:'http://127.0.0.1:1'}})).status,403);
  assert.deepEqual(await (await fetch(endpoint)).json(),[draft]);
  const metadata={templateId:'brand-asset-organization',setup:{brand:'Example Company',sources:'Source library'}};
  const renamed=await put({...draft,displayName:'New client intake',metadata});
  assert.equal(renamed.status,200);
  const persisted=await renamed.json();
  assert.equal(persisted.revision,2);
  assert.equal(persisted.displayName,'New client intake');
  assert.deepEqual(persisted.metadata,metadata);
  assert.deepEqual((await (await fetch(endpoint)).json())[0].metadata,metadata);
  assert.equal(persisted.nodes[0].id,draft.nodes[0].id);
  assert.equal(persisted.edges[0].id,draft.edges[0].id);
});


test('existing local workflow drafts gain the project columns before shared indexes are created', async (t) => {
  const temporary = await mkdtemp(join(tmpdir(),'workflow-canvas-legacy-test-'));
  const root = join(temporary,'apps','studio');
  const data = join(temporary,'.agentsam','data');
  await mkdir(data,{recursive:true});
  const legacy = new DatabaseSync(join(data,'workflow-canvas.sqlite'));
  legacy.exec(`PRAGMA foreign_keys=ON;
    CREATE TABLE accounts(id TEXT PRIMARY KEY);
    CREATE TABLE projects(id TEXT PRIMARY KEY, account_id TEXT, name TEXT, description TEXT, status TEXT, updated_at TEXT);`);
  const oldSchema = readFileSync(new URL('./workflow-canvas-schema.sql', import.meta.url), 'utf8')
    .replaceAll(' project_id TEXT REFERENCES projects(id) ON DELETE SET NULL,\n', '')
    .replace(/CREATE INDEX IF NOT EXISTS idx_agentsam_workflows_account_project_updated[\s\S]*?;\n/g, '')
    .replace(/CREATE INDEX IF NOT EXISTS idx_agentsam_workflow_runs_account_project_created[\s\S]*?;\n/g, '');
  legacy.exec(oldSchema);
  legacy.close();

  let middleware;
  const httpServer = createServer((req,res)=>middleware(req,res,()=>res.writeHead(404).end()));
  t.after(async()=>{await new Promise(resolve=>httpServer.close(resolve));await rm(temporary,{recursive:true,force:true});});
  localWorkflowCanvasPlugin().configureServer({httpServer,config:{root,logger:{error:message=>t.diagnostic(message)}},middlewares:{use:handler=>{middleware=handler;}}});
  await new Promise(resolve=>httpServer.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+httpServer.address().port;
  const endpoint=origin+'/api/local/workflow-canvas';
  const graph={id:'wf_'+randomUUID(),revision:0,displayName:'Existing local workflow',nodes:[{nodeKey:'finish',kind:'output',title:'Finish'}],edges:[]};
  const response=await fetch(endpoint,{method:'PUT',headers:{origin,'content-type':'application/json'},body:JSON.stringify(graph)});
  assert.equal(response.status,200);
  const migrated = new DatabaseSync(join(data,'workflow-canvas.sqlite'));
  assert.ok(migrated.prepare('PRAGMA table_info(agentsam_workflows)').all().some(column=>column.name==='project_id'));
  assert.ok(migrated.prepare('PRAGMA table_info(agentsam_workflow_runs)').all().some(column=>column.name==='project_id'));
  migrated.close();
});
