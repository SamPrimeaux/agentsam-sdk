import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { handleWorkflowCanvasRequest, loadAccountWorkflow } from './work-workflows.js';
import { analyzeWorkflow, executeCanvasWorkflow, matchesSchema, supportedSchema } from './work-workflow-runtime.js';

function fixture(t) {
  const DB = createSqliteD1();
  DB.exec(`CREATE TABLE projects(id TEXT PRIMARY KEY,name TEXT,status TEXT,description TEXT,updated_at TEXT,owner_user_id TEXT,tenant_id TEXT,workspace_id TEXT,client_name TEXT,client_id TEXT);`);
  DB.exec(readFileSync(new URL('../../scripts/workflow-canvas-schema.sql', import.meta.url), 'utf8'));
  t.after(() => DB.close());
  DB.exec(`CREATE TABLE accounts(id TEXT PRIMARY KEY,status TEXT,display_name TEXT,type TEXT);
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,default_account_id TEXT);
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);
    INSERT INTO accounts VALUES ('acct_a','active','A','human'),('acct_b','active','B','organization');
    INSERT INTO auth_users VALUES ('user_a','active','acct_a'),('user_b','active','acct_b'),('editor','active','acct_b'),('viewer','active','acct_a'),('multi','active',NULL);
    INSERT INTO account_memberships VALUES ('acct_a','user_a','owner','active'),('acct_b','user_b','owner','active'),
      ('acct_b','user_a','member','active'),('acct_b','editor','editor','active'),('acct_a','viewer','viewer','active'),
      ('acct_a','multi','member','active'),('acct_b','multi','member','active');`);
  DB.exec(`
    CREATE TABLE agentsam_approval_queue (
      id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
      workflow_run_id TEXT REFERENCES agentsam_workflow_runs(id) ON DELETE SET NULL,
      execution_step_id TEXT REFERENCES agentsam_execution_steps(id) ON DELETE SET NULL,
      capability_key TEXT, workflow_key TEXT, tool_name TEXT NOT NULL DEFAULT '', tool_id TEXT, tool_key TEXT NOT NULL DEFAULT '',
      handler_key TEXT NOT NULL DEFAULT '', route_key TEXT NOT NULL DEFAULT '', action_summary TEXT NOT NULL,
      sanitized_input_json TEXT NOT NULL DEFAULT '{}', response_json TEXT NOT NULL DEFAULT '{}',
      metadata_json TEXT NOT NULL DEFAULT '{}', risk_level TEXT NOT NULL DEFAULT 'medium'
        CHECK(risk_level IN ('low','medium','high','critical')),
      approval_type TEXT NOT NULL DEFAULT 'tool'
        CHECK(approval_type IN ('tool','workflow','command','script','deploy','db_write','r2_write','github_write','terminal','hook','spawn','escalation','route_upgrade')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','denied','expired')),
      approved_by TEXT, decided_at INTEGER, expires_at INTEGER, created_at INTEGER NOT NULL DEFAULT (unixepoch())
    );
    CREATE TABLE agentsam_execution_steps (
      id TEXT PRIMARY KEY, execution_id TEXT, workflow_run_id TEXT NOT NULL, agent_run_id TEXT,
      node_key TEXT NOT NULL, node_type TEXT, step_type TEXT, tool_name TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','success','failed','skipped','approval_pending','timed_out','retrying','cancelled')),
      input_json TEXT DEFAULT '{}', output_json TEXT DEFAULT '{}', error_json TEXT DEFAULT '{}',
      started_at INTEGER, completed_at INTEGER, latency_ms INTEGER, attempt INTEGER NOT NULL DEFAULT 1, sequence_index INTEGER NOT NULL DEFAULT 0,
      edge_taken TEXT, tokens_in INTEGER NOT NULL DEFAULT 0, tokens_out INTEGER NOT NULL DEFAULT 0,
      cost_usd REAL NOT NULL DEFAULT 0, quality_score REAL,
      approval_id TEXT REFERENCES agentsam_approval_queue(id) ON DELETE SET NULL,
      created_at_unix INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()),
      account_id TEXT NOT NULL REFERENCES accounts(id), capability_key TEXT, tool_id TEXT, tool_key TEXT,
      connection_id TEXT, runtime_lease_id TEXT, orchestration_key TEXT, workflow_revision INTEGER,
      authorized_operation TEXT, resource_type TEXT, resource_id TEXT, resource_revision TEXT,
      provider_request_id TEXT, metadata_json TEXT NOT NULL DEFAULT '{}',
      UNIQUE(account_id,workflow_run_id,node_key,attempt), UNIQUE(workflow_run_id,orchestration_key),
      FOREIGN KEY(account_id,workflow_run_id) REFERENCES agentsam_workflow_runs(account_id,id)
    );
  `);
  const instances = new Map();
  const env = { DB, AGENTSAM_WAI: { run: async () => ({ response: { message: 'done' } }) }, CANVAS_WORKFLOW: {
    async create({ id, params }) {
      assert(!instances.has(id));
      const state = { status: 'queued', events: [] };
      const instance = { params, events: state.events, status: async () => ({ ...state }),
        sendEvent: async event => { state.events.push(event); },
        pause: async () => { state.status = 'paused'; },
        resume: async () => { state.status = 'running'; },
        terminate: async () => { state.status = 'terminated'; } };
      instances.set(id, instance);
      return instance;
    },
    async get(id) { if (!instances.has(id)) throw new Error('missing instance'); return instances.get(id); },
  } };
  const id = 'wf_canvas_test_0001';
  const graph = { id, workflowKey: 'canvas.test', revision: 0, displayName: 'Workflow', entryNodeKey: 'write',
    inputSchema: { type: 'object', required: ['evidence'] },
    outputSchema: { type: 'object', required: ['message'] },
    nodes: [{ nodeKey: 'write', kind: 'agent', title: 'Summarize', config: { system_prompt: 'Summarize evidence' } },
      { nodeKey: 'done', kind: 'output', title: 'Return' }],
    edges: [{ fromNodeKey: 'write', toNodeKey: 'done', conditionType: 'always' }] };
  const invoke = (path, method, body, { account = 'acct_a', actor = 'user_a', key, origin } = {}, workflowActionOptions = {}) => handleWorkflowCanvasRequest(
    new Request('https://studio.example/api/work/workflows' + path, {
      method, headers: { 'content-type': 'application/json', ...(account?{'x-agentsam-account':account}:{}), ...(key ? { 'idempotency-key': key } : {}), ...(origin ? { origin } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, actor, workflowActionOptions);
  return { DB, env, id, graph, invoke, instances };
}

test('analyze and publish gate the exact saved revision and reject unsupported action graphs', async t => {
  const f = fixture(t);
  const { id, invoke, graph } = f;
  const blocked = { ...graph, nodes: [{ nodeKey: 'write', kind: 'action', title: 'Run action', resolutionMode: 'routed', capabilityKey: 'test.capability' }, graph.nodes[1]] };
  assert.equal((await invoke('', 'PUT', blocked)).status, 200);
  const report = await (await invoke('/'+id+'/analyze', 'POST', {}, {}, { resolveWorkflowAction: async () => { throw new Error('No installed and executable tool currently provides this capability.'); } })).json();
  assert.equal(report.runnable, false);
  assert.match(report.errors.join(' '), /tool registry|registered capability|installed and executable tool/i);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 1 }, {}, {
    resolveWorkflowAction: async () => { throw new Error('No installed and executable tool currently provides this capability.'); },
  })).status, 422);
  const saved = await (await invoke('', 'PUT', { ...graph, revision: 1 })).json();
  assert.equal(saved.revision, 2);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 1 })).status, 409);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 2 }, { account: 'acct_b', actor:'user_b' })).status, 404);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 2 }, { origin: 'https://other.example' })).status, 403);
  assert.equal((await invoke('/'+id+'/publish', 'POST', { revision: 2 })).status, 200);
  assert.deepEqual(await (await invoke('', 'GET')).json(), [], 'Canvas default list remains drafts-only');
  assert.equal((await (await invoke('?lifecycle=all', 'GET')).json())[0].lifecycle, 'active');
  assert.equal((await invoke('', 'PUT', saved)).status, 409);
});

