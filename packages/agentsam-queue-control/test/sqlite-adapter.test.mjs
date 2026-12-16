import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createLocalSqliteDatabase } from '../../../src/local/sqlite.js';
import { applyRuntimeMigrations } from '../../../src/local/migrations.js';
import {
  SqliteQueueAdapter,
  QueueControl,
  buildQueueTopology,
  createJobEnvelope,
} from '../src/index.js';

async function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-queue-sqlite-'));
  const db = await createLocalSqliteDatabase(path.join(dir, 'agentsam.sqlite'));
  await applyRuntimeMigrations(db);
  return { dir, db, close: () => db.close() };
}

test('SQLite adapter persists delayed work and leases due jobs without polling models', async (t) => {
  const fx = await fixture();
  t.after(fx.close);
  const topology = buildQueueTopology({ namespace: 'test', environment: 'local' });
  const adapter = new SqliteQueueAdapter({ database: fx.db, leaseOwner: 'worker-a', leaseTtlSeconds: 30 });
  const control = new QueueControl({ adapter, topology });

  const enqueued = await control.enqueue(
    { kind: 'repository.index', account_id: 'acct_1' },
    {
      account_id: 'acct_1',
      id: 'job_delayed',
      available_at: 120,
      created_at: 100,
      idempotency_key: 'idx:repo:a',
    },
  );
  const queue = enqueued.plan.physical_queue;

  assert.equal(await adapter.depth(queue), 1);
  assert.deepEqual(await adapter.pull(queue, 1, { now: 119 }), []);

  const first = await adapter.pull(queue, 1, { now: 120, owner: 'worker-a', ttl_seconds: 30 });
  assert.equal(first.length, 1);
  assert.equal(first[0].status, 'claimed');
  assert.equal(first[0].lease_owner, 'worker-a');
  assert.equal(first[0].lease_expires_at, 150);
  assert.equal(first[0].lease_generation, 1);

  assert.deepEqual(await adapter.pull(queue, 1, { now: 149, owner: 'worker-b' }), []);

  const reclaimed = await adapter.pull(queue, 1, { now: 150, owner: 'worker-b', ttl_seconds: 20 });
  assert.equal(reclaimed.length, 1);
  assert.equal(reclaimed[0].lease_owner, 'worker-b');
  assert.equal(reclaimed[0].lease_generation, 2);

  const ack = await adapter.ack(reclaimed[0], { status: 'completed', result: { indexed: 3 }, now: 151 });
  assert.equal(ack.updated, 1);
  assert.equal(await adapter.depth(queue), 0);
  assert.equal((await adapter.get('job_delayed')).status, 'completed');
});

test('SQLite adapter deduplicates stable idempotency keys across repeated enqueue attempts', async (t) => {
  const fx = await fixture();
  t.after(fx.close);
  const adapter = new SqliteQueueAdapter({ database: fx.db });
  const queue = 'agentsam-local-jobs';

  const first = createJobEnvelope({
    id: 'job_a',
    account_id: 'acct_1',
    kind: 'deployment.poll',
    idempotency_key: 'deploy:123',
    created_at: 10,
  });
  const duplicate = createJobEnvelope({
    id: 'job_b',
    account_id: 'acct_1',
    kind: 'deployment.poll',
    idempotency_key: 'deploy:123',
    created_at: 11,
  });

  assert.equal((await adapter.publish(queue, first)).accepted, 1);
  const second = await adapter.publish(queue, duplicate);
  assert.equal(second.accepted, 0);
  assert.equal(second.deduplicated, true);
  assert.equal(second.existing_job_id, 'job_a');
  assert.equal(await adapter.depth(queue), 1);
});

test('SQLite adapter can lease one logical queue and persist bounded retry attempts', async (t) => {
  const fx = await fixture();
  t.after(fx.close);
  const topology = buildQueueTopology({ namespace: 'test', environment: 'local' });
  const adapter = new SqliteQueueAdapter({ database: fx.db, leaseOwner: 'webhook-worker' });
  const control = new QueueControl({ adapter, topology });

  const mail = await control.enqueue(
    { kind: 'communications.email.send', account_id: 'acct_1' },
    { account_id: 'acct_1', id: 'job_mail', idempotency_key: 'mail:1', created_at: 100 },
  );
  const webhook = await control.enqueue(
    { kind: 'webhook.delivery', account_id: 'acct_1' },
    { account_id: 'acct_1', id: 'job_webhook', idempotency_key: 'webhook:1', created_at: 100 },
  );
  assert.equal(mail.plan.logical_queue, 'jobs');
  assert.equal(webhook.plan.logical_queue, 'webhooks');

  const physical = webhook.plan.physical_queue;
  const claimed = await adapter.pull(physical, 10, {
    now: 101, logical_queue: 'webhooks', owner: 'webhook-worker',
  });
  assert.deepEqual(claimed.map(job => job.id), ['job_webhook']);

  const retried = await adapter.retry(claimed[0], {
    attempt: 1,
    available_at: 200,
    error: Object.assign(new Error('receiver_unavailable'), { code: 'receiver_unavailable' }),
    now: 150,
  });
  assert.equal(retried.updated, 1);
  assert.equal(retried.attempt, 1);

  const stored = await adapter.get('job_webhook');
  assert.equal(stored.status, 'retry_scheduled');
  assert.equal(stored.attempt, 1);
  assert.equal(stored.available_at, 200);
  assert.equal(stored.metadata.last_error, 'receiver_unavailable');

  assert.deepEqual(await adapter.pull(physical, 10, {
    now: 199, logical_queue: 'webhooks', owner: 'webhook-worker',
  }), []);
  const due = await adapter.pull(physical, 10, {
    now: 200, logical_queue: 'webhooks', owner: 'webhook-worker',
  });
  assert.deepEqual(due.map(job => job.id), ['job_webhook']);
  assert.equal(await adapter.depth(physical), 2);
});
