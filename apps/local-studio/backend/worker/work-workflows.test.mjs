import test from 'node:test';
import assert from 'node:assert/strict';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { handleWorkRequest, isWorkRequest } from './work-service.js';

const path = '/api/work/workflows';
const workflowId = 'wf_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function workflow(overrides = {}) {
  return {
    id: workflowId, workflowKey: workflowId, revision: 0, scopeType: 'platform', lifecycle: 'draft',
    displayName: 'Client intake', description: 'Review an inbound brief.', entryNodeKey: 'review',
    metadata: { source: 'test' }, ui: { viewport: { x: 10, y: 20, zoom: 1 } },
    nodes: [
      { nodeKey: 'review', kind: 'approval', title: 'Review brief', ui: { position: { x: 40, y: 60 } } },
      { nodeKey: 'handoff', kind: 'output', title: 'Hand off approved brief' },
    ],
    edges: [{ fromNodeKey: 'review', toNodeKey: 'handoff', conditionType: 'always', priority: 0 }],
    ...overrides,
  };
}

function fixture() {
  const DB = createSqliteD1();
  DB.exec([
    "CREATE TABLE accounts(id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'active',display_name TEXT,type TEXT DEFAULT 'human')",
    "INSERT INTO accounts(id,status) VALUES ('account_a','active'),('account_b','active')",
    "CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,default_account_id TEXT)",
    "CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT)",
    "INSERT INTO auth_users VALUES ('user_a','active','account_a'),('user_b','active','account_b')",
    "INSERT INTO account_memberships VALUES ('account_a','user_a','owner','active'),('account_b','user_b','owner','active')",
    "CREATE TABLE projects(id TEXT PRIMARY KEY,account_id TEXT NOT NULL REFERENCES accounts(id),name TEXT NOT NULL,status TEXT,description TEXT,updated_at TEXT)",
    "INSERT INTO projects VALUES ('project_a','account_a','Project A','active','', '2026-12-03'),('project_b','account_b','Project B','active','', '2026-12-03')",
    "CREATE TABLE agentsam_capabilities(capability_key TEXT PRIMARY KEY)",
    "CREATE TABLE agentsam_tools(id TEXT PRIMARY KEY)",
    "CREATE TABLE agentsam_workflows (id TEXT PRIMARY KEY, workflow_key TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision > 0), scope_type TEXT NOT NULL CHECK(scope_type IN ('platform','account')), account_id TEXT REFERENCES accounts(id), project_id TEXT REFERENCES projects(id) ON DELETE SET NULL, display_name TEXT NOT NULL CHECK(length(trim(display_name)) > 0), description TEXT, entry_node_key TEXT, lifecycle TEXT NOT NULL CHECK(lifecycle IN ('draft','active','disabled','retired')), input_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(input_schema_json)), output_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(output_schema_json)), metadata_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(metadata_json)), ui_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ui_json)), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()), CHECK((scope_type='platform' AND account_id IS NULL) OR (scope_type='account' AND account_id IS NOT NULL)))",
    "CREATE TABLE agentsam_workflow_nodes (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL REFERENCES agentsam_workflows(id) ON DELETE CASCADE, node_key TEXT NOT NULL CHECK(length(trim(node_key)) > 0), node_kind TEXT NOT NULL CHECK(node_kind IN ('action','agent','branch','approval','parallel','join','output')), title TEXT NOT NULL CHECK(length(trim(title)) > 0), description TEXT, resolution_mode TEXT CHECK(resolution_mode IS NULL OR resolution_mode IN ('routed','pinned')), capability_key TEXT REFERENCES agentsam_capabilities(capability_key) ON DELETE RESTRICT, pinned_tool_id TEXT REFERENCES agentsam_tools(id) ON DELETE RESTRICT, agent_profile_id TEXT, config_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(config_json)), input_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(input_schema_json)), output_schema_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(output_schema_json)), retry_policy_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(retry_policy_json)), timeout_ms INTEGER CHECK(timeout_ms IS NULL OR timeout_ms > 0), ui_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ui_json)), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()), UNIQUE(workflow_id,node_key), CHECK((node_kind='action' AND ((resolution_mode='routed' AND capability_key IS NOT NULL AND pinned_tool_id IS NULL) OR (resolution_mode='pinned' AND pinned_tool_id IS NOT NULL))) OR (node_kind<>'action' AND resolution_mode IS NULL AND capability_key IS NULL AND pinned_tool_id IS NULL)))",
    "CREATE TABLE agentsam_workflow_edges (id TEXT PRIMARY KEY, workflow_id TEXT NOT NULL, from_node_key TEXT NOT NULL, to_node_key TEXT NOT NULL, condition_type TEXT NOT NULL DEFAULT 'always' CHECK(condition_type IN ('always','status','field','branch')), condition_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(condition_json)), priority INTEGER NOT NULL DEFAULT 0, is_fallback INTEGER NOT NULL DEFAULT 0 CHECK(is_fallback IN (0,1)), ui_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(ui_json)), created_at INTEGER NOT NULL DEFAULT (unixepoch()), updated_at INTEGER NOT NULL DEFAULT (unixepoch()), CHECK(from_node_key <> to_node_key), FOREIGN KEY(workflow_id,from_node_key) REFERENCES agentsam_workflow_nodes(workflow_id,node_key) ON DELETE CASCADE, FOREIGN KEY(workflow_id,to_node_key) REFERENCES agentsam_workflow_nodes(workflow_id,node_key) ON DELETE CASCADE, UNIQUE(workflow_id,from_node_key,to_node_key,condition_type,priority))",
    "INSERT INTO agentsam_workflows (id,workflow_key,revision,scope_type,account_id,display_name,lifecycle) VALUES ('wf_bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','platform.sample',1,'platform',NULL,'Platform sample','draft')",
    "INSERT INTO agentsam_workflows (id,workflow_key,revision,scope_type,account_id,display_name,lifecycle) VALUES ('wf_cccccccc-cccc-4ccc-8ccc-cccccccccccc','account.sample',1,'account','account_b','Account B sample','draft')",
  ].join(';'));
  return { DB, close: () => DB.close() };
}

