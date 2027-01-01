import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteDatabase } from '../../src/local/sqlite.js';
import { applyRuntimeMigrations } from '../../src/local/migrations.js';
import { DatabaseAgentControlClient, HttpAgentControlClient } from '../../src/acp/client.js';
import { createAgentControlHttpHandler } from '../../src/acp/http.js';
import { handleAgentControlRequest } from '../../apps/local-studio/backend/worker/agent-control-service.js';
import { createAgentRunJobHandler } from '../../src/acp/agent-executor.js';

test('D1-shaped database control adapter hosts the same ACP contract without local filesystem authority', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-acp-database-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = await createLocalSqliteDatabase(path.join(dir, 'host.sqlite'));
  t.after(() => db.close());
  await applyRuntimeMigrations(db);

  const databaseControl = new DatabaseAgentControlClient({ database: db, kind: 'database-test' });
  const handler = createAgentControlHttpHandler({ control: databaseControl });
  const client = new HttpAgentControlClient({
    baseUrl: 'https://host.example.test',
    fetchImpl: (url, init = {}) => handler(new Request(url, init)),
  });

  const root = await client.start({
    objective: 'Coordinate through a D1-shaped host',
    role: 'lead',
    runtime_requirements: {
      capabilities: ['exec', 'filesystem'],
      preferred_providers: ['google_cloud', 'cloudflare', 'local'],
    },
  });
  assert.equal(root.status, 'queued');

  const child = await client.spawn(root.run_id, {
    objective: 'Perform one child operation',
    role: 'worker',
    runtime_requirements: { capabilities: ['exec'] },
  });
  assert.equal(child.parent_run_id, root.run_id);

  const tree = await client.tree(root.run_id);
  assert.equal(tree.children.length, 1);
  assert.equal(tree.children[0].id, child.child_run_id);
  assert.equal(tree.status, 'waiting_child');

  const events = await client.events(root.run_id);
  assert.deepEqual(events.map((event) => event.eventType), [
    'run.created',
    'run.queued',
    'run.status',
  ]);

  const spawnJob = await db.prepare(
    'SELECT master_run_id, status, subagents_spawned FROM agentsam_spawn_job WHERE id = ?'
  ).bind(child.spawn_job_id).first();
  assert.equal(spawnJob.master_run_id, root.run_id);
  assert.equal(spawnJob.status, 'running');
  assert.equal(spawnJob.subagents_spawned, 1);

  const queueRows = await db.prepare(
    "SELECT kind, source_run_id, job_json FROM agentsam_queue_job ORDER BY created_at_unix, id"
  ).all();
  assert.deepEqual(queueRows.results.map((row) => row.kind), ['agent.run', 'agent.run']);
  assert.deepEqual(
    queueRows.results.map((row) => row.source_run_id).sort(),
    [root.run_id, child.child_run_id].sort(),
  );
});


test('hosted D1 control route scopes runs to the authenticated account and writes timeout analytics', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-acp-d1-host-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = await createLocalSqliteDatabase(path.join(dir, 'host.sqlite'));
  t.after(() => db.close());
  await applyRuntimeMigrations(db);
  const env = { DB: db };

  const created = await handleAgentControlRequest(new Request(
    'https://host.example.test/api/agent-control/v1/runs',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ objective: 'Hosted account-scoped run', role: 'lead' }),
    },
  ), env, 'acct_hosted');
  assert.equal(created.status, 202);
  const start = await created.json();
  assert.equal(start.status, 'queued');

  const timeoutRequest = () => new Request(
    `https://host.example.test/api/agent-control/v1/runs/${start.run_id}/timeout`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        error_code: 'run_timeout',
        error_message: 'Hosted run exceeded its deadline',
        created_at_unix: 200,
      }),
    },
  );
  const timedOutResponse = await handleAgentControlRequest(timeoutRequest(), env, 'acct_hosted');
  assert.equal(timedOutResponse.status, 202);
  const timedOut = await timedOutResponse.json();
  assert.equal(timedOut.status, 'timed_out');
  assert.equal(timedOut.storageStatus, 'failed');
  assert.equal(timedOut.analytics.basin.skipped, 'binding_unavailable');

  const persisted = await db.prepare(
    'SELECT status, error_code FROM agentsam_agent_run WHERE id = ?'
  ).bind(start.run_id).first();
  assert.equal(persisted.status, 'failed');
  assert.equal(persisted.error_code, 'run_timeout');

  const fact = await db.prepare(
    'SELECT event_kind, domain, operation, outcome, run_id, dedup_key FROM agentsam_analytics WHERE run_id = ?'
  ).bind(start.run_id).first();
  assert.equal(fact.event_kind, 'runtime');
  assert.equal(fact.domain, 'agent_run');
  assert.equal(fact.operation, 'timeout');
  assert.equal(fact.outcome, 'timed_out');
  assert.equal(fact.dedup_key, `run:${start.run_id}:timed_out`);

  const repeatedResponse = await handleAgentControlRequest(timeoutRequest(), env, 'acct_hosted');
  const repeated = await repeatedResponse.json();
  assert.equal(repeated.timeoutRecorded, false);
  assert.equal(repeated.analytics.deduplicated, true);
  const factCount = await db.prepare(
    'SELECT COUNT(*) AS count FROM agentsam_analytics WHERE run_id = ?'
  ).bind(start.run_id).first();
  assert.equal(factCount.count, 1);

  const foreignRun = await handleAgentControlRequest(new Request(
    `https://host.example.test/api/agent-control/v1/runs/${start.run_id}`,
  ), env, 'acct_other');
  assert.equal(foreignRun.status, 404);
});


