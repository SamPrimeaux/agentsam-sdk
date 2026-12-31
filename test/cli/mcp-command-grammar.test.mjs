import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MCP_GROUPS, resolveMcpRoute } from '../../src/cli/mcp-command-grammar.js';
import { parseMcpArgs, runMcp } from '../../src/commands/mcp.js';
import { readMcpServer, writeMcpServer, getClientConfigPath } from '../../src/mcp/index.js';

function tempHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-mcp-cli-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return home;
}
const live = { ok: true, status: 200, transport: 'streamable_http', latencyMs: 1 };

test('all MCP legacy verbs and canonical intent groups route to existing handlers', () => {
  const cases = [
    [['connection', 'list'], ['list']],
    [['connections', 'add', 's', '--token', 'example'], ['add', 's', '--token', 'example']],
    [['connection', 'register', 's', '--trust-server'], ['register', 's', '--trust-server']],
    [['connection', 'connect', 'inneranimalmedia', '--write'], ['connect', 'inneranimalmedia', '--write']],
    [['connection', 'remove', 's'], ['remove', 's']],
    [['discover', 'catalog'], ['list', '--catalog']],
    [['discover', 'bundles'], ['list', '--bundles']],
    [['discover', 'templates'], ['templates']],
    [['tools', 'list', 's'], ['tools', 's']],
    [['tools', 'call', 's', '--tool', 'ping'], ['call', 's', '--tool', 'ping']],
    [['tools', 's', '--json'], ['tools', 's', '--json']],
    [['tools', 'list', '--json'], ['tools', 'list', '--json']],
    [['permissions', 'scopes', 'cloudflare-api'], ['scopes', 'cloudflare-api']],
    [['diagnostics', 'doctor', 's'], ['doctor', 's']],
    [['diagnostics', 'status', 's'], ['status', 's']],
    [['client', 'list'], ['clients']],
    [['clients', 'install', 's', '--client', 'cursor'], ['client-install', 's', '--client', 'cursor']],
    [['client', 'remove', 's', '--client', 'all'], ['client-remove', 's', '--client', 'all']],
  ];
  for (const action of ['create','validate','inspect','install','test','build','dev','deploy','project-tools','project-call','serve-workspace']) {
    cases.push([['factory', action, 'root'], [action, 'root']]);
    cases.push([[action, 'root'], [action, 'root']]);
  }
  for (const [argv, expected] of cases) {
    assert.deepEqual(resolveMcpRoute(argv).argv, expected, argv.join(' '));
    assert.equal(parseMcpArgs(argv).subcommand, expected[0]);
  }
  assert.equal(parseMcpArgs(['connection','register','s','--trust-server']).trustServer, true);
  assert.equal(parseMcpArgs(['factory','project-call','p','--trust-project','--write']).writeAccess, true);
});

test('MCP default help is concise, scoped and machine-readable opt-in', async t => {
  const home = tempHome(t);
  let output = '';
  const options = { home, write: value => { output += value; }, interactive: false };
  await runMcp([], options);
  for (const { id } of MCP_GROUPS) assert.match(output, new RegExp(id));
  assert.ok(output.split('\n').length < 30);
  assert.doesNotMatch(output, /Portal bundles \(granular packs\)|cloudflare-graphql/);
  output = '';
  await runMcp(['factory', 'create', '--help'], options);
  assert.match(output, /Guided setup:/);
  assert.match(output, /--runtime node --transport stdio/);
  assert.match(output, /--runtime python --transport stdio/);
  assert.match(output, /--runtime cloudflare-worker --transport streamable_http --oauth/);
  assert.doesNotMatch(output, /cloudflare-worker\|node\|python/);
  assert.doesNotMatch(output, /agentsam mcp connection add/);
  output = '';
  await runMcp(['--json'], options);
  assert.equal(JSON.parse(output).groups.length, MCP_GROUPS.length);
  output = '';
  await runMcp(['discover','bundles','--json'], options);
  assert.ok(JSON.parse(output).bundles.some(row => row.name === 'cloudflare-bindings'));
  await assert.rejects(runMcp(['factory','typo'], options), /unknown_mcp_command/);
});

test('CLI help prefix and suffix use the same MCP grammar, including scoped and JSON help', () => {
  const binary = fileURLToPath(new URL('../../bin/agentsam', import.meta.url));
  const run = args => execFileSync(process.execPath, [binary, ...args], {
    encoding: 'utf8', env: { ...process.env, AGENTSAM_NO_UPDATE_CHECK: '1', NO_COLOR: '1', CI: '1' },
  });
  for (const scope of [[], ['factory', 'create'], ['diagnostics'], ['--json']]) {
    assert.equal(run(['help', 'mcp', ...scope]), run(['mcp', ...scope, '--help']));
  }
});

test('MCP interactive selector executes explicit safe reads, not unconfirmed writes', async t => {
  const home = tempHome(t);
  const choices = ['connection','list'];
  let output = '';
  const writes = { home, env: {}, interactive: true, selectImpl: async () => choices.shift(), write: value => { output += value; } };
  assert.deepEqual(await runMcp([], writes), []);
  assert.match(output,/No MCP servers configured/);
  output = '';
  choices.push('connection','register');
  assert.equal(await runMcp([], writes), null);
  assert.match(output,/--trust-server/);
  assert.equal(fs.existsSync(path.join(home,'.agentsam','mcp')), false);
  output = '';
  const noPrompt = { ...writes, selectImpl: () => { throw Error('unexpected_prompt'); } };
  await runMcp(['--non-interactive'], noPrompt);
  assert.match(output,/Manage tool servers/);
  output = '';
  await runMcp(['--json'], noPrompt);
  assert.equal(JSON.parse(output).groups.length, 7);
  await assert.rejects(runMcp(['connection','add','x','--url','https://example.invalid','--dry-run'], writes), /mcp_dry_run_not_supported/);
});