test('runs require valid input; repeated starts use one native instance; execution persists real output', async t => {
  const { id, invoke, graph, instances, env } = fixture(t);
  const start = '/'+id+'/start';
  const req = { input: { evidence: ['checked'] } };
  const options = { key: 'stable-request' };
  await invoke('', 'PUT', graph);
  assert.equal((await invoke(start, 'POST', req, options)).status, 409);
  await invoke('/'+id+'/publish', 'POST', { revision: 1 });
  assert.equal((await invoke(start, 'POST', {}, options)).status, 400);
  const a = await (await invoke(start, 'POST', req, options)).json();
  const b = await (await invoke(start, 'POST', req, options)).json();
  assert.equal(a.run.id, b.run.id);
  assert.equal(instances.size, 1);
  assert.equal((await invoke(start, 'POST', { input: { evidence: [] } }, options)).status, 409);
  const instance = instances.get(a.run.id);
  await executeCanvasWorkflow(env, instance.params, { do: async (...args) => args.at(-1)() }, loadAccountWorkflow);
  const url = '/'+id+'/runs/'+a.run.id;
  const result = await (await invoke(url, 'GET')).json();
  assert.equal(result.run.status, 'completed');
  assert.deepEqual(result.run.output, { message: 'done' });
  const analyzed = await (await invoke('/'+id+'/analyze', 'POST', {})).json();
  assert.equal(analyzed.history.total, 1);
  assert.equal(analyzed.history.byStatus.completed, 1);
  assert.equal((await invoke(url, 'GET', undefined, { account: 'acct_b' })).status, 404);
  assert.equal((await invoke(url+'/stop', 'POST', {})).status, 409);
});

test('schedule uses a future native wake; pause, resume and stop are provider controls', async t => {
  const { id, invoke, graph, instances } = fixture(t);
  const options = { key: 'schedule-request' };
  await invoke('', 'PUT', graph);
  await invoke('/'+id+'/publish', 'POST', { revision: 1 });
  const path = '/'+id+'/schedule';
  assert.equal((await invoke(path, 'POST', { at: '2000-01-01T00:00:00Z', input: { evidence: [] } }, options)).status, 400);
  const at = new Date(Date.now() + 60_000).toISOString();
  const result = await (await invoke(path, 'POST', { at, input: { evidence: [] } }, options)).json();
  const instance = instances.get(result.run.id);
  assert.equal(instance.params.scheduledAt, at);
  const url = '/'+id+'/runs/'+result.run.id;
  assert.equal((await (await invoke(url+'/pause', 'POST', {})).json()).run.status, 'paused');
  assert.equal((await (await invoke(url+'/resume', 'POST', {})).json()).run.status, 'running');
  assert.equal((await (await invoke(url+'/stop', 'POST', {})).json()).run.status, 'cancelled');
  assert.equal((await (await invoke(url, 'GET')).json()).run.status, 'cancelled');
});

test('invalid model output marks the run failed without returning model contents', async t => {
  const { id, invoke, graph, instances, env } = fixture(t);
  env.AGENTSAM_WAI.run = async () => ({ response: 'not-json' });
  await invoke('', 'PUT', graph);
  await invoke('/'+id+'/publish', 'POST', { revision: 1 });
  const response = await (await invoke('/'+id+'/start', 'POST', { input: { evidence: [] } }, { key: 'failure-request' })).json();
  const instance = instances.get(response.run.id);
  await assert.rejects(executeCanvasWorkflow(env, instance.params, { do: async (...args) => args.at(-1)() }, loadAccountWorkflow));
  const result = await (await invoke('/'+id+'/runs/'+response.run.id, 'GET')).json();
  assert.equal(result.run.status, 'failed');
  assert(!JSON.stringify(result).includes('not-json'));
});