test('agent.run timeout errors invoke the configured hosted timeout persistence', async () => {
  const calls = [];
  const handle = createAgentRunJobHandler({
    execute: async () => {
      throw Object.assign(new Error('Provider deadline exceeded'), { code: 'ETIMEDOUT' });
    },
    agentControlClient: {
      async timeout(runId, input) { calls.push({ runId, input }); },
    },
  });
  await assert.rejects(
    handle({
      id: 'job_timeout',
      kind: 'agent.run',
      source_run_id: 'arun_timeout',
      payload: { run_id: 'arun_timeout' },
    }),
    (error) => error.code === 'ETIMEDOUT',
  );
  assert.deepEqual(calls, [{
    runId: 'arun_timeout',
    input: {
      error_code: 'ETIMEDOUT',
      error_message: 'Provider deadline exceeded',
    },
  }]);
});

test('hosted ACP launch honors auto and ask policies with durable exact-command authorization', async t => {
  const { prepareAcpDispatch } = await import('../../apps/local-studio/backend/worker/acp-execution-host.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-acp-policy-'));
  const db = await createLocalSqliteDatabase(path.join(dir, 'host.sqlite'));
  t.after(() => { db.close(); fs.rmSync(dir,{recursive:true,force:true}); });
  await applyRuntimeMigrations(db);
  await db.exec("CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY,status TEXT); INSERT OR IGNORE INTO accounts(id,status) VALUES ('acct_policy','active');");
  const control = new DatabaseAgentControlClient({database:db,accountId:'acct_policy',requireAccount:true});
  const runtime = {id:'conn_policy',connection_id:'conn_policy',name:'fixture',provider:'local',substrate:'host',lifecycle:'persistent',runtime_adapter:'agentsamd',transport:'direct_https',status:'ready',active:true,selectable:true,capabilities:{exec:true},default_root:'/tmp',os:'linux',execution_lane:'local'};
  let needsApproval = false;
  const options = {listCandidates:async()=>[runtime],authorize:async()=>({tool:{id:'tool_policy',tool_key:'agentsam_terminal_local'},decision:{allowed:true,needsApproval}})};
  const start = (model_key='meta:muse-spark-1.3')=>control.start({objective:'Read a fixture',model_key,selected_by:'manual',runtime_requirements:{connection_id:runtime.id}});
  const root = await start();
  const evidence = await prepareAcpDispatch({DB:db},'acct_policy',root.run_id,options);
  assert.equal(evidence.authorization_mode,'account_policy');
  const approval = await db.prepare('SELECT status,approved_by,sanitized_input_json FROM agentsam_approval_queue WHERE id=?').bind(evidence.approval_id).first();
  assert.equal(approval.status,'approved');
  assert.equal(approval.approved_by,'system:acp-account-policy');
  assert.equal(JSON.parse(approval.sanitized_input_json).command_sha256,evidence.command_sha256);
  assert.equal(JSON.parse(approval.sanitized_input_json).model_key,'meta:muse-spark-1.3');
  const {createHash}=await import('node:crypto');
  const command=['agentsam','exec','--prompt','Read a fixture','--cwd','/tmp','--approval-mode','pending','--expected-account','acct_policy','--acp-run-id',root.run_id,'--model','meta:muse-spark-1.3','--require-spend-control','--json'].map(value=>"'"+value+"'").join(' ');
  assert.equal(evidence.command_sha256,createHash('sha256').update(command).digest('hex'));

  assert.deepEqual(await prepareAcpDispatch({DB:db},'acct_policy',root.run_id,options),evidence);
  needsApproval = true;
  await assert.rejects(prepareAcpDispatch({DB:db},'acct_policy',root.run_id,options),/acp_launch_policy_changed/);
  const ask = await start('openai:gpt-6-luna');
  const pending = await prepareAcpDispatch({DB:db},'acct_policy',ask.run_id,options);
  assert.equal(pending.authorization_mode,'account_session');
  assert.equal((await db.prepare('SELECT status FROM agentsam_approval_queue WHERE id=?').bind(pending.approval_id).first()).status,'pending');
});

