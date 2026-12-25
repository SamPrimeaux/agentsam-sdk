import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchStudioHookEvent } from './studio-hook-runtime.js';

function fakeDb(rows) {
  const state = { executions: [], claims: new Map(), updates: 0, queries: [] };
  const key = (accountId, hookId, invocationId) => JSON.stringify([accountId, hookId, invocationId]);
  return { state, prepare(sql) {
    let args = [];
    const statement = {
      bind(...values) { args = values; return statement; },
      all: async () => {
        state.queries.push({ sql, args });
        if (sql.includes('FROM agentsam_hook')) return { results: rows.filter(row => row.account_id === args[0] && row.is_active === 1) };
        throw new Error('unexpected_all:' + sql);
      },
      first: async () => {
        state.queries.push({ sql, args });
        if (sql.includes('FROM agentsam_hook_invocation_claims')) {
          const claim = state.claims.get(key(...args));
          return claim ? { execution_id: claim.execution_id, status: claim.status } : null;
        }
        throw new Error('unexpected_first:' + sql);
      },
      run: async () => {
        state.queries.push({ sql, args });
        if (sql.includes('INSERT INTO agentsam_hook_invocation_claims')) {
          const claimKey = key(args[0], args[1], args[2]);
          if (state.claims.has(claimKey)) return { meta: { changes: 0 } };
          state.claims.set(claimKey, { execution_id: args[3], status: 'running', metadata_json: args[4] });
          return { meta: { changes: 1 } };
        }
        if (sql.includes('INSERT INTO agentsam_hook_execution')) {
          state.executions.push({ sql, args });
          return { meta: { changes: 1 } };
        }
        if (sql.includes('UPDATE agentsam_hook_invocation_claims')) {
          const claimKey = key(args[2], args[3], args[4]);
          const claim = state.claims.get(claimKey);
          if (!claim || claim.execution_id !== args[5] || claim.status !== 'running') return { meta: { changes: 0 } };
          claim.status = args[0];
          claim.metadata_json = args[1];
          return { meta: { changes: 1 } };
        }
        if (sql.includes('UPDATE agentsam_hook SET run_count')) {
          state.updates += 1;
          return { meta: { changes: 1 } };
        }
        throw new Error('unexpected_run:' + sql);
      },
    };
    return statement;
  }};
}

const hook = {
  id: 'hook_workflow_completed', account_id: 'acct_a', user_id: 'user_creator', scope_type: 'account', scope_ref: 'acct_a',
  provider: 'account', trigger: 'stop', event_type: 'workflow.completed', hook_key: 'notify-on-completion',
  handler_type: 'log_only', handler_config_json: '{}', metadata_json: '{}', match_json: '{"eventType":"workflow.completed","trigger":"stop"}',
  failure_mode: 'open', timeout_ms: 15000, priority: 10, workflow_id: null, is_active: 1,
};
const event = {
  id: 'wrun_parent:workflow.completed', eventKey: 'workflow.completed', occurredAt: 1797386400000,
  source: { kind: 'workflow', ref: 'wf_parent' }, accountId: 'acct_a', correlationId: 'wrun_parent',
  metadata: { trigger: 'stop', actorUserId: 'user_a', workflowRunId: 'wrun_parent' },
  payload: { runId: 'wrun_parent', output: { privateValue: 'not-persisted' } },
};

