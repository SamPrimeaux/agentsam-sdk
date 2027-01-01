import assert from 'node:assert/strict';
import test from 'node:test';
import { runOnboarding, signalOnboarding } from './onboarding-workflow.js';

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