test('MCP client install/remove syncs a configured authority without changing credential or unrelated adapters', async t => {
  const home = tempHome(t);
  const token = 'example-private-token';
  writeMcpServer('sample', { name:'sample', url:'https://example.invalid/mcp', protocol:'streamable_http', auth:{ type:'bearer',token }, clients:[], metadata:{ provider:'sample' } }, { home });
  let output = '';
  const options = { home, write: value => { output += value; } };
  const cursor = await runMcp(['client','install','sample','--client','cursor','--json'], options);
  assert.equal(cursor.syncedAdapters[0].client, 'cursor');
  const chatgpt = await runMcp(['client','install','sample','--client','chatgpt','--json'], options);
  assert.equal(chatgpt.syncedAdapters[0].client,'chatgpt');
  assert.deepEqual(readMcpServer('sample',{home}).clients,['cursor','chatgpt']);
  assert.equal(readMcpServer('sample',{home}).auth.token,token);
  assert.equal(readMcpServer('sample',{home}).metadata.provider,'sample');
  assert.equal(JSON.parse(fs.readFileSync(getClientConfigPath('cursor',{home}),'utf8')).mcpServers.sample.headers.Authorization,'Bearer '+token);
  assert.doesNotMatch(output, new RegExp(token));
  const removed = await runMcp(['client','remove','sample','--client','cursor','--json'], options);
  assert.equal(removed.deletedAuthority,false);
  assert.deepEqual(readMcpServer('sample',{home}).clients,['chatgpt']);
  assert.equal(readMcpServer('sample',{home}).auth.token,token);
  assert.ok(fs.existsSync(getClientConfigPath('chatgpt',{home})));
  await assert.rejects(runMcp(['client','install','sample','--client','invalid-client'],options), /unsupported_mcp_client/);
});

test('MCP status/doctor output never prints client adapter secrets or claims HTTP fallback is verified', async t => {
  const home = tempHome(t);
  let output = '';
  const opts = { home, write: value => { output += value; }, pingMcpServerImpl: async () => live, listMcpToolsImpl: async () => ({ count: 0, tools: [] }) };
  await runMcp(['connection','add','sample','--url','https://example.invalid/mcp','--token','hidden-token-abc','--client','cursor'], opts);
  await runMcp(['client','install','sample','--client','chatgpt'], opts);
  output = '';
  const status = await runMcp(['diagnostics','status','sample','--json'],opts);
  assert.ok(status.clients.every(client => client.configured));
  assert.doesNotMatch(output,/hidden-token-abc/);
  output = '';
  const diagnostics = await runMcp(['diagnostics','doctor','sample','--json'],{
    ...opts, pingMcpServerImpl: async () => ({ ok:true,status:200,transport:'http_jsonrpc_ping',latencyMs:1 }),
    listMcpToolsImpl: async () => ({ count:0,tools:[],error:'discovery failed' }),
  });
  assert.equal(diagnostics.connectivity,'endpoint_reachable_mcp_unverified');
  assert.equal(diagnostics.toolDiscovery,'failed');
  assert.doesNotMatch(output,/hidden-token-abc/);
});

test('Factory menu creates the selected local server after confirmation, without any provider', async t => {
  const cwd = tempHome(t);
  const choices = ['factory', 'create', 'node:stdio'];
  const inputs = ['guided-server', './guided-server'];
  let output = '';
  const result = await runMcp([], { cwd, env: {}, interactive: true,
    selectImpl: async () => choices.shift(), textImpl: async () => inputs.shift(),
    confirmImpl: async () => true, write: value => { output += value; } });
  assert.equal(result.runtime, 'node');
  assert.equal(result.auth_mode, 'local');
  assert.equal(result.transport, 'stdio');
  assert.equal(fs.existsSync(path.join(cwd,'guided-server','wrangler.jsonc')), false);
  assert.match(output, /agentsam mcp factory validate/);
  assert.match(output, /agentsam mcp factory install/);
  assert.match(output, /agentsam mcp factory test/);
  assert.match(output, /project-tools .*--trust-project/);
});

test('Direct guided create offers Python; declining confirmation writes nothing', async t => {
  const cwd = tempHome(t);
  const options = {cwd, env: {}, interactive:true, write:()=>{}};
  let inputs = ['python-server', '', './python-server'];
  const result = await runMcp(['factory','create'], { ...options,
    selectImpl: async () => 'python:stdio', textImpl: async () => inputs.shift(),
    confirmImpl: async () => true });
  assert.equal(result.runtime,'python');
  assert.equal(result.auth_mode,'local');
  assert.ok(fs.existsSync(path.join(cwd,'python-server','server.py')));
  inputs = ['cancelled', './cancelled'];
  assert.equal(await runMcp(['create'], {...options,
    selectImpl: async () => 'node:stdio', textImpl: async () => inputs.shift(),
    confirmImpl: async () => false }), null);
  assert.equal(fs.existsSync(path.join(cwd,'cancelled')),false);
  await assert.rejects(runMcp(['create','--json'], {...options,
    selectImpl: async () => { throw Error('unexpected_prompt'); } }), /input_invalid/);
});
