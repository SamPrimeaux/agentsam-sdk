import assert from 'node:assert/strict';
import test from 'node:test';
import { runOnboarding, signalOnboarding, sendOnboardingReminder } from './onboarding-workflow.js';

const db = (state) => ({
  batch: async () => [],
  prepare: (sql) => ({ bind() { return this; }, first: async () => (sql.includes('FROM auth_users')
    ? { id: 'u', is_verified: state.verified, default_account_id: 'a', meta_json: JSON.stringify({onboarding_reminders: state.optIn === true}) } : { account_id: 'a' }) }),
});

test('onboarding waits for progress and notifies once when complete', async () => {
  const state = { verified: 0 };
  let sent = 0;
  const step = {
    do: async (_name, options, fn) => (typeof options === 'function' ? options() : fn()),
    waitForEvent: async () => { state.verified = 1; },
  };
  const result = await runOnboarding({ DB: db(state), VAULT_MASTER_KEY: 'k' }, { userId: 'u' }, step, async () => { sent += 1; });
  assert.deepEqual(result, { complete: true });
  assert.equal(sent, 1);
});

test('signal wakes an existing instance', async () => {
  const events = [];
  await signalOnboarding({ ONBOARDING_WORKFLOW: {
    create: async () => { throw new Error('exists'); },
    get: async (id) => ({ sendEvent: async () => events.push(id) }),
  } }, 'u');
  assert.deepEqual(events, ['onboarding-u']);
});

test('the workflow schedules at most two reminders and exits at the setup deadline', async (t) => {
  t.mock.method(Date, 'now', () => clock);
  const day = 86400000;
  let clock = 1000;
  let reminderCount = 0;
  const state = { verified: 0, optIn: true };
  const step = {
    do: async (_name, options, fn) => (typeof options === 'function' ? options() : fn()),
    waitForEvent: async (_name, options) => { clock += parseInt(options.timeout, 10) * 1000; throw Error('timeout'); },
  };
  const result = await runOnboarding({ DB: db(state), VAULT_MASTER_KEY: 'k' }, { userId: 'u' }, step,
    async () => assert.fail('completion not proven'),
    async () => { reminderCount++; assert.equal(clock, 1000 + [1,7][reminderCount - 1] * day); });
  assert.deepEqual(result, { complete: false });
  assert.equal(reminderCount, 2);
});

test('reminders recheck consent, completion and accept only provider-confirmed receipts', async () => {
  const state = { verified: 0, optIn: false };
  const calls = [];
  const fixture = db(state);
  const original = fixture.prepare;
  fixture.prepare = (sql) => sql.includes('FROM company') ? {
    all: async () => ({ results: [{id: 'c', slug: 'agentsam', name: 'AgentSam Local Studio',
      website_url: 'https://agentsam.inneranimalmedia.com', support_email: 'support@example.test', meta_json: '{}'}] }),
  } : sql.includes('SELECT email, display_name') ? {
    bind() { return this; }, first: async () => ({ email: 'test@example.test', display_name: 'Test' }),
  } : original(sql);
  let receipt = { ok: false };
  const env = { DB: fixture, VAULT_MASTER_KEY: 'k', EMAIL: { send: async (msg) => { calls.push(msg); return receipt; } } };
  assert.deepEqual(await sendOnboardingReminder(env, 'u'), {sent: false});
  assert.equal(calls.length, 0);
  state.optIn = true;
  assert.deepEqual(await sendOnboardingReminder(env, 'u'), {sent: false, reason: 'delivery_unconfirmed'});
  assert.match(calls[0].html, /agentsam-mark-on-dark/);
  assert.match(calls[0].text, /https:\/\/agentsam\.inneranimalmedia\.com\/auth\/onboarding/);
  receipt = { messageId: 'test-receipt' };
  assert.deepEqual(await sendOnboardingReminder(env, 'u'), {sent: true, messageId: 'test-receipt'});
  state.verified = 1;
  assert.deepEqual(await sendOnboardingReminder(env, 'u'), {sent: false});
  assert.equal(calls.length, 2);
});