function request(method, body, requestPath = path) {
  return new Request('https://studio.example' + requestPath, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function call(DB, method, body, accountId = 'account_a', requestPath = path) {
  return handleWorkRequest(request(method, body, requestPath), { DB }, accountId === 'account_b' ? 'user_b' : 'user_a');
}

test('workflow drafts are routed through the authenticated Work API', async () => {
  assert.equal(isWorkRequest(path), true);
  assert.equal(isWorkRequest(path + '/other'), false);
  const h = fixture();
  try {
    const denied = await handleWorkRequest(request('GET'), { DB: h.DB }, null, {});
    assert.equal(denied.status, 401);
    const list = await call(h.DB, 'GET');
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), []);
  } finally { h.close(); }
});

test('account drafts create, list, update, and preserve graph IDs with revision checks', async () => {
  const h = fixture();
  try {
    const createdResponse = await call(h.DB, 'PUT', workflow());
    assert.equal(createdResponse.status, 200);
    const created = await createdResponse.json();
    assert.equal(created.revision, 1);
    assert.equal(created.scopeType, 'account');
    assert.equal(created.accountId, 'account_a');
    assert.deepEqual(created.ui, { viewport: { x: 10, y: 20, zoom: 1 } });
    assert.match(created.nodes[0].id, /^wnode_/);
    assert.match(created.edges[0].id, /^wedge_/);
    const stored = await h.DB.prepare('SELECT scope_type, account_id FROM agentsam_workflows WHERE id=?').bind(workflowId).first();
    assert.equal(stored.scope_type, 'account');
    assert.equal(stored.account_id, 'account_a');

    const drafts = await (await call(h.DB, 'GET')).json();
    assert.equal(drafts.length, 1);
    assert.equal(drafts[0].nodes[0].ui.position.y, 60);
    assert.equal(drafts[0].edges[0].conditionType, 'always');

    const updatedResponse = await call(h.DB, 'PUT', { ...created, displayName: 'Client intake revised', metadata: { source: 'test', reviewed: true } });
    assert.equal(updatedResponse.status, 200);
    const updated = await updatedResponse.json();
    assert.equal(updated.revision, 2);
    assert.equal(updated.displayName, 'Client intake revised');
    assert.equal(updated.nodes[0].id, created.nodes[0].id);
    assert.equal(updated.edges[0].id, created.edges[0].id);

    const stale = await call(h.DB, 'PUT', { ...created, displayName: 'Stale overwrite' });
    assert.equal(stale.status, 409);
    const finalDrafts = await (await call(h.DB, 'GET')).json();
    assert.equal(finalDrafts[0].displayName, 'Client intake revised');
  } finally { h.close(); }
});

test('workflow drafts cannot be listed or overwritten across accounts', async () => {
  const h = fixture();
  try {
    const response = await call(h.DB, 'PUT', workflow());
    assert.equal(response.status, 200);
    const saved = await response.json();
    const otherAccount = await call(h.DB, 'GET', undefined, 'account_b');
    assert.equal(otherAccount.status, 200);
    assert.deepEqual((await otherAccount.json()).map((item) => item.displayName), ['Account B sample']);
    const overwrite = await call(h.DB, 'PUT', { ...saved, displayName: 'Cross-account write' }, 'account_b');
    assert.equal(overwrite.status, 409);
    const ownerDrafts = await (await call(h.DB, 'GET')).json();
    assert.equal(ownerDrafts[0].displayName, 'Client intake');
  } finally { h.close(); }
});

