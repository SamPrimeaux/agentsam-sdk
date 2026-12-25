import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createNotifyEvents, NOTIFY_EVENT_TYPES } from './studio-notify-events.js';

const MIGRATION = readFileSync(
  new URL('../../../../migrations/runtime/0010_agentsam_notifications.sql', import.meta.url),
  'utf8',
);

function database() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(MIGRATION);
  const env = {
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        let values = [];
        const bound = {
          bind(...items) { values = items; return bound; },
          all: async () => ({ results: statement.all(...values) }),
          first: async () => statement.get(...values) || null,
          run: async () => ({ meta: { changes: statement.run(...values).changes } }),
        };
        return bound;
      },
    },
  };
  return { sqlite, env };
}

const prefs = (overrides = {}) => ({
  channels: { email: true, push: true, imessage: false, in_app: true, ...overrides.channels },
  events: overrides.events ?? null,
});

function harness({ prefsValue = prefs(), pushImpl = null } = {}) {
  const { sqlite, env } = database();
  const calls = [];
  const send = pushImpl || (async (args) => {
    calls.push(args);
    return { ok: true, outboxId: `nox_test_${calls.length}`, delivered: 1, failed: 0 };
  });
  const push = { send };
  const events = createNotifyEvents({ db: env.DB, push, loadPrefs: async () => prefsValue });
  return { sqlite, env, events, calls };
}

const base = { accountId: 'account-a', userId: 'user-1', title: 'Done', body: 'All finished' };

test('event catalog covers the four logical events, all account-scoped', () => {
  assert.deepEqual(Object.keys(NOTIFY_EVENT_TYPES).sort(), ['agent_done', 'approval_needed', 'build_done', 'task_failed']);
});

test('agent_done fans out to inbox and push with a same-origin destination', async () => {
  const { sqlite, events, calls } = harness();
  try {
    const out = await events.emit({ ...base, type: 'agent_done', destination: '/agentsam/runs/1' });
    assert.equal(out.ok, true);
    assert.deepEqual(out.delivered.sort(), ['in_app', 'push']);
    assert.equal(out.deduped, false);
    const row = sqlite.prepare('SELECT recipient_id, channel, subject, priority, data FROM notifications').get();
    assert.equal(row.recipient_id, 'user-1');
    assert.equal(row.channel, 'in_app');
    assert.equal(row.priority, 'normal');
    assert.equal(JSON.parse(row.data).destination, '/agentsam/runs/1');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].context.accountId, 'account-a');
    assert.equal(calls[0].url, '/agentsam/runs/1');
  } finally { sqlite.close(); }
});

test('repeat emit with the same dedup key is a no-op on both channels', async () => {
  const { sqlite, events, calls } = harness();
  try {
    const first = await events.emit({ ...base, type: 'task_failed', dedupKey: 'run-9' });
    const second = await events.emit({ ...base, type: 'task_failed', dedupKey: 'run-9' });
    assert.equal(first.deduped, false);
    assert.equal(second.deduped, true);
    assert.deepEqual(second.delivered, []);
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 1);
    assert.equal(calls.length, 1);
  } finally { sqlite.close(); }
});

test('explicit dedup keys isolate different events', async () => {
  const { sqlite, events } = harness();
  try {
    await events.emit({ ...base, type: 'agent_done', dedupKey: 'run-9' });
    await events.emit({ ...base, type: 'build_done', dedupKey: 'run-9' });
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 2);
  } finally { sqlite.close(); }
});

test('all channels off writes nothing but still succeeds', async () => {
  const { sqlite, events, calls } = harness({
    prefsValue: prefs({ channels: { email: false, push: false, imessage: false, in_app: false } }),
  });
  try {
    const out = await events.emit({ ...base, type: 'agent_done' });
    assert.equal(out.ok, true);
    assert.equal(out.skipped, 'channels_off');
    assert.equal(sqlite.prepare('SELECT COUNT(*) AS n FROM notifications').get().n, 0);
    assert.equal(calls.length, 0);
  } finally { sqlite.close(); }
});

test('disabled settings event suppresses push but keeps the inbox', async () => {
  const { sqlite, events, calls } = harness({
    prefsValue: prefs({ events: [{ id: 'notify-release', enabled: false }] }),
  });
  try {
    const out = await events.emit({ ...base, type: 'build_done' });
    assert.deepEqual(out.delivered, ['in_app']);
    assert.equal(calls.length, 0);
  } finally { sqlite.close(); }
});

test('push refusal degrades to inbox instead of failing the event', async () => {
  const { sqlite, events } = harness({ pushImpl: async () => { throw new Error('push_not_authorized'); } });
  try {
    const out = await events.emit({ ...base, type: 'approval_needed' });
    assert.equal(out.ok, true);
    assert.deepEqual(out.delivered, ['in_app']);
    assert.equal(sqlite.prepare('SELECT priority FROM notifications').get().priority, 'high');
  } finally { sqlite.close(); }
});

