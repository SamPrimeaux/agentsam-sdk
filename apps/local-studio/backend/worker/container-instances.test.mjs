import test from 'node:test';
import assert from 'node:assert/strict';
import { containerInstanceStatus, reconcileContainerInstances } from './container-instances.js';

function fakeDb({ hostByConnection = {}, indexed = [] } = {}) {
  const statements = [];
  const db = {
    prepare(sql) {
      let params = [];
      const statement = {
        bind(...values) { params = values; return statement; },
        async run() { statements.push({ sql, params }); return { meta: { changes: 1 } }; },
        async first() {
          statements.push({ sql, params });
          if (sql.includes('FROM terminal_connections')) {
            const [connectionId, accountId] = params;
            const row = hostByConnection[connectionId];
            return row && row.account_id === accountId ? { instance_id: row.instance_id } : null;
          }
          return null;
        },
        async all() { statements.push({ sql, params }); return { results: indexed }; },
      };
      return statement;
    },
  };
  return { db, statements };
}

const mine = { id: 'conn_mine', account_id: 'au_one', instance_id: 'tinst_host' };
const running = { id: 'agentsam-dev', provider: 'apple_container', state: 'running', image: 'node:22-bookworm', platform: 'linux/arm64', cpus: 2, memoryBytes: 4294967296, managed: false };

test('container states map onto terminal_instances statuses', () => {
  assert.equal(containerInstanceStatus('running'), 'ready');
  assert.equal(containerInstanceStatus('stopped'), 'stopped');
  assert.equal(containerInstanceStatus('weird'), 'offline');
});

test('list indexes a container for the account and ties it to the host machine', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine } });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list',
    result: { containers: [running], providers: { apple_container: { ready: true } } },
  });
  const insert = statements.find((s) => s.sql.startsWith('INSERT INTO terminal_instances'));
  assert.ok(insert);
  assert.equal(insert.params[1], 'au_one');
  assert.match(insert.sql, /'local', 'container'/);
  assert.equal(insert.params[3], 'apple_container');
  assert.equal(JSON.parse(insert.params[10]).host_instance_id, 'tinst_host');
});

test('an account cannot index containers through another account\'s connection', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine } });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_two', connection: { id: 'conn_mine' }, operation: 'container.list',
    result: { containers: [running], providers: { apple_container: { ready: true } } },
  });
  assert.equal(statements.some((s) => s.sql.startsWith('INSERT') || s.sql.startsWith('UPDATE')), false);
});

test('every statement the index issues is scoped by account_id', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine }, indexed: [{ provider_resource_id: 'gone', provider_product: 'apple_container' }] });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list',
    result: { containers: [running], providers: { apple_container: { ready: true } } },
  });
  for (const s of statements.filter((x) => /terminal_instances/.test(x.sql))) {
    assert.match(s.sql, /account_id/, s.sql);
    assert.ok(s.params.includes('au_one'));
  }
  const offline = statements.find((s) => s.sql.startsWith('UPDATE terminal_instances SET status') && s.params[0] === 'offline');
  assert.ok(offline, 'vanished container is marked offline');
});

test('an unreachable substrate never marks its containers gone', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine }, indexed: [{ provider_resource_id: 'x', provider_product: 'docker' }] });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list',
    result: { containers: [], providers: { docker: { ready: false } } },
  });
  assert.equal(statements.some((s) => s.sql.startsWith('UPDATE')), false);
});

test('stop, start and delete touch only the row on this host for this account', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine } });
  const base = { accountId: 'au_one', connection: { id: 'conn_mine' }, input: { id: 'agentsam-dev', provider: 'apple_container' } };
  await reconcileContainerInstances({ DB: db }, { ...base, operation: 'container.stop' });
  await reconcileContainerInstances({ DB: db }, { ...base, operation: 'container.delete' });
  await reconcileContainerInstances({ DB: db }, { ...base, operation: 'container.start', input: { scope: 'provider' } });
  const stop = statements.find((s) => s.sql.startsWith('UPDATE') && s.params[0] === 'stopped');
  assert.deepEqual(stop.params.slice(3), ['au_one', 'agentsam-dev', 'tinst_host', 'apple_container']);
  const del = statements.find((s) => s.sql.startsWith('DELETE'));
  assert.deepEqual(del.params, ['au_one', 'agentsam-dev', 'tinst_host', 'apple_container']);
  assert.equal(statements.filter((s) => s.sql.startsWith('UPDATE')).length, 1, 'provider-scope start writes nothing');
});

