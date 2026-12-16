import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { loadAccountWorkflow } from './work-workflows.js';
import { executeCanvasWorkflow } from './work-workflow-runtime.js';
import { dispatchStudioHookEvent } from './studio-hook-runtime.js';

async function fixture(t) {
  const DB=createSqliteD1();
  DB.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,account_id TEXT NOT NULL,name TEXT NOT NULL,status TEXT DEFAULT 'active',description TEXT,updated_at INTEGER DEFAULT (unixepoch()));`);
  DB.exec(readFileSync(new URL('../../scripts/workflow-canvas-schema.sql',import.meta.url),'utf8'));
  DB.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT,display_name TEXT,type TEXT);
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,default_account_id TEXT);
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);

    CREATE TABLE agentsam_hook(
      id TEXT PRIMARY KEY,account_id TEXT,scope_type TEXT DEFAULT 'account',scope_ref TEXT,source_kind TEXT DEFAULT 'stored',
      tenant_id TEXT,workspace_id TEXT,user_id TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'system',external_id TEXT,trigger TEXT NOT NULL,
      command TEXT NOT NULL DEFAULT '',target_id TEXT NOT NULL DEFAULT '',metadata TEXT DEFAULT '{}',metadata_json TEXT DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1,run_count INTEGER DEFAULT 0,last_run_at TEXT,
      subagent_slug TEXT,person_uuid TEXT,created_at TEXT DEFAULT (datetime('now')),
      event_type TEXT,hook_key TEXT,handler_type TEXT DEFAULT 'log_only',handler_config TEXT DEFAULT '{}',handler_config_json TEXT DEFAULT '{}',
      match_json TEXT DEFAULT '{}',failure_mode TEXT DEFAULT 'open',timeout_ms INTEGER DEFAULT 15000,description TEXT,revision INTEGER DEFAULT 1,
      priority INTEGER DEFAULT 100,updated_at TEXT,workflow_id TEXT,created_at_unix INTEGER,updated_at_unix INTEGER
    );
    CREATE TABLE agentsam_hook_execution(
      id TEXT PRIMARY KEY,account_id TEXT,source_kind TEXT,invocation_id TEXT,input_keys_json TEXT DEFAULT '[]',output_keys_json TEXT DEFAULT '[]',
      decision TEXT,reason TEXT,error_code TEXT,error_message TEXT,receipt_status TEXT,receipt_json TEXT DEFAULT '{}',correlation_json TEXT DEFAULT '{}',
      ran_at_unix INTEGER,expires_at_unix INTEGER,
      tenant_id TEXT,workspace_id TEXT,hook_id TEXT NOT NULL,user_id TEXT NOT NULL,
      agent_id TEXT,session_id TEXT,plan_id TEXT,todo_id TEXT,command_run_id TEXT,workflow_run_id TEXT,
      execution_step_id TEXT,capability_key TEXT,workflow_key TEXT,tool_key TEXT,handler_key TEXT,route_key TEXT,
      source TEXT,event_type TEXT,action TEXT,actor TEXT,target_type TEXT,target_id TEXT,
      payload_json TEXT DEFAULT '{}',metadata_json TEXT DEFAULT '{}',
      status TEXT NOT NULL CHECK(status IN ('success','fail','timeout','skipped')),
      duration_ms INTEGER,output TEXT,error TEXT,person_uuid TEXT,ran_at TEXT DEFAULT (datetime('now')),
      created_at INTEGER DEFAULT (unixepoch()),created_at_unix INTEGER,agent_run_id TEXT,conversation_id TEXT,
      resolved INTEGER DEFAULT 0,resolved_at INTEGER
    );`);
  DB.exec(readFileSync(new URL('../migrations/1473_agentsam_hook_invocation_idempotency.sql', import.meta.url), 'utf8'));
  await DB.prepare("INSERT INTO accounts VALUES('acct_a','active','Main account','human')").run();
  await DB.prepare("INSERT INTO auth_users VALUES('user_a','active','acct_a')").run();
  await DB.prepare("INSERT INTO account_memberships VALUES('acct_a','user_a','owner','active')").run();
  DB.exec(`
    CREATE TABLE agentsam_approval_queue (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL, workflow_run_id TEXT, execution_step_id TEXT,
      capability_key TEXT, workflow_key TEXT, tool_name TEXT NOT NULL DEFAULT '', tool_id TEXT,
      tool_key TEXT NOT NULL DEFAULT '', handler_key TEXT NOT NULL DEFAULT '', route_key TEXT NOT NULL DEFAULT '',
      action_summary TEXT NOT NULL, sanitized_input_json TEXT NOT NULL DEFAULT '{}',
      response_json TEXT NOT NULL DEFAULT '{}', metadata_json TEXT NOT NULL DEFAULT '{}',
      risk_level TEXT NOT NULL DEFAULT 'medium', approval_type TEXT NOT NULL DEFAULT 'workflow',
      status TEXT NOT NULL DEFAULT 'pending', approved_by TEXT, decided_at INTEGER,
      expires_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_execution_steps (
      id TEXT PRIMARY KEY, execution_id TEXT, workflow_run_id TEXT NOT NULL, agent_run_id TEXT,
      node_key TEXT NOT NULL, node_type TEXT, step_type TEXT, tool_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending', input_json TEXT DEFAULT '{}', output_json TEXT DEFAULT '{}',
      error_json TEXT DEFAULT '{}', started_at INTEGER, completed_at INTEGER, latency_ms INTEGER,
      attempt INTEGER NOT NULL DEFAULT 1, sequence_index INTEGER NOT NULL DEFAULT 0, edge_taken TEXT,
      tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0,
      quality_score REAL, approval_id TEXT, created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch()), account_id TEXT NOT NULL, capability_key TEXT,
      tool_id TEXT, tool_key TEXT, connection_id TEXT, runtime_lease_id TEXT, orchestration_key TEXT,
      workflow_revision INTEGER, authorized_operation TEXT, resource_type TEXT, resource_id TEXT,
      resource_revision TEXT, provider_request_id TEXT, metadata_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE UNIQUE INDEX idx_hook_test_workflow_node_attempt
      ON agentsam_execution_steps(account_id,workflow_run_id,node_key,attempt);
    CREATE UNIQUE INDEX idx_hook_test_workflow_orchestration
      ON agentsam_execution_steps(workflow_run_id,orchestration_key);
  `);
  const graph=async (id,name,inputSchema)=>{
    await DB.prepare(`INSERT INTO agentsam_workflows(id,workflow_key,revision,scope_type,account_id,display_name,entry_node_key,lifecycle,input_schema_json,output_schema_json,metadata_json,ui_json)
      VALUES(?,?,1,'account','acct_a',?,'write','active',?,'{"type":"object","required":["message"]}','{}','{}')`)
      .bind(id,name,name,JSON.stringify(inputSchema)).run();
    await DB.prepare(`INSERT INTO agentsam_workflow_nodes(id,workflow_id,node_key,node_kind,title,config_json,input_schema_json,output_schema_json,retry_policy_json,ui_json)
      VALUES(?,?,'write','agent','Write','{"system_prompt":"Return a short completion message"}','{}','{}','{}','{}')`)
      .bind(`${id}_node_write`,id).run();
    await DB.prepare(`INSERT INTO agentsam_workflow_nodes(id,workflow_id,node_key,node_kind,title,config_json,input_schema_json,output_schema_json,retry_policy_json,ui_json)
      VALUES(?,?,'done','output','Return','{}','{}','{}','{}','{}')`)
      .bind(`${id}_node_done`,id).run();
    await DB.prepare(`INSERT INTO agentsam_workflow_edges(id,workflow_id,from_node_key,to_node_key,condition_type,condition_json,priority,is_fallback,ui_json)
      VALUES(?,?, 'write','done','always','{}',0,0,'{}')`).bind(`${id}_edge`,id).run();
  };
  await graph('wf_parent_0001','parent-workflow',{type:'object',required:['evidence']});
  await graph('wf_child_0001','child-workflow',{type:'object',required:['event','payload','hook']});
  const childStarts=[];
  const env={DB,AGENTSAM_WAI:{run:async()=>({response:{message:'parent completed'}})},CANVAS_WORKFLOW:{
    create:async({id,params})=>{childStarts.push({id,params});return {id,params};},
  }};
  await DB.prepare(`INSERT INTO agentsam_workflow_runs(id,workflow_id,account_id,trigger_kind,status,input_json,output_json,error_json,metadata_json,cf_workflow_instance_id)
    VALUES('wrun_parent_0001','wf_parent_0001','acct_a','manual','queued','{"evidence":["checked"]}','{}','{}','{"revision":1,"actorId":"user_a"}','wrun_parent_0001')`).run();
  await DB.prepare(`INSERT INTO agentsam_hook(id,account_id,scope_type,scope_ref,source_kind,user_id,provider,trigger,event_type,hook_key,handler_type,handler_config,handler_config_json,metadata,metadata_json,match_json,failure_mode,timeout_ms,priority,workflow_id,is_active)
    VALUES('hook_parent_started','acct_a','account','acct_a','stored','user_a','account','start','workflow.started','record-start','log_only','{}','{}','{}','{}','{"eventType":"workflow.started","trigger":"start"}','open',15000,10,NULL,1),
      ('hook_parent_completed','acct_a','account','acct_a','stored','user_a','account','stop','workflow.completed','run-child','workflow','{}','{}','{}','{}','{"eventType":"workflow.completed","trigger":"stop"}','open',15000,20,'wf_child_0001',1)`).run();
  t.after(()=>DB.close());
  return {DB,env,childStarts};
}

