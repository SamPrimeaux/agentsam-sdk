import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  createNotificationOutboxStore, createImessageChannel, createImessagePump,
  createDaemonClient, DaemonError, parseApprovalReply, normalizeHandle,
} from '../src/index.js';

// Real migration, real SQL: the channel must work on the existing table.
function harness() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../../../migrations/runtime/0010_agentsam_notifications.sql', import.meta.url), 'utf8'));
  const db = {
    prepare(sql) {
      return { bind(...args) {
        const st = sqlite.prepare(sql);
        return {
          run: () => ({ meta: { changes: st.run(...args).changes } }),
          first: () => st.get(...args) || null,
          all: () => ({ results: st.all(...args) }),
        };
      } };
    },
  };
  return { db, sqlite, outbox: createNotificationOutboxStore(db) };
}

const ctx = { accountId: 'acct-1', actorId: 'actor-1' };
const ME = '+13375550100';

function setup({ now = () => 1_000_000, decisions = [], applyFails = false } = {}) {
  const h = harness();
  let t = 0;
  const channel = createImessageChannel({
    outbox: h.outbox,
    authorize: ({ context }) => context.accountId === 'acct-1',
    resolveHandle: ({ requested }) => requested || ME,
    applyDecision: async d => { if (applyFails) throw new Error('boom'); decisions.push(d); },
    newToken: () => (++t).toString(16).padStart(8, '0'),
    now,
  });
  return { ...h, channel, decisions };
}

test('send writes an imessage outbox row for the verified account only', async () => {
  const { channel, sqlite } = setup();
  const out = await channel.send({ context: ctx, text: 'build finished' });
  assert.equal(out.to, ME);
  const row = sqlite.prepare('SELECT account_id, channel, to_address, body_text, status, event_type FROM notification_outbox WHERE id = ?').get(out.outboxId);
  assert.deepEqual({ ...row }, { account_id: 'acct-1', channel: 'imessage', to_address: ME, body_text: 'build finished', status: 'pending', event_type: 'imessage.send' });
  await assert.rejects(channel.send({ context: { accountId: 'someone-else' }, text: 'x' }), /imessage_not_authorized/);
  await assert.rejects(channel.send({ context: ctx, text: '   ' }), /text_required/);
});

test('requestApproval stores a token and instructions in the existing outbox payload', async () => {
  const { channel, sqlite } = setup();
  const out = await channel.requestApproval({ context: ctx, text: 'Run deploy?', approvalQueueId: 'apq_1' });
  assert.match(out.token, /^[0-9a-f]{8}$/);
  const row = sqlite.prepare('SELECT body_text, payload_json, event_type FROM notification_outbox WHERE id = ?').get(out.outboxId);
  assert.match(row.body_text, new RegExp(`approve ${out.token}`));
  const payload = JSON.parse(row.payload_json);
  assert.equal(payload.approval_queue_id, 'apq_1');
  assert.equal(row.event_type, 'approval.request');
  assert.deepEqual(await channel.approvalStatus({ context: ctx, token: out.token }),
    { ok: true, found: true, status: 'pending', delivery: 'pending', approvalQueueId: 'apq_1' });
});

test('parseApprovalReply is strict about the token', () => {
  assert.deepEqual(parseApprovalReply('approve 0000000a'), { decision: 'approved', token: '0000000a' });
  assert.deepEqual(parseApprovalReply(' No 0000000A '), { decision: 'denied', token: '0000000a' });
  for (const bad of ['approve', 'yes', 'approve 123', 'approve zzzzzzzz', 'please approve 0000000a now', '']) {
    assert.equal(parseApprovalReply(bad), null, bad);
  }
  assert.equal(normalizeHandle('+1 (337) 555-0100'), '+13375550100');
  assert.equal(normalizeHandle('Me@Example.COM'), 'me@example.com');
});