test('a client-driven session root is running, never queued, spawns children, and only its own caller can complete it', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-acp-client-driven-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = await createLocalSqliteDatabase(path.join(dir, 'host.sqlite'));
  t.after(() => db.close());
  await applyRuntimeMigrations(db);
  const control = new DatabaseAgentControlClient({ database: db, kind: 'database-test' });
  const handler = createAgentControlHttpHandler({ control });
  const client = new HttpAgentControlClient({ baseUrl: 'https://host.example.test', fetchImpl: (url, init = {}) => handler(new Request(url, init)) });

  const session = await client.start({ client_driven: true, source_client: 'agentsam-cli', surface: 'cli', objective: 'Interactive AgentSam CLI session' });
  assert.equal(session.status, 'running');
  assert.equal(session.client_driven, true);
  assert.equal(session.queue_job, null);
  const types = (await client.events(session.run_id)).map((event) => event.eventType ?? event.event_type);
  assert.ok(types.includes('run.started'));
  assert.equal(types.includes('run.queued'), false, 'a client-driven session must never be queued for a runtime consumer');

  const child = await client.spawn(session.run_id, { objective: 'Delegated work', role: 'worker', runtime_requirements: { capabilities: ['exec'] } });
  assert.equal(child.parent_run_id, session.run_id);

  const done = await client.complete(session.run_id, { status: 'completed' });
  assert.equal(done.status, 'completed');
  assert.equal((await client.complete(session.run_id, {})).status, 'completed', 'completion is idempotent');
  assert.equal((await client.complete(session.run_id, {status:'failed'})).status,'completed');
  const terminalEvents=(await client.events(session.run_id)).filter(e=>['run.completed','run.failed'].includes(e.eventType ?? e.event_type));
  assert.equal(terminalEvents.length,1);
  const retry = await client.start({ client_driven:true, objective:'Atomic completion failure' });
  db.exec("CREATE TRIGGER fail_client_completion BEFORE UPDATE OF status ON agentsam_agent_run WHEN NEW.status='completed' BEGIN SELECT RAISE(ABORT,'injected completion failure'); END;");
  await assert.rejects(client.complete(retry.run_id,{status:'completed'}));
  assert.equal((await client.getRun(retry.run_id)).status,'running');
  assert.equal((await client.events(retry.run_id)).filter(e=>(e.eventType ?? e.event_type)==='run.completed').length,0);
  db.exec('DROP TRIGGER fail_client_completion');
  assert.equal((await client.complete(retry.run_id,{status:'completed'})).status,'completed');


  const queuedRoot = await client.start({ objective: 'A normal queued run' });
  await assert.rejects(client.complete(queuedRoot.run_id, {}), (error) => error.code === 'run_not_client_driven');
});

test('hosted Worker route starts a client-driven session without runtime dispatch, and completion is account scoped', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-acp-d1-client-driven-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const db = await createLocalSqliteDatabase(path.join(dir, 'host.sqlite'));
  t.after(() => db.close());
  await applyRuntimeMigrations(db);
  const env = { DB: db };
  const call = (pathname, account, body) => handleAgentControlRequest(new Request(
    `https://host.example.test/api/agent-control/v1${pathname}`,
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) },
  ), env, account);

  const created = await call('/runs', 'acct_cli', { client_driven: true, source_client: 'agentsam-cli', surface: 'cli', objective: 'Interactive AgentSam CLI session' });
  assert.equal(created.status, 202);
  const session = await created.json();
  assert.equal(session.status, 'running');
  assert.equal(session.client_driven, true);
  assert.equal(session.runtime_dispatch ?? session.dispatch ?? null, null, 'no runtime dispatch is prepared for a client-driven root');

  const foreign = await call(`/runs/${session.run_id}/complete`, 'acct_other', {});
  assert.equal(foreign.status, 404);
  const own = await call(`/runs/${session.run_id}/complete`, 'acct_cli', { status: 'completed' });
  assert.ok(own.status < 300);
  assert.equal((await own.json()).status, 'completed');
});