test('workflow lifecycle hooks execute through the shared runtime and can start a published child workflow',async t=>{
  const {DB,env,childStarts}=await fixture(t);
  await executeCanvasWorkflow(env,{id:'wrun_parent_0001',workflowId:'wf_parent_0001',accountId:'acct_a',revision:1},
    {do:async(...args)=>args.at(-1)(),sleepUntil:async()=>{}},loadAccountWorkflow);
  const parent=await DB.prepare("SELECT status,output_json FROM agentsam_workflow_runs WHERE id='wrun_parent_0001'").first();
  assert.equal(parent.status,'completed');
  assert.deepEqual(JSON.parse(parent.output_json),{message:'parent completed'});
  assert.equal(childStarts.length,1);
  const child=await DB.prepare("SELECT * FROM agentsam_workflow_runs WHERE workflow_id='wf_child_0001'").first();
  assert.ok(child);
  assert.equal(child.trigger_kind,'hook');
  assert.equal(child.trigger_ref,'hook_parent_completed');
  assert.equal(child.status,'queued');
  const childInput=JSON.parse(child.input_json);
  assert.equal(childInput.event.type,'workflow.completed');
  assert.equal(childInput.payload.runId,'wrun_parent_0001');
  assert.equal(childInput.hook.id,'hook_parent_completed');
  assert.deepEqual(JSON.parse(child.metadata_json).hookChain,['wf_parent_0001','wf_child_0001']);
  const executions=await DB.prepare('SELECT hook_id,status,workflow_run_id,receipt_json,metadata_json,correlation_json,invocation_id FROM agentsam_hook_execution ORDER BY hook_id').all();
  assert.equal(executions.results.length,2);
  assert.equal(executions.results.find(row=>row.hook_id==='hook_parent_started').status,'success');
  const childReceipt=executions.results.find(row=>row.hook_id==='hook_parent_completed');
  assert.equal(childReceipt.status,'success');
  assert.equal(childReceipt.workflow_run_id,child.id);
  assert.equal(childReceipt.invocation_id,'wrun_parent_0001:workflow.completed');
  const childPortable=JSON.parse(childReceipt.receipt_json);
  assert.equal(childPortable.metadata.workflowId,'wf_parent_0001');
  assert.equal(childPortable.metadata.sourceRef,'wf_parent_0001');
  assert.equal(childPortable.metadata.workflowRunId,'wrun_parent_0001');
  assert.equal(childPortable.metadata.targetWorkflowId,'wf_child_0001');
  assert.equal(childPortable.metadata.actionWorkflowRunId,child.id);
  assert.deepEqual(childPortable.actionExecutionIds,[child.id]);
  const childCorrelation=JSON.parse(childReceipt.correlation_json);
  assert.equal(childCorrelation.workflow_id,'wf_parent_0001');
  assert.equal(childCorrelation.workflow_run_id,'wrun_parent_0001');
  assert.equal(childCorrelation.action_workflow_id,'wf_child_0001');
  assert.equal(childCorrelation.action_workflow_run_id,child.id);
  const duplicate=await dispatchStudioHookEvent(env,{
    id:'wrun_parent_0001:workflow.completed',eventKey:'workflow.completed',occurredAt:Date.now(),
    source:{kind:'workflow',ref:'wf_parent_0001'},accountId:'acct_a',correlationId:'wrun_parent_0001',
    metadata:{trigger:'stop',actorUserId:'user_a',workflowRunId:'wrun_parent_0001'},
    payload:{runId:'wrun_parent_0001',workflowId:'wf_parent_0001',revision:1,output:{message:'parent completed'}},
  },{workflow:async()=>{throw new Error('duplicate child workflow handler must not execute');}});
  assert.equal(duplicate.dispatched,0);
  assert.equal(duplicate.duplicates.length,1);
  assert.equal(duplicate.duplicates[0].status,'completed');
  assert.equal(childStarts.length,1,'duplicate completion events cannot start the child workflow twice');
  const claims=await DB.prepare('SELECT hook_id,invocation_id,status FROM agentsam_hook_invocation_claims ORDER BY hook_id').all();
  assert.equal(claims.results.length,2);
  assert.ok(claims.results.every(row=>row.status==='completed'));
  const counts=await DB.prepare('SELECT id,run_count FROM agentsam_hook ORDER BY id').all();
  assert.deepEqual(counts.results.map(row=>row.run_count),[1,1]);
});