test('multi-account context uses verified membership, not the actor ID or workspace', async t => {
  const { invoke, graph, id } = fixture(t);
  const context = await (await invoke('/context','GET',undefined,{actor:'multi',account:null})).json();
  assert.equal(context.accountId,null);
  assert.equal(context.accounts.length,2);
  assert.equal((await invoke('','GET',undefined,{actor:'multi',account:null})).status,409);
  assert.equal((await invoke('','GET',undefined,{actor:'user_a',account:'forged'})).status,403);
  assert.equal((await invoke('','PUT',graph,{account:'acct_b'})).status,403);
  assert.equal((await invoke('','PUT',graph,{account:'acct_b',actor:'editor'})).status,200);
  const saved = await (await invoke('','GET',undefined,{account:'acct_b'})).json();
  assert.equal(saved[0].accountId,'acct_b');
  assert.deepEqual(await (await invoke('','GET',undefined,{actor:'viewer'})).json(),[]);
  assert.equal((await invoke('/'+id+'/publish','POST',{revision:1},{account:'acct_b'})).status,403);
});

test('a scheduled run fails closed if the initiating member is removed before execution', async t=>{
  const { invoke, graph, id, DB, instances, env } = fixture(t);
  await invoke('','PUT',graph,{account:'acct_b',actor:'editor'});
  await invoke('/'+id+'/publish','POST',{revision:1},{account:'acct_b',actor:'editor'});
  const response=await invoke('/'+id+'/schedule','POST',{at:new Date(Date.now()+60000).toISOString(),input:{evidence:[]}},
    {account:'acct_b',key:'member-revocation-key'});
  const {run}=await response.json();
  DB.exec("UPDATE account_memberships SET status='revoked' WHERE account_id='acct_b' AND user_id='user_a'");
  assert.equal((await invoke('/'+id+'/runs/'+run.id,'GET',undefined,{account:'acct_b'})).status,403);
  await assert.rejects(executeCanvasWorkflow(env,instances.get(run.id).params,{sleepUntil:async()=>{},do:async(...args)=>args.at(-1)()},loadAccountWorkflow));
  const read=await(await invoke('/'+id+'/runs/'+run.id,'GET',undefined,{account:'acct_b',actor:'user_b'})).json();
  assert.equal(read.run.status,'failed');
  assert.match(read.run.error,/no longer run/);
});

test('project reader follows account policy and project ownership without a per-tool trust grant',async t=>{
  const {invoke,graph,id,DB,instances,env}=fixture(t);
  DB.exec(`
    CREATE TABLE tenants(id TEXT PRIMARY KEY,name TEXT,owner_account_id TEXT);
    CREATE TABLE workspaces(id TEXT PRIMARY KEY,user_id TEXT,tenant_id TEXT,owner_tenant_id TEXT);
    CREATE TABLE clients(id TEXT PRIMARY KEY,name TEXT,display_name TEXT,contact_name TEXT,is_internal INT);
    CREATE TABLE agentsam_tickets(id TEXT PRIMARY KEY,account_id TEXT,project TEXT,title TEXT,status TEXT,status_reason TEXT,updated_at INTEGER);
    CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY,domain TEXT,verb TEXT,description TEXT,is_mutating INT,is_active INT DEFAULT 1,updated_at INT);
    CREATE TABLE agentsam_tools(id TEXT PRIMARY KEY,tool_name TEXT,tool_key TEXT,display_name TEXT,tool_category TEXT,handler_type TEXT,handler_key TEXT,
      capability_key TEXT,description TEXT,input_schema TEXT,output_schema TEXT,account_id TEXT,plugin_id TEXT,plugin_key TEXT,is_global INT DEFAULT 1,
      is_active INT DEFAULT 1,is_degraded INT DEFAULT 0,risk_level TEXT DEFAULT 'low',connector_access_class TEXT DEFAULT 'read',dispatch_target TEXT DEFAULT 'internal',
      requires_approval INT DEFAULT 0,requires_confirmation INT DEFAULT 0,max_calls_per_session INT,oauth_visible INT DEFAULT 0,connector_visible INT DEFAULT 0,updated_at INT);
    CREATE TABLE agentsam_tool_policy(tool_id TEXT PRIMARY KEY,risk_level TEXT,dispatch_target TEXT,connector_access_class TEXT,
      requires_approval INT DEFAULT 0,requires_confirmation INT DEFAULT 0,max_calls_per_session INT,oauth_visible INT DEFAULT 0,connector_visible INT DEFAULT 0,updated_at INT);
    CREATE TABLE agentsam_tool_capabilities(tool_id TEXT,capability_key TEXT,is_primary INT,requirement_type TEXT DEFAULT 'required',PRIMARY KEY(tool_id,capability_key));
    CREATE TABLE agentsam_account_policy(account_id TEXT PRIMARY KEY,approval_mode TEXT,max_tool_risk TEXT,network_enabled INT,max_cost_per_call_usd REAL,max_cost_per_session_usd REAL);
    CREATE TABLE agentsam_mcp_allowlist(id TEXT,user_id TEXT,workspace_id TEXT,tool_key TEXT,agentsam_tools_id TEXT,notes TEXT,is_allowed INT,
      requires_approval INT,preference TEXT,granted_by TEXT,max_calls_per_day INT,risk_level_override TEXT,agent_id TEXT,UNIQUE(user_id,workspace_id,tool_key));
    INSERT INTO agentsam_account_policy(account_id,approval_mode,max_tool_risk,network_enabled) VALUES ('acct_b','auto','medium',1);
  `);
  DB.exec(readFileSync(new URL('../migrations/1421_projects_account_ownership.sql',import.meta.url),'utf8'));
  DB.exec(`
    INSERT INTO tenants VALUES ('foreign_tenant','Foreign tenant','acct_a');
    INSERT INTO projects(id,name,status,description,updated_at,owner_user_id,tenant_id) VALUES
      ('p1','B project','active','Work in scope','2026-12-02 10:00:00','editor',NULL),
      ('p2','Other project','active','Must not leak',NULL,'user_a',NULL),
      ('p3','Conflicting historical row','active','Must not leak',NULL,'acct_a','foreign_tenant');
    UPDATE projects SET account_id='acct_b' WHERE id='p1';
    UPDATE projects SET account_id='acct_a' WHERE id='p2';
    INSERT INTO agentsam_tickets VALUES ('ok','acct_b','p1','Linked','active',NULL,1),
      ('leak','acct_a','p1','Wrong account','active',NULL,1),('loose','acct_b','B project','Name only','active',NULL,1);
  `);
  const member={account:'acct_b',actor:'user_a',origin:'https://studio.example'};
  const editor={...member,actor:'editor'};
  const allowed=await(await invoke('/project-access','GET',undefined,member)).json();
  assert.equal(allowed.canRun,true);
  assert.deepEqual(allowed.projects.map(p=>p.id),['p1']);
  assert.equal((await invoke('/project-access','PUT',{trusted:true},member)).status,405);
  assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM agentsam_mcp_allowlist').first()).n,0);
  const draft={...graph,workflowKey:'project.catch_up',inputSchema:{type:'object',required:['project_id','evidence']},outputSchema:{}};
  await invoke('','PUT',draft,editor);
  await invoke('/'+id+'/publish','POST',{revision:1},editor);
  assert.equal((await invoke('/'+id+'/start','POST',{input:{project_id:'p2'}},{...member,key:'outsider-key-123'})).status,404);
  const started=await(await invoke('/'+id+'/start','POST',{input:{project_id:'p1'}},{...member,key:'owned-project-123'})).json();
  env.AGENTSAM_WAI.run=async(_,settings)=>{
    const {initial_input}=JSON.parse(settings.messages[1].content);
    assert.deepEqual(initial_input.evidence.map(item=>item.id),['work-project:p1','work-ticket:ok']);
    return {response:{project_id:'p1',status:'insufficient_evidence',changes:[],open_items:[],next_action:null}};
  };
  await executeCanvasWorkflow(env,instances.get(started.run.id).params,{do:async(...args)=>args.at(-1)()},loadAccountWorkflow);
  const result=await(await invoke('/'+id+'/runs/'+started.run.id,'GET',undefined,member)).json();
  assert.equal(result.run.status,'completed');
  DB.exec("UPDATE agentsam_account_policy SET network_enabled=0 WHERE account_id='acct_b'");
  assert.equal((await invoke('/'+id+'/start','POST',{input:{project_id:'p1'}},{...member,key:'after-policy-change-123'})).status,403);
});