test('only the intended handle can answer, once, before expiry', async () => {
  const decisions = [];
  let clock = 1_000_000;
  const { channel } = setup({ now: () => clock, decisions });
  const ask = await channel.requestApproval({ context: ctx, text: 'Run deploy?', approvalQueueId: 'apq_9', ttlSec: 120 });
  const reply = (handle, text) => channel.handleInbound({ accountId: 'acct-1', messages: [{ rowId: 5, handle, text }] });

  assert.equal((await reply('+19995550000', `approve ${ask.token}`))[0].outcome, 'handle_mismatch');
  assert.equal((await reply(ME, 'approve ffffffff'))[0].outcome, 'unknown_token');
  assert.equal(decisions.length, 0, 'strangers and wrong tokens decide nothing');
  assert.deepEqual(await reply(ME, 'hello there'), [], 'non-replies are ignored');

  assert.equal((await reply('+1 (337) 555-0100', `approve ${ask.token}`))[0].outcome, 'approved');
  assert.deepEqual(decisions, [{ accountId: 'acct-1', approvalQueueId: 'apq_9', decision: 'approved', token: ask.token, via: 'imessage' }]);
  assert.equal((await reply(ME, `no ${ask.token}`))[0].outcome, 'already_decided');
  assert.equal(decisions.length, 1, 'a second reply never re-decides');
  assert.equal((await channel.approvalStatus({ context: ctx, token: ask.token })).status, 'approved');

  const late = await channel.requestApproval({ context: ctx, text: 'Another?', ttlSec: 60 });
  clock += 61;
  assert.equal((await reply(ME, `approve ${late.token}`))[0].outcome, 'expired');
  assert.equal((await channel.approvalStatus({ context: ctx, token: late.token })).status, 'expired');
});

test('a failed host apply releases the ask so the person can reply again', async () => {
  const bad = setup({ applyFails: true });
  const ask = await bad.channel.requestApproval({ context: ctx, text: 'Go?', approvalQueueId: 'apq_2' });
  const out = await bad.channel.handleInbound({ accountId: 'acct-1', messages: [{ handle: ME, text: `approve ${ask.token}` }] });
  assert.equal(out[0].outcome, 'apply_failed');
  assert.equal((await bad.channel.approvalStatus({ context: ctx, token: ask.token })).status, 'pending');
});

test('replies are scoped to the account that owns the ask', async () => {
  const { channel } = setup();
  const ask = await channel.requestApproval({ context: ctx, text: 'Go?' });
  const out = await channel.handleInbound({ accountId: 'acct-2', messages: [{ handle: ME, text: `approve ${ask.token}` }] });
  assert.equal(out[0].outcome, 'unknown_token');
});

// ---- pump ----
function fakeDaemon({ status, sendError, inbound = { messages: [], next: 0 } } = {}) {
  const calls = { sent: [], acked: [] };
  return {
    calls,
    status: async () => status || { can_send: true, can_receive: true, blockers: [] },
    send: async ({ to, text }) => { if (sendError) throw sendError; calls.sent.push({ to, text }); },
    inbound: async () => inbound,
    ack: async n => { calls.acked.push(n); },
  };
}
const err = code => Object.assign(new Error(code), { code });

test('pump delivers pending rows and marks them sent', async () => {
  const { channel, outbox, sqlite } = setup();
  const a = await channel.send({ context: ctx, text: 'one' });
  const b = await channel.send({ context: ctx, text: 'two' });
  const daemon = fakeDaemon();
  const report = await createImessagePump({ channel, outbox, daemon }).tick({ accountId: 'acct-1' });
  assert.equal(report.sent, 2);
  assert.deepEqual(daemon.calls.sent.map(s => s.text), ['one', 'two']);
  for (const id of [a.outboxId, b.outboxId]) {
    assert.equal(sqlite.prepare('SELECT status FROM notification_outbox WHERE id=?').get(id).status, 'sent');
  }
  assert.equal((await createImessagePump({ channel, outbox, daemon }).tick({ accountId: 'acct-1' })).sent, 0, 'nothing is delivered twice');
});

test('a permission block releases the row without spending an attempt', async () => {
  const { channel, outbox, sqlite } = setup();
  const m = await channel.send({ context: ctx, text: 'hello' });
  const daemon = fakeDaemon({ sendError: err('needs_automation_permission') });
  const report = await createImessagePump({ channel, outbox, daemon }).tick({ accountId: 'acct-1' });
  assert.equal(report.blocked, 'needs_automation_permission');
  const row = sqlite.prepare('SELECT status, attempts, last_error FROM notification_outbox WHERE id=?').get(m.outboxId);
  assert.deepEqual({ ...row }, { status: 'pending', attempts: 0, last_error: 'needs_automation_permission' });
});

