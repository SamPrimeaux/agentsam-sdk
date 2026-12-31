import assert from 'node:assert/strict';
import test from 'node:test';
import { createAccountToolOperations } from '../../src/sam/operations/account-tools.js';
import { createSamOS } from '../../src/sam/os.js';

const tools = [
  { name: 'agentsam_terminal_sandbox', description: 'Run a command in a sandbox container', inputSchema: { type: 'object' } },
  { name: 'agentsam_d1_write', description: 'Write to a Cloudflare D1 database', inputSchema: { type: 'object' } },
  { name: 'agentsam_cf_d1_list', description: 'List D1 databases', inputSchema: { type: 'object' } },
];
function ops(overrides = {}) {
  const calls = [];
  const built = createAccountToolOperations({
    resolveServer: async (options) => ({ name: 'inneranimalmedia', options }),
    listTools: async () => ({ tools, count: tools.length }),
    callTool: async (server, name, args) => { calls.push({ name, args }); return { ok: true, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, echoed: args }) }] } }; },
    ...overrides,
  });
  return { calls, discover: built[0], invoke: built[1] };
}

test('the core SAM kernel registers both account tool operations', () => {
  const os = createSamOS({ core: true });
  assert.ok(os.get('account.tools.discover'));
  assert.equal(os.get('account.tools.invoke').auth.account, true);
});

test('discover lists the account registry, filters by text, and returns schemas only on request', async () => {
  const { discover } = ops();
  const all = await discover.handler({});
  assert.equal(all.total, 3);
  assert.equal(all.tools[0].input_schema, undefined);
  const d1 = await discover.handler({ query: 'D1', include_schema: true });
  assert.deepEqual(d1.tools.map((tool) => tool.name), ['agentsam_d1_write', 'agentsam_cf_d1_list']);
  assert.ok(d1.tools[0].input_schema);
});

test('invoke calls the named existing tool with its own input and unwraps the result', async () => {
  const { invoke, calls } = ops();
  const out = await invoke.handler({ tool: 'agentsam_terminal_sandbox', input: { command: 'uname -a' } });
  assert.deepEqual(calls, [{ name: 'agentsam_terminal_sandbox', args: { command: 'uname -a' } }]);
  assert.deepEqual(out.result, { ok: true, echoed: { command: 'uname -a' } });
});

test('invoke rejects bad names and surfaces transport failures as errors', async () => {
  const { invoke } = ops();
  await assert.rejects(() => invoke.handler({ tool: '../etc' }), /account_tool_name_invalid/);
  const failing = ops({ callTool: async () => ({ ok: false, error: 'boom' }) });
  await assert.rejects(() => failing.invoke.handler({ tool: 'agentsam_d1_write', input: {} }), /account_tool_failed/);
});

test('discover reports an unavailable account connection instead of an empty registry', async () => {
  const down = ops({ listTools: async () => ({ tools: [], count: 0, error: 'unauthorized' }) });
  await assert.rejects(() => down.discover.handler({}), /account_tools_unavailable/);
});

test('both account operations run through the SamOS execution boundary', async () => {
  const { discover, invoke, calls } = ops();
  const os = createSamOS({ core: false, operations: [discover, invoke], authorize: () => true });
  const listed = await os.execute('account.tools.discover', {});
  assert.equal(listed.ok, true, listed.error?.code);
  const ran = await os.execute('account.tools.invoke', { tool: 'agentsam_cf_d1_list' });
  assert.equal(ran.ok, true, ran.error?.code);
  assert.equal(calls.length, 1);
});

test('account invoke still fails closed without a host authorizer', async () => {
  const { invoke, calls } = ops();
  const os = createSamOS({ core: false, operations: [invoke] });
  const refused = await os.execute('account.tools.invoke', { tool: 'agentsam_d1_write' });
  assert.equal(refused.error.code, 'sam_authorization_unavailable');
  assert.equal(calls.length, 0);
});
