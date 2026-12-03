import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { getAccountProject, listAccountProjects } from './workflow-project-access.js';

test('workflow project reads are account-owned, never legacy user/tenant fallbacks', async () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(`CREATE TABLE projects (
      id TEXT PRIMARY KEY, account_id TEXT, owner_user_id TEXT, tenant_id TEXT,
      name TEXT, status TEXT, description TEXT, updated_at TEXT
    );
    INSERT INTO projects VALUES
      ('personal-a','account-a','sam-user','tenant-sam','Personal A','development','A','2026-12-01'),
      ('customer-b','account-b','sam-user','tenant-sam','Customer B','production','B','2026-12-02'),
      ('ambiguous','', 'sam-user','tenant-sam','Unowned','discovery','C','2026-12-03');`);
    const adapter = {
      prepare(sql) {
        const statement = db.prepare(sql);
        return {
          bind(...args) {
            return {
              all: async () => ({ results: statement.all(...args) }),
              first: async () => statement.get(...args) || null,
            };
          },
        };
      },
    };

    assert.deepEqual((await listAccountProjects(adapter, 'account-a')).map(row => row.id), ['personal-a']);
    assert.deepEqual((await listAccountProjects(adapter, 'account-b')).map(row => row.id), ['customer-b']);
    assert.deepEqual(await listAccountProjects(adapter, 'sam-user'), []);
    assert.equal(await getAccountProject(adapter, 'account-a', 'customer-b'), null);
    assert.equal(await getAccountProject(adapter, 'account-a', 'ambiguous'), null);
    assert.equal((await getAccountProject(adapter, 'account-b', 'customer-b')).id, 'customer-b');
  } finally {
    db.close();
  }
});
