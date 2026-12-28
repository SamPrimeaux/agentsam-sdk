import test from 'node:test';
import assert from 'node:assert/strict';
import { nextDelay, pumpOnce, toHandle } from '../../src/commands/imessage.js';
import { applyNotificationFlags } from '../../src/commands/settings.js';
import { renderHelpOverview, CLI_TAGLINE } from '../../src/ui/cli/help.js';
import { DaemonError } from '@inneranimalmedia/agentsam-sdk/communications';

function fakeHost({ claimed = [], phone = '337-619-9990', status = { can_receive: false }, sendError } = {}) {
  const calls = [];
  const daemon = {
    status: async () => status,
    setAllowedHandles: async (h) => { calls.push(['allow', h]); },
    send: async (m) => { calls.push(['send', m]); if (sendError) throw sendError; },
    inbound: async () => ({ messages: [{ row_id: 7, handle: '+13376199990', text: 'YES' }, { row_id: 8, handle: '+15550001111', text: 'stranger' }], next: 8 }),
    ack: async (id) => { calls.push(['ack', id]); },
  };
  const request = async (path, opts = {}) => {
    calls.push([path, opts.body]);
    if (path === '/api/settings/notifications') return { settings: { phone } };
    if (path.endsWith('/claim')) return { messages: claimed };
    return { ok: true };
  };
  return { daemon, request, calls };
}

test('toHandle produces E.164 for typed US numbers', () => {
  assert.equal(toHandle('3376199990'), '+13376199990');
  assert.equal(toHandle('(337) 619-9990'), '+13376199990');
  assert.equal(toHandle('+13376199990'), '+13376199990');
  assert.equal(toHandle(''), '');
});

test('pump syncs allowlist once, delivers claimed rows and reports ok', async () => {
  const { daemon, request, calls } = fakeHost({ claimed: [{ id: 'n1', to: '+13376199990', text: 'hi' }] });
  const state = {};
  const first = await pumpOnce({ daemon, request, state });
  assert.equal(first.sent, 1);
  assert.equal(first.allowlist, 'synced');
  assert.deepEqual(calls.find((c) => c[0] === 'allow')[1], ['+13376199990']);
  assert.deepEqual(calls.find((c) => c[0] === '/api/notify/imessage/result')[1], { id: 'n1', ok: true });
  assert.equal((await pumpOnce({ daemon, request, state })).allowlist, 'unchanged');
});

test('permission refusal releases the row; a refused recipient or other error fails it', async () => {
  const blocked = fakeHost({ claimed: [{ id: 'n2', to: 'x', text: 't' }], sendError: new DaemonError('needs_full_disk_access', 403) });
  const a = await pumpOnce({ ...blocked, state: {} });
  assert.equal(a.blocked, 1);
  assert.deepEqual(blocked.calls.find((c) => c[0].endsWith('/result'))[1], { id: 'n2', blocked: true, error_code: 'needs_full_disk_access' });
  const refused = fakeHost({ claimed: [{ id: 'n4', to: 'x', text: 't' }], sendError: new DaemonError('handle_not_allowed', 403) });
  assert.equal((await pumpOnce({ ...refused, state: {} })).failed, 1);
  const failed = fakeHost({ claimed: [{ id: 'n3', to: 'x', text: 't' }], sendError: new DaemonError('send_failed', 500) });
  assert.equal((await pumpOnce({ ...failed, state: {} })).failed, 1);
});

test('inbound is forwarded and acknowledged only when the daemon can receive', async () => {
  const off = fakeHost();
  assert.equal((await pumpOnce({ ...off, state: {} })).inbound, 0);
  const on = fakeHost({ status: { can_receive: true } });
  assert.equal((await pumpOnce({ ...on, state: {} })).inbound, 1);
  assert.ok(on.calls.some((c) => c[0] === 'ack' && c[1] === 8));
  const fwd = on.calls.find((c) => c[0] === '/api/notify/imessage/inbound')[1].messages;
  assert.deepEqual(fwd.map((m) => m.row_id), [7]);
});

test('settings flags update channels and events and reject unknown ids', () => {
  const base = { phone: '', channels: { email: true, push: false, imessage: false, in_app: false }, events: [{ id: 'notify-runs', enabled: false }] };
  const next = applyNotificationFlags(base, ['--channel', 'push=on', '--event', 'notify-runs=on', '--phone', '+15551234567']);
  assert.equal(next.channels.push, true);
  assert.equal(next.events[0].enabled, true);
  assert.equal(next.phone, '+15551234567');
  assert.equal(base.channels.push, false);
  assert.throws(() => applyNotificationFlags(base, ['--channel', 'sms=on']), /Unknown channel/);
});

test('help uses task-oriented groups without losing advertised commands', async () => {
  const { CLI_COMMAND_CATALOG, CLI_COMMAND_GROUPS } = await import('../../src/cli/command-catalog.js');
  const text = renderHelpOverview('1.0.0', { columns: 120 }).replace(/\u001b\[[0-9;]*m/g, '');
  assert.ok(text.includes(CLI_TAGLINE));
  assert.ok(text.includes('Global flags') && text.includes('imessage') && text.includes('agentsam settings'));
  for (const group of CLI_COMMAND_GROUPS) assert.ok(text.includes('agentsam help --group ' + group.id));
  for (const command of CLI_COMMAND_CATALOG) assert.ok(text.includes(command.id), command.id);
  assert.ok(text.split('\n').length < 60);
});

test('a number saved without a country code is sent in the allowlisted form', async () => {
  const host = fakeHost({ claimed: [{ id: 'n5', to: '3376199990', text: 'hi' }] });
  await pumpOnce({ ...host, state: {} });
  assert.equal(host.calls.find((c) => c[0] === 'send')[1].to, host.calls.find((c) => c[0] === 'allow')[1][0]);
});

test('idle polling backs off to 30s, resets on traffic, and reuses the saved number', async () => {
  const idle = { sent: 0, blocked: 0, failed: 0, inbound: 0 };
  assert.deepEqual([5, 10, 20, 30].map((d) => nextDelay(d, 5, idle)), [10, 20, 30, 30]);
  assert.equal(nextDelay(30, 5, { ...idle, sent: 1 }), 5);
  const host = fakeHost();
  const state = {};
  await pumpOnce({ ...host, state });
  await pumpOnce({ ...host, state });
  assert.equal(host.calls.filter((c) => c[0] === '/api/settings/notifications').length, 1);
});