test('project-bound workflow runs persist the project association as a run snapshot', async t => {
  const f = fixture(t);
  const { DB, id, invoke, graph } = f;
  DB.exec(`ALTER TABLE projects ADD COLUMN account_id TEXT;
    INSERT INTO projects(id,account_id,name,description,status,updated_at) VALUES ('project_runtime','acct_a','Runtime project','','active','2026-12-03');`);
  const projectGraph = { ...graph, projectId: 'project_runtime' };
  const saved = await (await invoke('', 'PUT', projectGraph)).json();
  assert.equal(saved.projectId, 'project_runtime');
  await invoke('/' + id + '/publish', 'POST', { revision: 1 });
  const response = await (await invoke('/' + id + '/start', 'POST', { input: { evidence: [] } }, { key: 'project-bound-run-key' })).json();
  assert.equal(response.run.projectId, 'project_runtime');
  const row = await DB.prepare('SELECT project_id FROM agentsam_workflow_runs WHERE id=?').bind(response.run.id).first();
  assert.equal(row.project_id, 'project_runtime');
});

test('conditional field edges execute only the selected branch and persist the result', async t => {
  const f = fixture(t);
  const { DB, id, invoke, graph, instances, env } = f;
  let calls = 0;
  env.AGENTSAM_WAI.run = async () => ({
    response: calls++ === 0 ? { reference_required: true } : { message: 'reference generated' },
  });
  const branchGraph = {
    ...graph,
    entryNodeKey: 'plan',
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    nodes: [
      { nodeKey: 'plan', kind: 'agent', title: 'Plan', config: { system_prompt: 'Decide whether a reference is required.' } },
      { nodeKey: 'gate', kind: 'branch', title: 'Reference required?', config: { branch_field: 'reference_required', source: 'prior_outputs.plan' } },
      { nodeKey: 'reference', kind: 'agent', title: 'Generate reference', config: { system_prompt: 'Generate the reference.' } },
      { nodeKey: 'done', kind: 'output', title: 'Return result' },
    ],
    edges: [
      { fromNodeKey: 'plan', toNodeKey: 'gate', conditionType: 'always' },
      { fromNodeKey: 'gate', toNodeKey: 'reference', conditionType: 'field', condition: { path: '$.prior_outputs.plan.reference_required', operator: 'eq', value: true }, priority: 0 },
      { fromNodeKey: 'gate', toNodeKey: 'done', conditionType: 'field', condition: { path: '$.prior_outputs.plan.reference_required', operator: 'eq', value: false }, priority: 1 },
      { fromNodeKey: 'reference', toNodeKey: 'done', conditionType: 'always' },
    ],
  };
  await invoke('', 'PUT', branchGraph);
  const report = await (await invoke('/' + id + '/analyze', 'POST', {})).json();
  assert.equal(report.runnable, true, report.errors.join(' '));
  await invoke('/' + id + '/publish', 'POST', { revision: 1 });
  const started = await (await invoke('/' + id + '/start', 'POST', { input: {} }, { key: 'conditional-branch-run' })).json();
  await executeCanvasWorkflow(env, instances.get(started.run.id).params, { do: async (...args) => args.at(-1)() }, loadAccountWorkflow);
  const completed = await (await invoke('/' + id + '/runs/' + started.run.id, 'GET')).json();
  assert.equal(completed.run.status, 'completed');
  assert.deepEqual(completed.run.output, { message: 'reference generated' });
  assert.equal(calls, 2);
});

