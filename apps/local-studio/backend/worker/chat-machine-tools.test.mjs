import test from 'node:test';
import assert from 'node:assert/strict';
import { runChatMachineTool, pageContent } from './chat-machine-tools.js';

function deps({ owner = 'acct_a', result = {}, receipt = null } = {}) {
  const calls = [];
  const connection = { id: 'conn_1', name: 'mac', execution_lane: 'local', is_default: 1, account_id: owner };
  return {
    calls,
    makeRuntime: () => ({
      async list({ accountId }) { return accountId === owner ? [{ ...connection, credential_ref: 'secret' }] : []; },
      async select({ accountId }) {
        if (accountId !== owner) throw Object.assign(new Error('nope'), { code: 'runtime_connection_not_found' });
        return connection;
      },
    }),
    makeBinding: () => ({
      async execute(args) { calls.push(args); return receipt || { ok: true, result }; },
    }),
  };
}

test('lists only safe machine fields', async () => {
  const out = await runChatMachineTool({}, 'acct_a', { tool: 'machine_list' }, deps());
  assert.equal(out.machines[0].connection_id, 'conn_1');
  assert.equal(JSON.stringify(out).includes('secret'), false);
});

test('another account cannot reach the machine', async () => {
  const d = deps();
  const out = await runChatMachineTool({}, 'acct_user123', { tool: 'machine_run', args: { command: 'id', connection_id: 'conn_1' } }, d);
  assert.equal(out.error, 'runtime_connection_not_found');
  assert.equal(d.calls.length, 0);
});

test('run uses the registered terminal tool for the machine lane', async () => {
  const d = deps({ result: { exit_code: 0, stdout: 'x'.repeat(9000) } });
  const out = await runChatMachineTool({}, 'acct_a', { tool: 'machine_run', args: { command: 'ls', timeout_ms: 9999999 } }, d);
  assert.equal(d.calls[0].toolKey, 'agentsam_terminal_local');
  assert.equal(d.calls[0].args.timeout_ms, 90000);
  assert.ok(JSON.stringify(out).length < 8000);
});

test('edit maps to the registered file tool and drops unknown arguments', async () => {
  const d = deps();
  await runChatMachineTool({}, 'acct_a', { tool: 'machine_edit', args: { path: 'a.js', old_text: 'a', new_text: '', recursive: true } }, d);
  assert.equal(d.calls[0].mcpName, 'rc.fs.edit');
  assert.deepEqual(d.calls[0].args, { connection_id: 'conn_1', path: 'a.js', old_text: 'a', new_text: '' });
});

test('approval requests are surfaced with their id', async () => {
  const d = deps({ receipt: { ok: false, error: 'approval_required', approval_id: 'appr_1' } });
  const out = await runChatMachineTool({}, 'acct_a', { tool: 'machine_run', args: { command: 'ls' } }, d);
  assert.deepEqual(out, { ok: false, error: 'approval_required', approval_id: 'appr_1' });
});

test('unknown tools never execute', async () => {
  const d = deps();
  for (const tool of ['constructor', 'machine_remove', '']) {
    assert.equal((await runChatMachineTool({}, 'acct_a', { tool }, d)).error, 'unknown_tool');
  }
  assert.equal(d.calls.length, 0);
});

test('large files page by line', () => {
  const file = Array.from({ length: 2000 }, (_, i) => 'line ' + i).join('\n');
  const first = pageContent(file);
  assert.ok(first.next_line > 1);
  assert.equal(pageContent(file, first.next_line).content.split('\n')[0], 'line ' + (first.next_line - 1));
});

test('a command that exits non-zero keeps its output', async () => {
  const d = deps();
  d.makeBinding = () => ({
    async execute() {
      throw Object.assign(new Error('agentsamd responded 200'), {
        code: 'runtime_operation_failed', connectionId: 'conn_1',
        result: { ok: false, exit_code: 2, stdout: 'partial', stderr: 'no such file' },
      });
    },
  });
  const out = await runChatMachineTool({}, 'acct_a', { tool: 'machine_run', args: { command: 'ls /nope' } }, d);
  assert.deepEqual(
    { ok: out.ok, exit_code: out.exit_code, stdout: out.stdout, stderr: out.stderr },
    { ok: true, exit_code: 2, stdout: 'partial', stderr: 'no such file' },
  );
});

test('controller denial occurs before the registered execution binding', async () => {
  const d=deps();
  d.authorizeTarget=async target=>{assert.equal(target.id,'conn_1');throw Object.assign(new Error('denied'),{code:'controller_pairing_required'});};
  const out=await runChatMachineTool({},'acct_a',{tool:'machine_run',args:{command:'pwd'}},d);
  assert.equal(out.error,'controller_pairing_required');assert.equal(d.calls.length,0);
});