test('invalid graph references and database capability constraints are rejected atomically', async () => {
  const h = fixture();
  try {
    const invalidEdge = await call(h.DB, 'PUT', workflow({
      edges: [{ fromNodeKey: 'review', toNodeKey: 'missing', conditionType: 'always' }],
    }));
    assert.equal(invalidEdge.status, 400);
    const invalidAction = await call(h.DB, 'PUT', workflow({
      nodes: [{ nodeKey: 'action', kind: 'action', title: 'Run action', resolutionMode: 'routed', capabilityKey: 'missing.capability' }],
      edges: [], entryNodeKey: 'action',
    }));
    assert.equal(invalidAction.status, 422);
    const row = await h.DB.prepare('SELECT id FROM agentsam_workflows WHERE id=?').bind(workflowId).first();
    assert.equal(row, null);
  } finally { h.close(); }
});

test('unsupported workflow API methods are rejected', async () => {
  const h = fixture();
  try {
    const response = await call(h.DB, 'POST');
    assert.equal(response.status, 405);
  } finally { h.close(); }
});

test('existing short account workflow IDs remain editable', async () => {
  const h = fixture();
  const legacyId = 'wf_a0a3919863c14dcc';
  try {
    await h.DB.prepare(
      "INSERT INTO agentsam_workflows (id,workflow_key,revision,scope_type,account_id,display_name,lifecycle) VALUES (?, ?, 1, 'account', 'account_a', ?, 'draft')",
    ).bind(legacyId, 'my_automation', 'My automation').run();

    const listed = await (await call(h.DB, 'GET')).json();
    const draft = listed.find((item) => item.id === legacyId);
    assert.ok(draft);
    assert.equal(draft.displayName, 'My automation');

    const saved = await call(h.DB, 'PUT', { ...draft, displayName: 'My automation updated' });
    assert.equal(saved.status, 200);
    const updated = await saved.json();
    assert.equal(updated.id, legacyId);
    assert.equal(updated.revision, 2);
    assert.equal(updated.displayName, 'My automation updated');
  } finally { h.close(); }
});

test('a concurrent winner cannot be overwritten by stale child-row writes', async () => {
  const h = fixture();
  try {
    const created = await (await call(h.DB, 'PUT', workflow())).json();
    const stale = {
      ...created,
      nodes: created.nodes.map((node) => node.nodeKey === 'review' ? { ...node, title: 'Stale node overwrite' } : node),
    };
    const racingDb = {
      prepare: h.DB.prepare.bind(h.DB),
      batch: async (statements) => {
        await h.DB.prepare('UPDATE agentsam_workflows SET revision=2, ui_json=? WHERE id=?')
          .bind(JSON.stringify({ viewport: { x: 99, y: 99, zoom: 1 }, __write_token: 'another-writer' }), workflowId)
          .run();
        return h.DB.batch(statements);
      },
    };

    const response = await handleWorkRequest(request('PUT', stale), { DB: racingDb }, 'user_a');
    assert.equal(response.status, 409);
    const node = await h.DB.prepare("SELECT title FROM agentsam_workflow_nodes WHERE workflow_id=? AND node_key='review'").bind(workflowId).first();
    assert.equal(node.title, 'Review brief');
    const header = await h.DB.prepare('SELECT revision FROM agentsam_workflows WHERE id=?').bind(workflowId).first();
    assert.equal(header.revision, 2);
  } finally { h.close(); }
});


test('workflow definitions are attached to a verified project in the owning account', async () => {
  const h = fixture();
  try {
    const createdResponse = await call(h.DB, 'PUT', workflow({ projectId: 'project_a' }));
    assert.equal(createdResponse.status, 200);
    const created = await createdResponse.json();
    assert.equal(created.projectId, 'project_a');

    const projectList = await call(h.DB, 'GET', undefined, 'account_a', `${path}?lifecycle=all&project_id=project_a`);
    assert.equal(projectList.status, 200);
    const items = await projectList.json();
    assert.deepEqual(items.map((item) => item.id), [workflowId]);
    assert.equal(items[0].projectId, 'project_a');

    const otherProject = await call(h.DB, 'GET', undefined, 'account_a', `${path}?lifecycle=all&project_id=project_b`);
    assert.equal(otherProject.status, 404);
    const otherAccount = await call(h.DB, 'GET', undefined, 'account_b', `${path}?lifecycle=all&project_id=project_a`);
    assert.equal(otherAccount.status, 404);

    const detached = await call(h.DB, 'PUT', { ...created, projectId: null, displayName: 'Account workflow' });
    assert.equal(detached.status, 200);
    assert.equal((await detached.json()).projectId, null);
  } finally { h.close(); }
});