test('off-site destinations fall back to the app root', async () => {
  const { sqlite, events, calls } = harness();
  try {
    await events.emit({ ...base, type: 'agent_done', destination: 'https://evil.test/x' });
    assert.equal(JSON.parse(sqlite.prepare('SELECT data FROM notifications').get().data).destination, '/');
    assert.equal(calls[0].url, '/');
  } finally { sqlite.close(); }
});

test('unknown types and missing identity are rejected', async () => {
  const { events } = harness();
  await assert.rejects(() => events.emit({ ...base, type: 'nope' }), /unknown_event_type/);
  await assert.rejects(() => events.emit({ ...base, type: 'agent_done', accountId: '' }), /authenticated_account_required/);
  await assert.rejects(() => events.emit({ ...base, type: 'agent_done', body: '  ' }), /message_required/);
});

test('email and imessage channels fan out when turned on, with dedup', async () => {
  const { sqlite, env } = database();
  try {
    const sent = [];
    const events = createNotifyEvents({
      db: env.DB,
      push: { send: async () => ({ ok: true, delivered: 1 }) },
      email: { send: async (a) => { sent.push(['email', a]); return { ok: true, outboxId: 'nox_email' }; } },
      imessage: { send: async (a) => { sent.push(['imessage', a]); return { ok: true, outboxId: 'nox_im' }; } },
      loadPrefs: async () => prefs({ channels: { email: true, push: true, imessage: true, in_app: true } }),
    });
    const out = await events.emit({ ...base, type: 'approval_needed', dedupKey: 'appr-1' });
    assert.deepEqual(out.delivered.sort(), ['email', 'imessage', 'in_app', 'push']);
    assert.equal(sent.length, 2);
    assert.equal(sent[0][1].purpose, 'notify.approval_needed');
    assert.match(sent[1][1].text, /Done/);
  } finally { sqlite.close(); }
});

test('email provider refusal is a recorded skip with a connect reason, not a failure', async () => {
  const { sqlite, env } = database();
  try {
    const events = createNotifyEvents({
      db: env.DB,
      push: { send: async () => ({ ok: true, delivered: 1 }) },
      email: { send: async () => { throw Object.assign(new Error('resend_not_connected'), { code: 'resend_not_connected' }); } },
      loadPrefs: async () => prefs({ channels: { email: true, push: false, imessage: false, in_app: true } }),
    });
    const out = await events.emit({ ...base, type: 'agent_done' });
    assert.equal(out.ok, true);
    assert.deepEqual(out.delivered, ['in_app']);
    assert.equal(out.channels.email.reason, 'resend_not_connected');
  } finally { sqlite.close(); }
});

test('missing userId resolves the account owner for the inbox', async () => {
  const { sqlite, env } = database();
  try {
    const events = createNotifyEvents({
      db: env.DB,
      push: { send: async () => ({ ok: true, delivered: 1 }) },
      loadPrefs: async () => prefs(),
      resolveUserId: async () => 'owner-1',
    });
    const out = await events.emit({ accountId: 'account-a', type: 'agent_done', body: 'done' });
    assert.equal(out.inbox, true);
    assert.equal(sqlite.prepare('SELECT recipient_id FROM notifications').get().recipient_id, 'owner-1');
  } finally { sqlite.close(); }
});

test('push delivery profile follows the event: approvals are urgent, sticky and short-lived; completions are normal', async () => {
  const { sqlite, events, calls } = harness();
  try {
    await events.emit({ ...base, type: 'approval_needed', dedupKey: 'run-7' });
    await events.emit({ ...base, type: 'agent_done', dedupKey: 'run-7' });
    await events.emit({ ...base, type: 'task_failed', dedupKey: 'run-8' });
    const [approval, done, failed] = calls;
    assert.deepEqual({ urgency: approval.urgency, ttl: approval.ttl, sticky: approval.sticky }, { urgency: 'high', ttl: 3600, sticky: true });
    assert.deepEqual({ urgency: done.urgency, ttl: done.ttl, sticky: done.sticky }, { urgency: 'normal', ttl: 14400, sticky: undefined });
    assert.deepEqual({ urgency: failed.urgency, ttl: failed.ttl, sticky: failed.sticky }, { urgency: 'high', ttl: 3600, sticky: undefined });
    assert.equal(approval.tag, 'approval_needed:run-7');
    assert.notEqual(approval.tag, done.tag, 'different events on one run are different notifications');
  } finally { sqlite.close(); }
});

test('only keyed events carry a tag, so unrelated unkeyed events never replace each other', async () => {
  const { sqlite, events, calls } = harness();
  try {
    await events.emit({ ...base, type: 'agent_done' });
    await events.emit({ ...base, type: 'agent_done' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].tag, undefined);
    assert.equal(calls[1].tag, undefined);
  } finally { sqlite.close(); }
});