test('a failing index write never throws into the operation', async () => {
  const db = { prepare() { throw new Error('d1 down'); } };
  await reconcileContainerInstances({ DB: db }, { accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list', result: { containers: [] } });
});

test('daemon-shaped create/connect results unwrap and index the container', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine } });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.create',
    input: { provider: 'docker', image: 'node:22', confirm: true },
    result: { container: { id: 'abc123', provider: 'docker', state: 'running', image: 'node:22' }, connection_id: 'conn_mine' },
  });
  const insert = statements.find((s) => s.sql.startsWith('INSERT INTO terminal_instances'));
  assert.ok(insert);
  assert.equal(insert.params[3], 'docker');
  assert.equal(insert.params[5], 'abc123');
});

test('daemon provider status array marks unreported containers offline only for ready substrates', async () => {
  const { db, statements } = fakeDb({
    hostByConnection: { conn_mine: mine },
    indexed: [
      { provider_resource_id: 'gone-docker', provider_product: 'docker' },
      { provider_resource_id: 'kept-apple', provider_product: 'apple_container' },
    ],
  });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list',
    result: {
      containers: [],
      providers: [
        { provider: 'docker', ready: true, state: 'ready' },
        { provider: 'apple_container', ready: false, state: 'unsupported_host' },
      ],
    },
  });
  const offline = statements.filter((s) => s.sql.startsWith('UPDATE terminal_instances SET status'));
  assert.equal(offline.length, 1);
  assert.equal(offline[0].params[3], 'gone-docker');
});

test('daemon envelope and same-name containers retain separate provider identities', async () => {
  const { db, statements } = fakeDb({
    hostByConnection: { conn_mine: mine },
    indexed: [
      { provider_resource_id: running.id, provider_product: 'docker' },
      { provider_resource_id: running.id, provider_product: 'apple_container' },
    ],
  });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list',
    result: { ok: true, operation: 'container.list', result: {
      containers: [running],
      providers: [{ provider: 'docker', ready: true }, { provider: 'apple_container', ready: true }],
    } },
  });
  const lookup = statements.find((s) => s.sql.startsWith('SELECT id FROM terminal_instances'));
  assert.deepEqual(lookup.params, ['au_one', running.id, 'tinst_host', 'apple_container']);
  const offline = statements.filter((s) => s.sql.startsWith('UPDATE terminal_instances SET status'));
  assert.equal(offline.length, 1);
  assert.equal(offline[0].params.at(-1), 'docker');
});

test('mutations use the returned provider, never a provider-ambiguous resource ID', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine } });
  const base = { accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.delete', input: { id: running.id } };
  await reconcileContainerInstances({ DB: db }, base);
  assert.equal(statements.filter((s) => s.sql.startsWith('DELETE')).length, 0);
  await reconcileContainerInstances({ DB: db }, { ...base, result: { deleted: true, id: running.id, provider: 'docker' } });
  const deleted = statements.find((s) => s.sql.startsWith('DELETE'));
  assert.deepEqual(deleted.params, ['au_one', running.id, 'tinst_host', 'docker']);
});

test('browser-reported inventory does not assert executable capability', async () => {
  const { db, statements } = fakeDb({ hostByConnection: { conn_mine: mine } });
  await reconcileContainerInstances({ DB: db }, {
    accountId: 'au_one', connection: { id: 'conn_mine' }, operation: 'container.list',
    evidenceOnly: true, result: { containers: [running] },
  });
  const insert = statements.find((s) => s.sql.startsWith('INSERT INTO terminal_instances'));
  assert.equal(JSON.parse(insert.params[8]).exec, false);
  assert.equal(JSON.parse(insert.params[10]).exec_available, false);
});
