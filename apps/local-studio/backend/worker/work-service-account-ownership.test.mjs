import assert from 'node:assert/strict';
import test from 'node:test';
import { createSqliteD1 } from './work-sqlite-d1.js';
import { handleWorkRequest } from './work-service.js';

function setup() {
  const db = createSqliteD1(':memory:');
  db.exec(`
    CREATE TABLE accounts(id TEXT PRIMARY KEY,display_name TEXT,type TEXT,status TEXT);
    CREATE TABLE auth_users(id TEXT PRIMARY KEY,status TEXT,default_account_id TEXT);
    CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);
    INSERT INTO accounts VALUES ('account-a','Account A','business','active'),('account-b','Account B','business','active');
    INSERT INTO auth_users VALUES ('sam-user','active','account-a'),('other-user','active',NULL);
    INSERT INTO account_memberships VALUES
      ('account-a','sam-user','owner','active'),
      ('account-b','sam-user','owner','active');
  `);
  return db;
}

async function call(db, actorId, path, method='GET', body, accountId) {
  const headers = { 'content-type': 'application/json' };
  if (accountId) headers['x-agentsam-account'] = accountId;
  return handleWorkRequest(new Request('https://local.test' + path, {
    method, headers, body: body ? JSON.stringify(body) : undefined,
  }), { DB: db }, actorId);
}

test('Work project CRUD is scoped by verified account membership and account_id', async () => {
  const db = setup();
  try {
    const created = await call(db, 'sam-user', '/api/projects', 'POST', { name: 'Account A project' }, 'account-a');
    assert.equal(created.status, 201);
    const project = (await created.json()).project;
    assert.equal(project.accountId, 'account-a');

    const own = await call(db, 'sam-user', '/api/projects', 'GET', undefined, 'account-a');
    assert.deepEqual((await own.json()).projects.map(item => item.id), [project.id]);
    const other = await call(db, 'sam-user', '/api/projects', 'GET', undefined, 'account-b');
    assert.deepEqual((await other.json()).projects, []);

    const denied = await call(db, 'other-user', '/api/projects');
    assert.equal(denied.status, 403);

    await db.prepare('UPDATE auth_users SET default_account_id=NULL WHERE id=?').bind('sam-user').run();
    const ambiguous = await call(db, 'sam-user', '/api/projects');
    assert.equal(ambiguous.status, 409);
    assert.equal((await ambiguous.json()).error, 'account_required');
  } finally {
    db.close();
  }
});

test('Canvas requests resolve active account membership and use account ownership instead of creator user_id', async () => {
  const { canvasStorageFixture } = await import('./test/canvas-storage-fixture.mjs');
  const { blankCanvasDocument } = await import('./work-canvas.js');
  const h = canvasStorageFixture();
  try {
    h.DB.exec(
      "ALTER TABLE auth_users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';\n" +
      "CREATE TABLE accounts(id TEXT PRIMARY KEY,display_name TEXT,type TEXT,status TEXT);\n" +
      "CREATE TABLE account_memberships(account_id TEXT,user_id TEXT,role TEXT,status TEXT);\n" +
      "INSERT INTO accounts VALUES ('account_a','Account A','business','active'),('account_b','Account B','business','active');\n" +
      "INSERT INTO account_memberships VALUES ('account_a','owner_a','owner','active'),('account_b','owner_b','owner','active'),('account_a','owner_b','editor','active');\n" +
      "INSERT INTO auth_users(id,default_account_id,status) VALUES ('viewer_user','account_a','active');\n" +
      "INSERT INTO account_memberships VALUES ('account_a','viewer_user','viewer','active');"
    );

    const canvasId = 'canvas_shared-account-12345678';
    const send = async (actorId, path, method='GET', body, accountId, extraHeaders={}) => {
      const headers = { ...extraHeaders };
      if (body !== undefined) headers['content-type'] = 'application/json';
      if (accountId) headers['x-agentsam-account'] = accountId;
      return handleWorkRequest(new Request('https://local.test' + path, {
        method, headers, body: body === undefined ? undefined : JSON.stringify(body),
      }), h.env, actorId);
    };

    const created = await send('owner_a','/api/work/canvases','POST',{
      id:canvasId,document:blankCanvasDocument(),
    },'account_a');
    assert.equal(created.status,201);

    const shared = await send('owner_b','/api/work/canvases/'+canvasId);
    assert.equal(shared.status,404,'the member default account does not expose another account');
    const selected = await send('owner_b','/api/work/canvases/'+canvasId,'GET',undefined,'account_a');
    assert.equal(selected.status,200,'an active editor can open a document owned by the selected account');

    const viewer = await send('viewer_user','/api/work/canvases/'+canvasId);
    assert.equal(viewer.status,200,'a viewer can read account documents');
    const viewerWrite = await send('viewer_user','/api/work/canvases/'+canvasId,'PUT',{
      document:{...blankCanvasDocument(),name:'Forbidden viewer edit'},
    },'account_a',{'if-match':'*'});
    assert.equal(viewerWrite.status,403,'a viewer cannot mutate account documents');

    const stored = await h.DB.prepare('SELECT user_id,account_id FROM agentsam_artifacts WHERE id=?').bind(canvasId).first();
    assert.equal(stored.user_id,'owner_a');
    assert.equal(stored.account_id,'account_a');
  } finally {
    h.close();
  }
});