test('dispatches an account-owned orchestration event and persists a correlated contract receipt', async () => {
  const db = fakeDb([hook]);
  const result = await dispatchStudioHookEvent({ DB: db }, event, {
    log_only: async ({ hook: definition }) => ({ metadata: { recorded: true, hook_id: definition.id } }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.dispatched, 1);
  assert.deepEqual(result.duplicates, []);
  assert.equal(result.receipts[0].status, 'completed');
  assert.equal(db.state.executions.length, 1);
  assert.equal(db.state.claims.size, 1);
  assert.equal(db.state.updates, 1);
  const select = db.state.queries.find(row => row.sql.includes('FROM agentsam_hook\n'));
  assert.match(select.sql, /WHERE account_id=\?/);
  assert.doesNotMatch(select.sql, /WHERE[^`]*(?:user_id|tenant_id|workspace_id)=\?/);
  assert.equal(select.args[0], 'acct_a');
  const receipt = db.state.executions[0];
  const columns = receipt.sql.match(/INSERT INTO agentsam_hook_execution \(([\s\S]*?)\) VALUES/)[1].split(',').map(value => value.trim());
  const values = {}; let argumentIndex = 0;
  for (const column of columns) {
    if (column === 'ran_at') values[column] = 'datetime(now)';
    else if (column === 'created_at_unix') values[column] = 'unixepoch()';
    else values[column] = receipt.args[argumentIndex++];
  }
  assert.equal(argumentIndex, receipt.args.length, 'every receipt binding maps to a declared column');
  assert.equal(values.account_id, 'acct_a');
  assert.equal(values.user_id, 'user_a', 'user_id is actor/audit context, not the owner');
  assert.equal(values.tenant_id, undefined);
  assert.equal(values.workspace_id, undefined);
  assert.equal(values.workflow_run_id, 'wrun_parent');
  assert.equal(values.status, 'success');
  assert.equal(values.receipt_status, 'completed');
  assert.equal(values.error_message, null, 'native exception text is never persisted in the legacy message column');
  assert.equal(JSON.stringify(receipt.args).includes('not-persisted'), false);
  assert.deepEqual(JSON.parse(values.payload_json).payload_keys, ['runId', 'output']);
  const portable = JSON.parse(values.receipt_json);
  assert.ok(portable.schema);
  assert.equal(portable.eventId, event.id);
  assert.equal(portable.status, 'completed');
  assert.equal(portable.metadata.accountId, 'acct_a');
  assert.equal(portable.metadata.eventKey, 'workflow.completed');
  assert.equal(portable.metadata.workflowId, 'wf_parent', 'workflow source ref is preserved in the receipt');
  assert.equal(portable.metadata.sourceRef, 'wf_parent');
  assert.equal(portable.metadata.workflowRunId, 'wrun_parent');
  assert.equal(portable.metadata.idempotencyKey, event.id);
  const correlation = JSON.parse(values.correlation_json);
  assert.equal(correlation.workflow_id, 'wf_parent');
  assert.equal(correlation.workflow_run_id, 'wrun_parent');
  assert.equal(correlation.idempotency_key, event.id);
});

test('duplicate delivery is claimed once and never invokes the handler twice', async () => {
  const db = fakeDb([hook]);
  let invoked = 0;
  let adapterContext = null;
  const adapters = { log_only: async context => { invoked += 1; adapterContext = context; return { metadata: { recorded: true } }; } };
  const first = await dispatchStudioHookEvent({ DB: db }, event, adapters);
  const duplicate = await dispatchStudioHookEvent({ DB: db }, event, adapters);
  assert.equal(first.dispatched, 1);
  assert.equal(first.ok, true);
  assert.equal(duplicate.dispatched, 0);
  assert.equal(duplicate.ok, true);
  assert.equal(duplicate.duplicates.length, 1);
  assert.equal(duplicate.duplicates[0].invocation_id, event.id);
  assert.equal(duplicate.duplicates[0].execution_id, db.state.executions[0].args[0]);
  assert.equal(duplicate.duplicates[0].status, 'completed');
  assert.equal(invoked, 1);
  assert.equal(adapterContext.idempotencyKey, event.id);
  assert.equal(adapterContext.executionId, db.state.executions[0].args[0]);
  assert.equal(db.state.executions.length, 1);
  assert.equal(db.state.claims.size, 1);
  assert.equal(db.state.updates, 1);
});

test('concurrent duplicate deliveries race on the durable claim and only one handler wins', async () => {
  const db = fakeDb([hook]);
  let invoked = 0;
  const adapters = { log_only: async () => { invoked += 1; await Promise.resolve(); return {}; } };
  const results = await Promise.all([
    dispatchStudioHookEvent({ DB: db }, event, adapters),
    dispatchStudioHookEvent({ DB: db }, event, adapters),
  ]);
  assert.equal(invoked, 1);
  assert.equal(results.reduce((sum, result) => sum + result.dispatched, 0), 1);
  assert.equal(results.reduce((sum, result) => sum + result.duplicates.length, 0), 1);
  assert.equal(db.state.executions.length, 1);
  assert.equal(db.state.claims.size, 1);
});

test('failed handlers retain a terminal idempotency claim and are not replayed by duplicate delivery', async () => {
  const db = fakeDb([hook]);
  let invoked = 0;
  const adapters = { log_only: async () => { invoked += 1; throw new Error('synthetic adapter failure'); } };
  const first = await dispatchStudioHookEvent({ DB: db }, event, adapters);
  const duplicate = await dispatchStudioHookEvent({ DB: db }, event, adapters);
  assert.equal(first.dispatched, 1);
  assert.equal(first.receipts[0].status, 'failed');
  assert.equal(duplicate.dispatched, 0);
  assert.equal(duplicate.duplicates[0].status, 'failed');
  assert.equal(invoked, 1, 'a possibly side-effecting failed handler is not automatically replayed');
  assert.equal(db.state.executions.length, 1);
  assert.equal([...db.state.claims.values()][0].status, 'failed');
});

test('unsupported stored handler types create a failed account-scoped receipt instead of a false success', async () => {
  const db = fakeDb([{ ...hook, handler_type: 'workers_deploy' }]);
  const result = await dispatchStudioHookEvent({ DB: db }, { ...event, id: 'event-2', payload: { runId: 'wrun_2' } });
  assert.equal(result.dispatched, 1);
  assert.equal(result.receipts[0].status, 'failed');
  const receipt = db.state.executions[0];
  const columns = receipt.sql.match(/INSERT INTO agentsam_hook_execution \(([\s\S]*?)\) VALUES/)[1].split(',').map(value => value.trim());
  const values = {}; let argumentIndex = 0;
  for (const column of columns) {
    if (column === 'ran_at') values[column] = 'datetime(now)';
    else if (column === 'created_at_unix') values[column] = 'unixepoch()';
    else values[column] = receipt.args[argumentIndex++];
  }
  assert.equal(argumentIndex, receipt.args.length);
  assert.equal(values.account_id, 'acct_a');
  assert.equal(values.status, 'fail');
});

test('does not dispatch another account’s hooks even when the legacy actor identifier matches', async () => {
  const db = fakeDb([{ ...hook, account_id: 'acct_b', scope_ref: 'acct_b' }]);
  const result = await dispatchStudioHookEvent({ DB: db }, event, { log_only: async () => ({}) });
  assert.equal(result.ok, true);
  assert.equal(result.dispatched, 0);
  assert.equal(db.state.executions.length, 0);
  assert.equal(db.state.claims.size, 0);
  assert.equal(db.state.updates, 0);
});

test('requires canonical account and event context', async () => {
  const db = fakeDb([hook]);
  const result = await dispatchStudioHookEvent({ DB: db }, { ...event, accountId: null });
  assert.deepEqual(result.errors, ['hook_event_context_invalid']);
  assert.equal(db.state.queries.length, 0);
});

test('enforces the portable match_json filter before reserving an invocation', async () => {
  const db = fakeDb([{ ...hook, match_json: '{"eventType":"workflow.completed","trigger":"stop","payload":{"kind":"expected"}}' }]);
  let invoked = 0;
  const result = await dispatchStudioHookEvent({ DB: db }, { ...event, payload: { kind: 'actual' } }, {
    log_only: async () => { invoked += 1; return {}; },
  });
  assert.equal(result.dispatched, 0);
  assert.equal(invoked, 0);
  assert.equal(db.state.executions.length, 0);
  assert.equal(db.state.claims.size, 0);
});

test('explicitly enabled lifecycle dispatch excludes wildcard and unsupported handlers',async()=>{
  const lifecycle={...hook,id:'hook_local',event_type:'agentsam.session_end',trigger:'agentsam.session_end',match_json:'{}'};
  const wildcard={...lifecycle,id:'hook_wild',event_type:'*'};
  const unsupported={...lifecycle,id:'hook_unsupported',handler_type:'agent_turn'};
  const db=fakeDb([lifecycle,wildcard,unsupported]);
  const e={...event,id:'cli_test',eventKey:lifecycle.event_type,source:{kind:'user',ref:'agentsam-cli'},metadata:{trigger:lifecycle.trigger,actorUserId:'user_a',idempotencyKey:'cli_test'},payload:{}};
  const adapters={log_only:async()=>({metadata:{recorded:true}})};
  const result=await dispatchStudioHookEvent({DB:db},e,adapters,{exactEventOnly:true});
  assert.equal(result.dispatched,1);assert.equal(db.state.executions.length,1);
  const duplicate=await dispatchStudioHookEvent({DB:db},e,adapters,{exactEventOnly:true});
  assert.equal(duplicate.dispatched,0);assert.equal(duplicate.duplicates.length,1);
});