test('transient failures retry then fail for good at max_attempts', async () => {
  const { channel, outbox, sqlite } = setup();
  const m = await channel.send({ context: ctx, text: 'flaky' });
  const pump = createImessagePump({ channel, outbox, daemon: fakeDaemon({ sendError: err('imessage_error') }) });
  for (let i = 0; i < 5; i++) await pump.tick({ accountId: 'acct-1' });
  const row = sqlite.prepare('SELECT status, attempts, last_error FROM notification_outbox WHERE id=?').get(m.outboxId);
  assert.deepEqual({ ...row }, { status: 'failed', attempts: 5, last_error: 'imessage_error' });
  assert.equal((await pump.tick({ accountId: 'acct-1' })).sent, 0, 'failed rows are never retried');
});

test('pump applies inbound approvals and acks the checkpoint', async () => {
  const decisions = [];
  const { channel, outbox } = setup({ decisions });
  const ask = await channel.requestApproval({ context: ctx, text: 'Deploy?', approvalQueueId: 'apq_7' });
  const daemon = fakeDaemon({ inbound: { messages: [{ row_id: 41, handle: ME, text: `approve ${ask.token}` }, { row_id: 42, handle: ME, text: 'unrelated' }], next: 43 } });
  const report = await createImessagePump({ channel, outbox, daemon }).tick({ accountId: 'acct-1' });
  assert.equal(report.inbound, 2);
  assert.equal(report.replies[0].outcome, 'approved');
  assert.equal(decisions[0].approvalQueueId, 'apq_7');
  assert.deepEqual(daemon.calls.acked, [43]);
});

test('pump reports blockers instead of throwing when the daemon is limited', async () => {
  const { channel, outbox, sqlite } = setup();
  const m = await channel.send({ context: ctx, text: 'queued' });
  const daemon = fakeDaemon({ status: { can_send: true, can_receive: false, blockers: ['needs_full_disk_access'] } });
  const report = await createImessagePump({ channel, outbox, daemon }).tick({ accountId: 'acct-1' });
  assert.equal(report.sent, 1, 'sending still works without Full Disk Access');
  assert.equal(report.blocked, 'needs_full_disk_access');
  assert.deepEqual(daemon.calls.acked, []);
  assert.equal(sqlite.prepare('SELECT status FROM notification_outbox WHERE id=?').get(m.outboxId).status, 'sent');
  const down = { status: async () => { throw new DaemonError('daemon_unreachable', 0); } };
  assert.equal((await createImessagePump({ channel, outbox, daemon: down }).tick({ accountId: 'acct-1' })).blocked, 'daemon_unreachable');
});

// ---- daemon client against a server that follows the Go contract ----
test('daemon client sends the token header, maps errors, and never caches the token', async () => {
  let token = 'tok-1';
  const seen = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, token: req.headers['x-agentsamd-token'], body });
      const reply = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.headers['x-agentsamd-token'] !== 'tok-1') return reply(401, { ok: false, error: 'auth_required' });
      if (req.url === '/v1/imessage/status') return reply(200, { ok: true, status: { can_send: true, can_receive: false, blockers: ['needs_full_disk_access'] } });
      if (req.url.startsWith('/v1/imessage/inbound')) return reply(424, { ok: false, error: 'needs_full_disk_access' });
      if (req.url === '/v1/imessage/send') return reply(200, { ok: true });
      reply(404, { ok: false, error: 'not_found' });
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    const client = createDaemonClient({ baseUrl, getToken: () => token });
    assert.equal((await client.status()).can_send, true);
    await client.send({ text: 'hi' });
    assert.deepEqual(JSON.parse(seen.at(-1).body), { text: 'hi' });
    await assert.rejects(client.inbound({ after: 5 }), e => e instanceof DaemonError && e.code === 'needs_full_disk_access' && e.status === 424);
    assert.match(seen.at(-1).url, /after=5/);
    token = 'rotated';
    await assert.rejects(client.status(), e => e.code === 'auth_required' && e.status === 401);
  } finally { server.close(); }
  const dead = createDaemonClient({ baseUrl: 'http://127.0.0.1:1', getToken: () => 'x' });
  await assert.rejects(dead.status(), e => e.code === 'daemon_unreachable');
  assert.throws(() => createDaemonClient({}), /daemon_token_provider_required/);
});

test('DaemonError is the canonical agentsam-errors class, re-exported unchanged', async () => {
  const canonical = await import('@inneranimalmedia/agentsam-errors');
  assert.equal(DaemonError, canonical.DaemonError);
  const error = new DaemonError('daemon_unreachable', 0);
  assert.ok(error instanceof canonical.AgentSamError);
  assert.equal(error.reason, 'daemon_unreachable');
  assert.equal(error.canonicalCode, 'UNAVAILABLE');
});
