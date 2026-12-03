import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const loadWranglerDependency = createRequire(createRequire(import.meta.url).resolve('wrangler/package.json'));
const { Miniflare, convertV4MiniflareOptions } = await import(pathToFileURL(loadWranglerDependency.resolve('miniflare')));
const worker = fileURLToPath(new URL('../backend/worker/', import.meta.url));
const mf = new Miniflare(convertV4MiniflareOptions({
  logRequests: false,
  compatibilityDate: '2026-09-11',
  modulesRoot: worker,
  modules: [
    { type: 'ESModule', path:worker+'test-entrypoint.js', contents: `
      import { handleWorkflowCanvasRequest } from './work-workflows.js';
      export { CanvasWorkflow } from './canvas-workflow-entrypoint.js';
      export default { fetch: (request, env) => handleWorkflowCanvasRequest(request, env, 'user_a') };
    ` },
    ...['work-workflows.js','work-workflow-runtime.js','workflow-account.js','workflow-project-access.js','account-policy.js','canvas-workflow-entrypoint.js'].map(file=>({type:'ESModule',path:worker+file,contents:readFileSync(worker+file,'utf8')})),
  ],
  d1Databases: { DB: 'workflow-test' },
  workflows: { CANVAS_WORKFLOW: { name: 'canvas-workflow', className: 'CanvasWorkflow' } },
}));
try {
  const DB = await mf.getD1Database('DB');
  const schema = readFileSync(new URL('./workflow-canvas-schema.sql', import.meta.url),'utf8').replace(/^--.*$/gm,'').split(';').map(x=>x.trim()).filter(Boolean);
  const identities=[
    'CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT,display_name TEXT,type TEXT)',
    'CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,default_account_id TEXT)',
    'CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT)',
    "INSERT INTO accounts VALUES ('account_a','active','A','organization')",
    "INSERT INTO auth_users VALUES ('user_a','active','account_a')",
    "INSERT INTO account_memberships VALUES ('account_a','user_a','owner','active')",
  ];
  await DB.batch([...schema,...identities].map(x=>DB.prepare(x)));
  const id = 'wf_output_workerd';
  const graph = { id, revision:0, displayName:'Native Output', entryNodeKey:'done', nodes:[{ nodeKey:'done',kind:'output',title:'Print receipt' }],edges:[] };
  async function req(path,method,body,key) {
    const res = await mf.dispatchFetch('http://localhost/api/work/workflows'+path,{
      method,headers:{'content-type':'application/json',...(key?{'idempotency-key':key}:{})},body:body?JSON.stringify(body):undefined
    });
    const data=await res.json();
    assert(res.ok,JSON.stringify(data));
    return data;
  }
  await req('','PUT',graph);
  assert.equal((await req('/'+id+'/analyze','POST',{})).runnable,true);
  await req('/'+id+'/publish','POST',{revision:1});
  const start = await req('/'+id+'/start','POST',{input:{message:'native receipt'}},'test-start-once');
  let current;
  for (let tries=0;tries<35;tries++) {
    current = await req('/'+id+'/runs/'+start.run.id,'GET');
    if(current.run.status==='completed') break;
    await new Promise(r=>setTimeout(r,200));
  }
  assert.equal(current.run.status,'completed');
  assert.deepEqual(current.run.output,{message:'native receipt'});
  console.log('Native Workerd: analyze → publish → start → completed D1 output');
  const scheduled = await req('/'+id+'/schedule','POST',{at:new Date(Date.now()+55000).toISOString()},'test-scheduled-once');
  const run = '/'+id+'/runs/'+scheduled.run.id;
  for (let tries=0;tries<15;tries++) {
    const status = (await req(run,'GET')).run;
    if (status.status==='waiting') break;
    await new Promise(r=>setTimeout(r,200));
  }
  const pause = await req(run+'/pause','POST',{});
  assert(['pausing','paused'].includes(pause.run.status),JSON.stringify(pause));
  const resume = await req(run+'/resume','POST',{});
  assert(!['pausing','paused'].includes(resume.run.status),JSON.stringify(resume));
  assert.equal((await req(run+'/stop','POST',{})).run.status,'cancelled');
  console.log('Native Workerd: schedule → pause → resume → stop → cancelled D1 receipt');
} finally {
  await mf.dispose();
}
