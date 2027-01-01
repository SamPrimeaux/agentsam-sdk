import assert from 'node:assert/strict';
import test from 'node:test';
import { createCliSpendController } from '../../src/agent/cli-spend-control.js';

function fakeClient({ startFails = false, recordFails = false, runs = {} } = {}) {
  const calls = [];
  return {
    calls,
    request: async (path, init) => {
      calls.push(['request', path, init?.method || 'GET']);
      if (path === '/v1/spend-policy') return { ok: true, account_id: 'acct_1', policy: { max_cost_per_call_usd: 5, max_cost_per_session_usd: 5 } };
      throw new Error(`unexpected ${path}`);
    },
    reserveSpend: async (runId, input) => {
      calls.push(['request', `/v1/runs/${runId}/spend/reserve`, 'POST', input]);
      return { ok: true, units: 1_000_000, reservation_id: `evt_${calls.length}`, ledger: { reserved_units: 1_000_000 } };
    },
    recordSpend: async (runId, input) => {
      calls.push(['record', runId, input]);
      if (recordFails) throw Object.assign(new Error('boom'), { code: 'acp_http_503' });
      return { ok: true, recorded: true };
    },
    start: async (input) => {
      calls.push(['start', input]);
      if (startFails) throw Object.assign(new Error('boom'), { code: 'acp_http_503' });
      return { run_id: 'arun_session_1', status: 'running' };
    },
    getRun: async (id) => runs[id] || null,
  };
}
const state = (extra = {}) => ({ home: '/tmp/agentsam-none', cwd: '/tmp', projectRoot: '/tmp', ...extra });
const deps = (client) => ({ authorityLoader: async () => ({ value: 'aak_x', kind: 'agentsam_api_key' }), clientFactory: async () => client });
const admit = async (spend) => spend.admit(await spend.policy(), 0.001, { model_key: 'm', input_tokens: 1, max_output_tokens: 1 });