test('approval steps wait durably, record decisions, and stop on rejection', async t => {
  const approvedFixture = fixture(t);
  const { DB, id, invoke, graph, instances, env } = approvedFixture;
  const approvalGraph = {
    ...graph,
    inputSchema: { type: 'object' },
    outputSchema: { type: 'object' },
    entryNodeKey: 'review',
    nodes: [
      { nodeKey: 'review', kind: 'approval', title: 'Review brief', config: { action_summary: 'Review the brief before it is shared.', ttl_sec: 600 } },
      { nodeKey: 'done', kind: 'output', title: 'Return reviewed brief' },
    ],
    edges: [{ fromNodeKey: 'review', toNodeKey: 'done', conditionType: 'always' }],
  };
  await invoke('', 'PUT', approvalGraph);
  const report = await (await invoke('/' + id + '/analyze', 'POST', {})).json();
  assert.equal(report.runnable, true, report.errors.join(' '));
  await invoke('/' + id + '/publish', 'POST', { revision: 1 });
  const started = await (await invoke('/' + id + '/start', 'POST', { input: { brief: 'draft' } }, { key: 'approval-accepted-run' })).json();
  const instance = instances.get(started.run.id);
  const step = {
    do: async (...args) => args.at(-1)(),
    waitForEvent: async (_name, options) => {
      const row = await DB.prepare('SELECT metadata_json FROM agentsam_workflow_runs WHERE id=?').bind(started.run.id).first();
      const pending = JSON.parse(row.metadata_json).pendingApproval;
      assert.equal(options.type, pending.eventType);
      const approvalResponse = await invoke('/' + id + '/runs/' + started.run.id + '/approvals/' + pending.id, 'POST', { decision: 'approved', note: 'Reviewed.' });
      assert.equal(approvalResponse.status, 200);
      return { payload: { approvalId: pending.id, decision: 'approved', actorId: 'user_a', accountId: 'acct_a', note: 'Reviewed.', decidedAt: Date.now() } };
    },
  };
  await executeCanvasWorkflow(env, instance.params, step, loadAccountWorkflow);
  const completed = await (await invoke('/' + id + '/runs/' + started.run.id, 'GET')).json();
  assert.equal(completed.run.status, 'completed');
  const metadata = await DB.prepare('SELECT metadata_json FROM agentsam_workflow_runs WHERE id=?').bind(started.run.id).first();
  assert.equal(JSON.parse(metadata.metadata_json).approvalHistory[0].decision, 'approved');
  assert.equal(JSON.parse(metadata.metadata_json).pendingApproval, undefined);

  const rejectedFixture = fixture(t);
  const rejectedGraph = { ...rejectedFixture.graph, inputSchema: { type: 'object' }, outputSchema: { type: 'object' },
    entryNodeKey: 'review',
    nodes: [
      { nodeKey: 'review', kind: 'approval', title: 'Review brief', config: { action_summary: 'Review the brief.', ttl_sec: 600 } },
      rejectedFixture.graph.nodes[1],
    ],
    edges: [{ fromNodeKey: 'review', toNodeKey: 'done', conditionType: 'always' }],
  };
  await rejectedFixture.invoke('', 'PUT', rejectedGraph);
  await rejectedFixture.invoke('/' + rejectedFixture.id + '/publish', 'POST', { revision: 1 });
  const rejectedStart = await (await rejectedFixture.invoke('/' + rejectedFixture.id + '/start', 'POST', { input: {} }, { key: 'approval-rejected-run' })).json();
  await executeCanvasWorkflow(rejectedFixture.env, rejectedFixture.instances.get(rejectedStart.run.id).params, {
    do: async (...args) => args.at(-1)(),
    waitForEvent: async () => {
      const row = await rejectedFixture.DB.prepare('SELECT metadata_json FROM agentsam_workflow_runs WHERE id=?').bind(rejectedStart.run.id).first();
      const pending = JSON.parse(row.metadata_json).pendingApproval;
      return { payload: { approvalId: pending.id, decision: 'rejected', actorId: 'user_a', accountId: 'acct_a', decidedAt: Date.now() } };
    },
  }, loadAccountWorkflow);
  const rejected = await (await rejectedFixture.invoke('/' + rejectedFixture.id + '/runs/' + rejectedStart.run.id, 'GET')).json();
  assert.equal(rejected.run.status, 'cancelled');
  assert.equal(rejected.run.output.status, 'rejected');
});

test('production-length run IDs support run reads and owner/admin approval decisions', async t => {
  const { DB, id, invoke, graph, instances } = fixture(t);
  await invoke('', 'PUT', graph);
  await invoke('/' + id + '/publish', 'POST', { revision: 1 });
  const runId = 'wrun_0123456789abcdef';
  const stepId = 'estep_0123456789abcdef0123456789abcdef';
  const pending = { id: 'appr_0123456789abcdef0123456789abcdef', eventType: 'approval_0123456789abcdef0123456789abcdef', nodeKey: 'review', stepType: 'approval', executionStepId: stepId, title: 'Review', actionSummary: 'Review this action.', createdAt: Date.now(), expiresAt: Date.now() + 60000 };
  const metadata = { revision: 1, actorId: 'user_a', pendingApproval: pending };
  await DB.prepare("INSERT INTO agentsam_workflow_runs (id,workflow_id,account_id,trigger_kind,status,waiting_reason,input_json,output_json,error_json,cf_workflow_instance_id,metadata_json,created_at,updated_at) VALUES (?,?,?,'manual','waiting','human_input','{}','{}','{}',?,?,unixepoch(),unixepoch())")
    .bind(runId, id, 'acct_a', runId, JSON.stringify(metadata)).run();
  await DB.prepare(`INSERT INTO agentsam_execution_steps
    (id,workflow_run_id,node_key,node_type,step_type,status,account_id,workflow_revision,started_at)
    VALUES (?,?,'review','approval','approval','approval_pending','acct_a',1,unixepoch())`).bind(stepId, runId).run();
  await DB.prepare(`INSERT INTO agentsam_approval_queue
    (id,account_id,workflow_run_id,execution_step_id,workflow_key,action_summary,approval_type,status,expires_at)
    VALUES (?,'acct_a',?,?,'canvas.test','Review this action.','workflow','pending',?)`)
    .bind(pending.id, runId, stepId, Math.floor(pending.expiresAt / 1000)).run();
  const instance = { events: [], status: async () => ({ status: 'waiting' }), sendEvent: async event => { instance.events.push(event); } };
  instances.set(runId, instance);
  const detail = await (await invoke('/' + id + '/runs/' + runId, 'GET')).json();
  assert.equal(detail.run.status, 'waiting');
  assert.equal(detail.run.pendingApproval.id, pending.id);
  const path = '/' + id + '/runs/' + runId + '/approvals/' + pending.id;
  assert.equal((await invoke(path, 'POST', { decision: 'approved' }, { actor: 'viewer' })).status, 403);
  assert.equal((await invoke(path, 'POST', { decision: 'approved' })).status, 200);
  assert.equal(instance.events[0].type, pending.eventType);
  assert.equal(instance.events[0].payload.decision, 'approved');
});

