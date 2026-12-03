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