test('interactive CLI spend reserves against one hosted client-driven session root, created once', async () => {
  const client = fakeClient();
  const spend = await createCliSpendController(state(), deps(client));
  const first = await admit(spend);
  await admit(spend);
  assert.equal(first.remote, true);
  const starts = client.calls.filter((call) => call[0] === 'start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0][1].client_driven, true);
  assert.equal(starts[0][1].source_client, 'agentsam-cli');
  assert.equal('model_key' in starts[0][1], false, 'the root must not pin a model');
  const reserves = client.calls.filter((call) => call[0] === 'request' && /spend\/reserve/.test(call[1]));
  assert.equal(reserves.length, 2);
  assert.ok(reserves.every((call) => call[1] === '/v1/runs/arun_session_1/spend/reserve' && call[2] === 'POST'));
});

test('a caller already running under an ACP run reserves against that run and starts nothing', async () => {
  const client = fakeClient();
  const spend = await createCliSpendController(state({ acpRunId: 'arun_parent' }), deps(client));
  await admit(spend);
  assert.equal(client.calls.some((call) => call[0] === 'start'), false);
  assert.ok(client.calls.some((call) => call[1] === '/v1/runs/arun_parent/spend/reserve'));
});

test('failure to establish the hosted session fails loudly and never degrades to a machine-local ledger', async () => {
  const client = fakeClient({ startFails: true });
  const spend = await createCliSpendController(state(), deps(client));
  await assert.rejects(admit(spend), /spend_hosted_session_unavailable:acp_http_503/);
  assert.equal(client.calls.some((call) => /spend\/reserve/.test(String(call[1]))), false);
});

test('the hosted session root survives per-turn controller rebuilds and is reused from a resumed session', async () => {
  const client = fakeClient({ runs: { arun_prev: { status: 'running' } } });
  const shellState = state();
  await admit(await createCliSpendController(shellState, deps(client)));
  await admit(await createCliSpendController(shellState, deps(client)));
  assert.equal(client.calls.filter((call) => call[0] === 'start').length, 1, 'one hosted root across turns');
  assert.equal(shellState.hostedSpendRunId, 'arun_session_1');

  const resumedClient = fakeClient({ runs: { arun_prev: { status: 'running' } } });
  await admit(await createCliSpendController(state({ session: { hosted_spend_run_id: 'arun_prev' } }), deps(resumedClient)));
  assert.equal(resumedClient.calls.some((call) => call[0] === 'start'), false, 'resume reuses the same cap');
  assert.ok(resumedClient.calls.some((call) => call[1] === '/v1/runs/arun_prev/spend/reserve'));

  const finishedClient = fakeClient({ runs: { arun_done: { status: 'completed' } } });
  await admit(await createCliSpendController(state({ session: { hosted_spend_run_id: 'arun_done' } }), deps(finishedClient)));
  assert.equal(finishedClient.calls.filter((call) => call[0] === 'start').length, 1, 'a finished root is replaced, not reused');
});

test('observed provider usage is recorded against its reservation on the hosted ledger, exactly and non-fatally', async () => {
  const client = fakeClient();
  const spend = await createCliSpendController(state(), deps(client));
  const reservation = await admit(spend);
  assert.equal(reservation.run_id, 'arun_session_1');
  assert.ok(reservation.reservation_id);
  assert.equal(reservation.ledger.reserved_units, 1_000_000);
  const observed = { model_key: 'm', input_tokens: 90, output_tokens: 40, cached_input_tokens: 10, service_tier: 'default', cost_usd: 0.000004 };
  const receipt = await spend.observe(reservation, observed);
  assert.equal(receipt.recorded, true);
  assert.deepEqual(client.calls.find((call) => call[0] === 'record'), ['record', 'arun_session_1', { ...observed, reservation_id: reservation.reservation_id }]);

  const failing = fakeClient({ recordFails: true });
  const failingSpend = await createCliSpendController(state(), deps(failing));
  const failedReservation = await admit(failingSpend);
  const failure = await failingSpend.observe(failedReservation, observed);
  assert.equal(failure.recorded, false, 'a recording failure is reported, never thrown into the model call');
  assert.match(failure.reason, /boom/);
});

test('a standalone exec completes only its own hosted root and reports verified status', async () => {
  const client = fakeClient({ runs: {
    arun_session_1: { id: 'arun_session_1', accountId: 'acct_1', status: 'running' },
  } });
  client.complete = async (id, input) => {
    client.calls.push(['complete', id, input]);
    return { id, accountId: 'acct_1', status: input.status };
  };
  const shellState = state({ standaloneExec: true });
  await admit(await createCliSpendController(shellState, deps(client)));
  const root = await shellState.finishStandaloneSpendRoot('completed');
  assert.equal(root.status, 'completed');
  assert.deepEqual(client.calls.at(-1), ['complete', 'arun_session_1', {status:'completed'}]);
});

test('standalone failure closes execution without releasing spend; pending or foreign roots cannot be completed', async () => {
  const runs = { arun_session_1: { id:'arun_session_1', accountId:'acct_1', status:'running' } };
  const client = fakeClient({runs});
  client.complete = async (id,input) => {
    client.calls.push(['complete',id,input]);
    return {id,accountId:'acct_1',status:input.status};
  };
  const owner = state({standaloneExec:true});
  await admit(await createCliSpendController(owner,deps(client)));
  await owner.finishStandaloneSpendRoot('failed','provider_failure');
  assert.deepEqual(client.calls.at(-1), ['complete','arun_session_1',{status:'failed',error_code:'provider_failure'}]);
  const pending = state({standaloneExec:true});
  await admit(await createCliSpendController(pending,deps(client)));
  runs.arun_session_1.status='waiting_child';
  assert.equal((await pending.finishStandaloneSpendRoot('completed')).status,'waiting_child');
  const completes=client.calls.filter(c=>c[0]==='complete').length;
  runs.arun_session_1.accountId='acct_other';
  await assert.rejects(pending.finishStandaloneSpendRoot('completed'), /spend_root_completion_unverified/);
  assert.equal(client.calls.filter(c=>c[0]==='complete').length,completes);
  const hosted = state({standaloneExec:true, acpRunId:'arun_parent'});
  await createCliSpendController(hosted,deps(client));
  assert.equal(hosted.finishStandaloneSpendRoot,undefined);
  const interactive = state();
  await createCliSpendController(interactive,deps(client));
  assert.equal(interactive.finishStandaloneSpendRoot,undefined);
});