for (const processFailure of [null, 'recovery', 'unhandled']) test(processFailure
  ? 'a durable terminal failure ' + processFailure + ' preserves its receipt without replaying the process'
  : 'a published action node executes after its exact approval and returns a redacted durable tool receipt', async t => {
  const f = fixture(t);
  const { DB, id, invoke, env, instances } = f;
  env.AGENTSAM_WAI.run = async () => ({
    response: { campaign: { id: 'cmp_12', revision: 7, name: 'Spring launch' } },
  });
  const resolved = {
    tool: {
      id: 'tool_campaign_create',
      tool_key: 'brand.campaign.create',
      display_name: 'Create campaign',
      input_schema: { type: 'object', required: ['campaign'], properties: { campaign: { type: 'object' } } },
      output_schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    },
    mapping: { capability_key: 'marketing.campaign.create', domain: 'marketing', verb: 'campaign.create' },
    effectiveTool: { risk_level: 'medium' },
    plugin: { transport: 'remote_jsonrpc' },
    operation: 'campaign.create',
    requiresApproval: true,
  };
  const actionGraph = {
    ...f.graph,
    entryNodeKey: 'review',
    inputSchema: { type: 'object', required: ['campaign'], properties: { campaign: { type: 'object' } } },
    outputSchema: processFailure ? { type: 'object' } : { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
    nodes: [
      { nodeKey: 'review', kind: 'approval', title: 'Approve campaign creation',
        config: { action_summary: 'Review the campaign before creating it.', target_node_key: 'create', ttl_sec: 600 } },
      { nodeKey: 'create', kind: 'action', title: 'Create campaign', resolutionMode: 'pinned',
        capabilityKey: 'marketing.campaign.create', pinnedToolId: 'tool_campaign_create',
        config: { authorized_operation: 'campaign.create', resource_type: 'campaign',
          resource_id_path: '$.campaign.id', resource_revision_path: '$.campaign.revision' },
        inputSchema: { type: 'object' }, outputSchema: { type: 'object', required: ['id'] } },
      { nodeKey: 'done', kind: 'output', title: 'Return created campaign' },
      ...(processFailure === 'recovery' ? [{ nodeKey: 'recover', kind: 'output', title: 'Return failure receipt' }] : []),
    ],
    edges: [
      { fromNodeKey: 'review', toNodeKey: 'create', conditionType: 'always' },
      { fromNodeKey: 'create', toNodeKey: 'done', conditionType: 'always' },
      ...(processFailure === 'recovery' ? [{ fromNodeKey: 'create', toNodeKey: 'recover', conditionType: 'status', priority: 1, condition: { from_status: 'failed' } }] : []),
    ],
  };
  await invoke('', 'PUT', actionGraph);
  const workflowActionOptions = { resolveWorkflowAction: async () => resolved };
  const analysis = await (await invoke('/' + id + '/analyze', 'POST', {}, {}, workflowActionOptions)).json();
  assert.equal(analysis.runnable, true, analysis.errors.join(' '));
  await invoke('/' + id + '/publish', 'POST', { revision: 1 }, {}, workflowActionOptions);
  const started = await (await invoke('/' + id + '/start', 'POST', {
    input: { campaign: { id: 'cmp_12', revision: 7, name: 'Spring launch' } },
  }, { key: 'workflow-action-receipt' }, workflowActionOptions)).json();
  const runId = started.run.id;
  let executionCount = 0;
  const actionRuntime = {
    resolve: async (_env, _accountId, node) => {
      assert.equal(node.nodeKey, 'create');
      return resolved;
    },
    execute: async (_env, input) => {
      executionCount += 1;
      assert.equal(input.node.nodeKey, 'create');
      assert.equal(input.approval.targetNodeKey, 'create');
      assert.equal(input.approval.toolId, 'tool_campaign_create');
      assert.equal(input.approval.resourceId, 'cmp_12');
      assert.equal(input.approval.resourceRevision, '7');
      if (processFailure) throw Object.assign(new Error('Process timed out'), {
        code: 'superbash_timed_out', executionReceipt: { job_id: 'tjob_failure', connection_id: 'conn_fixture', status: 'timed_out',
          exit_code: null, timed_out: true, output_available: true },
      });
      return {
        output: { id: 'cmp_created', api_token: 'must-not-be-stored' },
        tool: { id: 'tool_campaign_create', toolKey: 'brand.campaign.create' },
      };
    },
  };
  const step = {
    do: async (...args) => {
      if (args[0] !== 'Execute registered tool create') return args.at(-1)();
      // Model the durable provider's value serialization, not a shared JS error object.
      assert.equal(args[1].retries.limit, 0);
      try { return JSON.parse(JSON.stringify(await args.at(-1)())); }
      catch (error) { throw new Error(error.message); }
    },
    waitForEvent: async (_name, options) => {
      const row = await DB.prepare('SELECT metadata_json FROM agentsam_workflow_runs WHERE id=?').bind(runId).first();
      const pending = JSON.parse(row.metadata_json).pendingApproval;
      assert.equal(options.type, pending.eventType);
      assert.equal(pending.toolId, 'tool_campaign_create');
      assert.equal(pending.capabilityKey, 'marketing.campaign.create');
      assert.equal(pending.resourceId, 'cmp_12');
      const response = await invoke('/' + id + '/runs/' + runId + '/approvals/' + pending.id, 'POST', {
        decision: 'approved', note: 'Campaign checked.',
      });
      assert.equal(response.status, 200);
      return { payload: {
        approvalId: pending.id, decision: 'approved', actorId: 'user_a', accountId: 'acct_a',
        note: 'Campaign checked.', decidedAt: Date.now(),
      } };
    },
  };
  if (processFailure === 'unhandled') {
    await assert.rejects(executeCanvasWorkflow(env, instances.get(runId).params, step, loadAccountWorkflow, actionRuntime));
  } else await executeCanvasWorkflow(env, instances.get(runId).params, step, loadAccountWorkflow, actionRuntime);
  assert.equal(executionCount, 1);
  const detail = await (await invoke('/' + id + '/runs/' + runId, 'GET')).json();
  if (processFailure) {
    assert.equal(detail.run.status, processFailure === 'recovery' ? 'completed' : 'failed');
    const action = detail.run.steps.find(item => item.kind === 'action');
    assert.equal(action.status, 'failed');
    assert.equal(action.output.job_id, 'tjob_failure');
    assert.equal(action.output.status, 'timed_out');
    assert.equal(action.output.output_available, true);
    if (processFailure === 'recovery') assert.equal(detail.run.output.execution_receipt.job_id, 'tjob_failure');
    return;
  }
  assert.equal(detail.run.status, 'completed');
  assert.equal(detail.run.output.id, 'cmp_created');
  assert.equal(detail.run.output.api_token, '[redacted]');
  assert.equal(detail.run.steps.length, 3);
  assert.equal(detail.run.steps[0].kind, 'approval');
  assert.equal(detail.run.steps[0].status, 'completed');
  assert.equal(detail.run.steps[0].approvalId, detail.run.approvalHistory[0].approvalId);
  assert.equal(detail.run.steps[1].kind, 'action');
  assert.equal(detail.run.steps[1].status, 'completed');
  assert.equal(detail.run.steps[1].toolKey, 'brand.campaign.create');
  assert.equal(detail.run.steps[1].approvalId, detail.run.approvalHistory[0].approvalId);
  assert.equal(detail.run.steps[1].output.api_token, '[redacted]');
  assert.equal(detail.run.steps[2].kind, 'output');
  assert.equal(detail.run.steps[2].status, 'completed');
  const stored = await DB.prepare(`SELECT input_json,output_json,status,execution_id,workflow_revision,authorized_operation
    FROM agentsam_execution_steps WHERE account_id=? AND workflow_run_id=? AND node_key='create'`).bind('acct_a', runId).first();
  assert.equal(stored.status, 'success');
  assert.equal(stored.execution_id, null);
  assert.equal(stored.workflow_revision, 1);
  assert.equal(stored.authorized_operation, 'campaign.create');
  assert.equal(JSON.parse(stored.output_json).api_token, '[redacted]');
  assert.equal(stored.input_json.includes('must-not-be-stored'), false);
  const approvalRow = await DB.prepare('SELECT status,execution_step_id FROM agentsam_approval_queue WHERE id=?').bind(detail.run.approvalHistory[0].approvalId).first();
  assert.equal(approvalRow.status, 'approved');
  assert.equal(approvalRow.execution_step_id, detail.run.steps[0].id);
});

const link = (fromNodeKey, toNodeKey, priority = 0) => ({ fromNodeKey, toNodeKey, conditionType: 'always', priority });
const agent = key => ({ nodeKey: key, kind: 'agent', title: key, config: { system_prompt: 'agent ' + key } });

function swarmGraph(graph, maxConcurrency) {
  return { ...graph, entryNodeKey: 'split', outputSchema: { type: 'object' },
    nodes: [{ nodeKey: 'split', kind: 'parallel', title: 'Split', config: maxConcurrency ? { max_concurrency: maxConcurrency } : {} },
      agent('a'), agent('b'), agent('c'),
      { nodeKey: 'gather', kind: 'join', title: 'Gather' }, { nodeKey: 'done', kind: 'output', title: 'Return' }],
    edges: [link('split', 'a'), link('split', 'b', 1), link('split', 'c', 2), link('a', 'gather'), link('b', 'gather'), link('c', 'gather'), link('gather', 'done')] };
}

async function startSwarm(f, graph) {
  assert.equal((await f.invoke('', 'PUT', graph)).status, 200);
  const published = await f.invoke('/' + f.id + '/publish', 'POST', { revision: 1 });
  assert.equal(published.status, 200, JSON.stringify(await published.clone().json()));
  const { run } = await (await f.invoke('/' + f.id + '/start', 'POST', { input: { evidence: [] } }, { key: 'swarm-request' })).json();
  return { run, params: f.instances.get(run.id).params };
}

// Like the Workflows engine, a step name must identify exactly one piece of work.
const uniqueSteps = () => {
  const names = new Set();
  return { do: async (name, ...args) => { assert(!names.has(name), 'duplicate step ' + name); names.add(name); return args.at(-1)(); } };
};

const promptKey = request => request.messages[0].content.split('\n').at(-1).replace('agent ', '');

for (const [limit, expected] of [[undefined, 3], [2, 2]]) {
  test(`parallel paths run together (limit ${limit ?? 'none'}) and the join keys their results`, async t => {
    const f = fixture(t);
    let running = 0;
    let peak = 0;
    f.env.AGENTSAM_WAI.run = async (_model, request) => {
      peak = Math.max(peak, ++running);
      await new Promise(resolve => setTimeout(resolve, 20));
      running -= 1;
      return { response: { from: promptKey(request) } };
    };
    const { run, params } = await startSwarm(f, swarmGraph(f.graph, limit));
    await executeCanvasWorkflow(f.env, params, uniqueSteps(), loadAccountWorkflow);
    const { run: result } = await (await f.invoke('/' + f.id + '/runs/' + run.id, 'GET')).json();
    assert.equal(result.status, 'completed');
    assert.deepEqual(result.output, { a: { from: 'a' }, b: { from: 'b' }, c: { from: 'c' } });
    assert.equal(peak, expected);
    assert.equal(result.steps.length, 6);
    assert(result.steps.every(step => step.status === 'completed'));
    assert.deepEqual([result.steps[0].nodeKey, result.steps.at(-1).nodeKey], ['split', 'done']);
  });
}

test('a failed parallel path lets its siblings finish, then fails the run', async t => {
  const f = fixture(t);
  f.env.AGENTSAM_WAI.run = async (_model, request) => {
    if (promptKey(request) === 'a') return { response: 'not-json' };
    await new Promise(resolve => setTimeout(resolve, 20));
    return { response: { ok: true } };
  };
  const { run, params } = await startSwarm(f, swarmGraph(f.graph));
  await assert.rejects(executeCanvasWorkflow(f.env, params, uniqueSteps(), loadAccountWorkflow));
  const { run: result } = await (await f.invoke('/' + f.id + '/runs/' + run.id, 'GET')).json();
  assert.equal(result.status, 'failed');
  const status = Object.fromEntries(result.steps.map(step => [step.nodeKey, step.status]));
  assert.deepEqual(status, { split: 'failed', a: 'failed', b: 'completed', c: 'completed' });
});

test('analyze rejects parallel shapes the runner cannot execute safely', async t => {
  const f = fixture(t);
  const base = swarmGraph(f.graph);
  const check = async (graph, pattern) => {
    const report = analyzeWorkflow({ ...graph, nodes: graph.nodes.map(node => ({ config: {}, ...node })) }, f.env);
    assert.equal(report.runnable, false);
    assert.match(report.errors.join(' '), pattern);
  };
  await check({ ...base, edges: base.edges.filter(edge => edge.toNodeKey !== 'b' && edge.toNodeKey !== 'c' && edge.fromNodeKey !== 'b' && edge.fromNodeKey !== 'c') }, /at least two paths/);
  await check({ ...base, edges: [...base.edges.filter(edge => edge.fromNodeKey !== 'c'), link('c', 'done')] }, /cannot contain an output/);
  await check({ ...base, nodes: base.nodes.map(node => node.nodeKey === 'b' ? { nodeKey: 'b', kind: 'approval', title: 'Review', config: { action_summary: 'x' } } : node) }, /cannot contain an approval/);
  await check({ ...base, edges: [...base.edges.filter(edge => edge.fromNodeKey !== 'b'), link('b', 'a')] }, /cannot share a step|cannot enter/);
});

test('ACP workflow timeout schemas accept and enforce finite numeric bounds', () => {
  const schema = { type: 'object', required: ['timeout_ms'], additionalProperties: false,
    properties: { timeout_ms: { type: 'integer', minimum: 1000, maximum: 7200000, default: 30000 } } };
  assert.equal(supportedSchema(schema), true);
  for (const timeout_ms of [1000, 30000, 7200000]) assert.equal(matchesSchema({ timeout_ms }, schema), true);
  for (const timeout_ms of [999, 7200001, 1000.5, '30000', NaN, Infinity]) assert.equal(matchesSchema({ timeout_ms }, schema), false);
  assert.equal(matchesSchema({}, schema), false);
  assert.equal(supportedSchema({ type: 'number', minimum: '1000' }), false);
  assert.equal(supportedSchema({ type: 'number', maximum: Infinity }), false);
  assert.equal(supportedSchema({ type: 'number', minimum: 2, maximum: 1 }), false);
  assert.equal(supportedSchema({ type: 'number', exclusiveMinimum: 1 }), false);
  assert.equal(matchesSchema(-0.5, { type: 'number', minimum: -0.5, maximum: 0.5 }), true);
});

test('agent trace evaluation template validates, routes both verdicts and requires durable review', async t => {
  const template = JSON.parse(readFileSync(new URL('../../../../templates/workflows/agent-trace-evaluation.json', import.meta.url), 'utf8'));
  for (const { passed, decision, expectedStatus } of [
    { passed: true, decision: 'approved', expectedStatus: 'completed' },
    { passed: false, decision: 'approved', expectedStatus: 'completed' },
    { passed: true, decision: 'rejected', expectedStatus: 'cancelled' },
  ]) {
    const { DB, id, invoke, instances, env } = fixture(t);
    const graph = { ...template, id, revision: 0 };
    const summary = { source:'openai', mode:'application-observations', report_sha256:'a'.repeat(64), passed:true, cases:[{id:'lookup',failed_checks:[]}] };
    const input = { suite:'fixture',fixture_sha256:'b'.repeat(64),passed,baseline:summary,
      candidate:{...summary,passed,cases:[{id:'lookup',failed_checks:passed?[]:['tool_count']}]},
      changes:passed?[]:[{case:'lookup',step:'tool_count',change:'regression'}] };
    assert(supportedSchema(graph.inputSchema));
    assert(matchesSchema(input,graph.inputSchema));
    assert(!matchesSchema({...input,raw_trace:'private'},graph.inputSchema));
    assert.equal((await invoke('', 'PUT', graph)).status, 200);
    const analyzed = await (await invoke('/'+id+'/analyze', 'POST', {})).json();
    assert.equal(analyzed.runnable,true,JSON.stringify(analyzed.errors));
    assert.equal((await invoke('/'+id+'/publish','POST',{revision:1})).status,200);
    assert.equal((await invoke('/'+id+'/start','POST',{input:{...input,passed:'true'}},{key:'invalid-input'})).status,400);
    const started = await (await invoke('/'+id+'/start','POST',{input},{key:'evaluation-review'})).json();
    const runId = started.run.id;
    await executeCanvasWorkflow(env,instances.get(runId).params,{
      do:async (...args)=>args.at(-1)(),
      waitForEvent:async ()=>{
        const record=await DB.prepare('SELECT metadata_json FROM agentsam_workflow_runs WHERE id=?').bind(runId).first();
        const pending=JSON.parse(record.metadata_json).pendingApproval;
        assert.equal(pending.nodeKey,passed?'review_pass':'review_failure');
        const response=await invoke('/'+id+'/runs/'+runId+'/approvals/'+pending.id,'POST',{decision,note:'Evidence reviewed'});
        assert.equal(response.status,200);
        return {payload:{approvalId:pending.id,decision,actorId:'user_a',accountId:'acct_a',decidedAt:Date.now()}};
      },
    },loadAccountWorkflow);
    const result=await (await invoke('/'+id+'/runs/'+runId,'GET')).json();
    assert.equal(result.run.status,expectedStatus);
    if(decision==='approved') assert.deepEqual(result.run.output,input);
    else assert.equal(result.run.output.status,'rejected');
  }
});
