import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { runRemote } from '../../src/commands/remote.js';
import { verifyExecutionReadiness } from '../../src/remote-control/readiness.js';
import { writeMachineConfig, writeRuntimeToken } from '../../src/remote-control/machine-connection.js';

const SERVER = 'https://studio.example.test';
const INSTANCE = 'tinst_example_mac';

function pairedHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-lifecycle-'));
  const env = { AGENTSAM_HOME: path.join(home, '.agentsam'), NO_COLOR: '' };
  writeMachineConfig({ server: SERVER, connectionId: 'conn_example', instanceId: INSTANCE, credential: 'agsc_fixture_secret', endpointUrl: 'http://127.0.0.1:18765' }, home, env);
  writeRuntimeToken('a'.repeat(64), home, env);
  return { home, env };
}

function options({ home, env }, extra = {}) {
  const output = [];
  const calls = [];
  return {
    output, calls,
    options: {
      consumerRemote: true, home, env, interactive: true, columns: 80, hostname: 'example-mac', version: '9.9.9',
      write: (value) => output.push(value),
      authorityLoader: async () => ({ value: 'session', kind: 'agentsam_local_studio_session' }),
      studioRequestImpl: async (pathname) => {
        calls.push(pathname);
        if (pathname === '/api/sdk/context') return { authenticated: true, account_id: 'acct_example', account: { display_name: 'Example' } };
        if (pathname === '/api/machines') return { machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, endpointUrl: 'https://device.example.test', executionLane: 'local' }] };
        throw new Error(`unexpected ${pathname}`);
      },
      confirmFn: async () => { throw new Error('a returning device must not be asked for consent again'); },
      selectFn: async () => { throw new Error('a returning device must not be asked to choose'); },
      runSetupRuntimeImpl: async (args, opts) => {
        calls.push('setup');
        opts.onState?.({ stage: 'credential.checked', state: 'valid' });
        return 0;
      },
      runConnectImpl: async () => { calls.push('connect'); return 0; },
      verifyPresenceImpl: async () => ({ present: true }),
      verifyExecutionReadinessImpl: async () => ({ ready: true, durationMs: 12, stages: { execution: { ok: true, duration_ms: 12 }, connectivity: { state: 'valid' } } }),
      verifyInboundExecutionImpl: async () => ({ verified: true, durationMs: 40 }),
      ...extra,
    },
  };
}

test('returning customer: one command restores the session, recognizes the device, verifies, connects and proves readiness', async () => {
  const state = pairedHome();
  const { options: opts, output, calls } = options(state);
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 0);
  const text = output.join('').replace(/\x1b\[[0-9;]*m/g, '');
  const order = ['Signed in — Example · session restored', 'Device recognized — example-mac · tinst_example_mac', 'Runtime credential verified', 'Connecting your device', 'Presence confirmed', 'Local execution verified', 'AgentSam accepts this computer', 'Remote execution verified', 'Device      example-mac', 'Account     Example', 'Device ID   tinst_example_mac', 'Next', 'Version  agentsam-sdk 9.9.9'];
  let at = -1;
  for (const fragment of order) {
    const found = text.indexOf(fragment, at + 1);
    assert.ok(found > at, `"${fragment}" appears, in order (after ${at}): \n${text}`);
    at = found;
  }
  // The only account call after connecting is the read-only machine list used to address
  // the hosted verification; there is no device selection and no enrollment.
  assert.deepEqual(calls, ['/api/sdk/context', '/api/machines', 'setup', 'connect', '/api/machines'], 'account ownership preflight and hosted verification are read-only; no enrollment');
  assert.doesNotMatch(text, /Allow AgentSam|Add as a new device|Opening your browser/);
  assert.doesNotMatch(text, /agsc_fixture_secret|a{64}/, 'no credential values in output');
});

test('a fresh sign-in is reported as a new sign-in, not a restored session', async () => {
  const state = pairedHome();
  let signedIn = false;
  const { options: opts, output } = options(state, {
    authorityLoader: async () => ({ value: signedIn ? 'new' : null, kind: 'agentsam_local_studio_session' }),
    selectFn: async () => 'google',
    authenticateViaLocalStudioImpl: async () => { signedIn = true; },
  });
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 0);
  assert.match(output.join(''), /Signed in — Example · new sign-in/);
});

test('credential transitions are narrated from real setup events', async () => {
  const state = pairedHome();
  const { options: opts, output } = options(state, {
    runSetupRuntimeImpl: async (_args, o) => { o.onState({ stage: 'credential.checked', state: 'rejected' }); o.onState({ stage: 'credential.recovered' }); return 0; },
  });
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 0);
  const text = output.join('');
  assert.match(text, /replaced elsewhere — renewing it for this same device/);
  assert.match(text, /Credential renewed — same device, same connection/);
  assert.doesNotMatch(text, /Runtime credential verified/);
});

test('a computer that is connected but cannot execute is reported as not ready, with a non-zero exit', async () => {
  const state = pairedHome();
  const { options: opts, output } = options(state, { verifyExecutionReadinessImpl: async () => ({ ready: false, reason: 'daemon_unreachable' }) });
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 2);
  const text = output.join('');
  assert.match(text, /Local execution not verified: the local runtime \(agentsamd\) is not running/);
  assert.doesNotMatch(text, /Remote execution verified|Local execution verified/);
  assert.match(text, /Remote execution not checked/);
});

test('outbound credential acceptance alone is never reported as remote readiness', async () => {
  const state = pairedHome();
  for (const [inbound, hint] of [
    [{ verified: false, reason: 'hosted_unreachable' }, /Remote execution NOT verified: AgentSam could not be reached/],
    [{ verified: false, reason: 'inbound_credential_missing' }, /Remote execution NOT verified: AgentSam holds no credential for reaching this computer/],
    [{ verified: false, reason: 'inbound_wrong_connection' }, /Remote execution NOT verified: AgentSam answered for a different connection/],
  ]) {
    const { options: opts, output } = options(state, { verifyInboundExecutionImpl: async () => inbound });
    assert.equal(await runRemote(['start', '--server', SERVER], opts), 2);
    const text = output.join('').replace(/\x1b\[[0-9;]*m/g, '');
    assert.match(text, /Local execution verified/);
    assert.match(text, /AgentSam accepts this computer/);
    assert.match(text, hint);
    assert.doesNotMatch(text, /✓ Remote execution verified/);
  }
});

test('a computer with no registered endpoint is never probed through the hosted path and says why', async () => {
  const state = pairedHome();
  let probed = false;
  const { options: opts, output } = options(state, {
    studioRequestImpl: async (pathname) => {
      if (pathname === '/api/sdk/context') return { authenticated: true, account_id: 'acct_example', account: { display_name: 'Example' } };
      if (pathname === '/api/machines') return { machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, endpointUrl: null, executionLane: 'local' }] };
      throw new Error(`unexpected ${pathname}`);
    },
    verifyInboundExecutionImpl: async () => { probed = true; return { verified: true, durationMs: 1 }; },
  });
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 2);
  assert.equal(probed, false);
  assert.match(output.join(''), /Remote execution NOT verified: AgentSam has no address for this computer/);
});

test('the hosted verification is addressed to this connection and lane', async () => {
  const state = pairedHome();
  let seen;
  const { options: opts } = options(state, {
    studioRequestImpl: async (pathname) => {
      if (pathname === '/api/sdk/context') return { authenticated: true, account_id: 'acct_example', account: { display_name: 'Example' } };
      if (pathname === '/api/machines') return { machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, endpointUrl: 'https://device.example.test', executionLane: 'remote' }] };
      throw new Error(`unexpected ${pathname}`);
    },
    verifyInboundExecutionImpl: async (args) => { seen = args; return { verified: true, durationMs: 3 }; },
  });
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 0);
  assert.equal(seen.connectionId, 'conn_example');
  assert.equal(seen.lane, 'remote');
  assert.equal(seen.studioOptions.authorityMode, 'session');
});

test('presence the server refuses is reported as failure', async () => {
  const state = pairedHome();
  const { options: opts, output } = options(state, { verifyPresenceImpl: async () => ({ present: false, reason: 'credential_rejected' }) });
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 2);
  assert.match(output.join(''), /did not accept this computer's presence \(credential_rejected\)/);
});

test('setup pairs or repairs without connecting', async () => {
  const state = pairedHome();
  const { options: opts, output, calls } = options(state);
  assert.equal(await runRemote(['setup', '--server', SERVER], opts), 0);
  assert.deepEqual(calls, ['/api/sdk/context', '/api/machines', 'setup']);
  assert.match(output.join(''), /This computer is paired/);
});

test('consumer help lists every working command', async () => {
  const output = [];
  assert.equal(await runRemote(['help'], { consumerRemote: true, write: (value) => output.push(value) }), 0);
  const text = output.join('');
  for (const word of ['status', 'doctor', 'setup', 'stop', '--logout', 'help']) assert.match(text, new RegExp(word));
});

test('doctor includes a real execution check and fails when it does not pass', async () => {
  const state = pairedHome();
  for (const [ready, code] of [[{ ready: true, durationMs: 5, stages: { execution: { ok: true, duration_ms: 5 } } }, 0], [{ ready: false, reason: 'runtime_token_rejected' }, 2]]) {
    const output = [];
    const result = await runRemote(['doctor'], {
      consumerRemote: true, ...state, write: (value) => output.push(value),
      probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
      studioRequestImpl: async () => ({ machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, name: 'example-mac', isActive: true, endpointUrl: 'https://device.example.test', status: 'online' }] }),
      authorityLoader: async () => ({ value: 'session', kind: 'agentsam_local_studio_session' }),
      managedTunnelStatePath: path.join(state.home, 'none.json'),
      verifyExecutionReadinessImpl: async () => ready,
      verifyInboundExecutionImpl: async () => ({ verified: true, durationMs: 9 }),
    });
    assert.equal(result, code);
    assert.match(output.join(''), ready.ready ? /Remote execution verified/ : /Local execution not verified: the running runtime holds a different token/);
  }
});

// -- readiness against a stand-in daemon speaking the canonical runtime.verify contract --
function daemon(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => handler(request, body, response));
    }).listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

const verifyBody = (overrides = {}) => ({
  ok: true, operation: 'runtime.verify',
  result: {
    schema: 'agentsam.runtime.v1', liveness: { ok: true }, authentication: { ok: true },
    execution: { ok: true, duration_ms: 7 }, connectivity: { ok: true, state: 'valid' },
    ready_local: true, ready_remote: true, ...overrides,
  },
});

test('readiness asks the runtime to verify itself: canonical operation, token only in a header, no probe of its own', async () => {
  const state = pairedHome();
  const seen = [];
  const { server, port } = await daemon((request, body, response) => {
    seen.push({ method: request.method, url: request.url, token: request.headers['x-agentsamd-token'], payload: JSON.parse(body || '{}') });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(verifyBody()));
  });
  try {
    const env = { ...state.env, AGENTSAMD_LISTEN: `127.0.0.1:${port}` };
    const result = await verifyExecutionReadiness({ home: state.home, env });
    assert.equal(result.ready, true);
    assert.equal(result.durationMs, 7);
    assert.equal(seen.length, 1, 'exactly one runtime call; RC runs no command of its own');
    assert.equal(seen[0].url, '/v1/runtime/invoke');
    assert.deepEqual(seen[0].payload, { operation: 'runtime.verify', input: {} });
    assert.equal(seen[0].token, 'a'.repeat(64));
    assert.doesNotMatch(JSON.stringify(result), /a{64}/);
    assert.doesNotMatch(JSON.stringify(seen[0].payload), /a{64}/);
    const local = await verifyExecutionReadiness({ home: state.home, env, scope: 'local' });
    assert.deepEqual(seen[1].payload, { operation: 'runtime.verify', input: { skip_connectivity: true } });
    assert.equal(local.ready, true);
  } finally { server.close(); }
});

test('readiness names the failing layer: liveness, authentication, execution, connectivity, or an outdated runtime', async () => {
  const state = pairedHome();
  assert.deepEqual(
    (({ stage, reason }) => ({ stage, reason }))(await verifyExecutionReadiness({ home: state.home, env: { ...state.env, AGENTSAMD_LISTEN: '127.0.0.1:1' } })),
    { stage: 'liveness', reason: 'daemon_unreachable' },
  );
  fs.rmSync(path.join(state.home, '.agentsam', 'agentsamd.token'));
  assert.equal((await verifyExecutionReadiness({ home: state.home, env: state.env })).reason, 'runtime_token_missing');
  writeRuntimeToken('b'.repeat(64), state.home, state.env);
  const cases = [
    [401, { ok: false, error: { code: 'auth_required', message: 'missing or invalid agentsamd pairing token' } }, 'authentication', 'runtime_token_rejected'],
    [404, { ok: false, error: { code: 'runtime_operation_unsupported', message: 'agentsamd does not implement runtime.verify' } }, 'liveness', 'daemon_outdated'],
    [200, verifyBody({ execution: { ok: false, reason: 'exec_output_mismatch' }, ready_local: false, ready_remote: false }), 'execution', 'exec_output_mismatch'],
    [200, verifyBody({ execution: { ok: false, reason: 'exec_timeout' }, ready_local: false, ready_remote: false }), 'execution', 'exec_timeout'],
    [200, verifyBody({ connectivity: { ok: false, state: 'rejected' }, ready_remote: false }), 'connectivity', 'credential_rejected'],
    [200, verifyBody({ connectivity: { ok: false, state: 'superseded' }, ready_remote: false }), 'connectivity', 'credential_superseded'],
    [200, verifyBody({ connectivity: { ok: false, state: 'unreachable' }, ready_remote: false }), 'connectivity', 'control_plane_unreachable'],
    [200, verifyBody({ connectivity: { ok: false, state: 'unpaired' }, ready_remote: false }), 'connectivity', 'machine_not_paired'],
  ];
  for (const [status, body, stage, reason] of cases) {
    const { server, port } = await daemon((_request, _body, response) => { response.statusCode = status; response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(body)); });
    try {
      const result = await verifyExecutionReadiness({ home: state.home, env: { ...state.env, AGENTSAMD_LISTEN: `127.0.0.1:${port}` } });
      assert.equal(result.ready, false, reason);
      assert.deepEqual({ stage: result.stage, reason: result.reason }, { stage, reason });
    } finally { server.close(); }
  }
  // A machine whose control-plane credential is bad can still run local work: scope=local ignores connectivity.
  const { server, port } = await daemon((_request, _body, response) => { response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(verifyBody({ connectivity: { ok: false, state: 'rejected' }, ready_remote: false }))); });
  try {
    assert.equal((await verifyExecutionReadiness({ home: state.home, env: { ...state.env, AGENTSAMD_LISTEN: `127.0.0.1:${port}` }, scope: 'local' })).ready, true);
  } finally { server.close(); }
});

test('a returning customer who chose "only on this machine" is not asked to choose again', async () => {
  const { runConnect } = await import('../../src/commands/runtime-connect.js');
  const state = pairedHome();
  const { readMachineConfig } = await import('../../src/remote-control/machine-connection.js');
  writeMachineConfig({ ...readMachineConfig(state.home, state.env), remoteAccess: null }, state.home, state.env);
  const output = [];
  const reports = [];
  const code = await runConnect([], {
    consumerRemote: true, interactive: true, home: state.home, env: state.env, write: (value) => output.push(value),
    fetch: async (url, init) => { reports.push(String(url)); return new Response(JSON.stringify({ ok: true }), { status: 200 }); },
    prompts: { select: async () => { throw new Error('transport must not be asked again'); }, text: async () => { throw new Error('no prompt'); }, confirm: async () => { throw new Error('no prompt'); } },
  });
  assert.equal(code, 0, output.join(''));
  assert.match(output.join(''), /Restoring local-only access/);
  assert.ok(reports.some((url) => url.endsWith('/api/machines/report')));
});

// -- inbound verification through the hosted execution route ------------------------------

test('inbound verification calls the hosted route for this connection and requires the same connection back', async () => {
  const { verifyInboundExecution } = await import('../../src/remote-control/readiness.js');
  let call;
  const answer = (body) => async (pathname, options) => { call = { pathname, ...options }; return body; };
  const good = await verifyInboundExecution({
    connectionId: 'conn_a', lane: 'local',
    requestStudio: answer({ ok: true, result: { connection_id: 'conn_a', transport: 'tunnel', result: { execution: { ok: true } } } }),
  });
  assert.equal(good.verified, true);
  assert.equal(call.pathname, '/api/work/ide/runtime/operation');
  assert.equal(call.method, 'POST');
  assert.deepEqual(call.body, { lane: 'local', connection_id: 'conn_a', operation: 'runtime.verify', input: { skip_connectivity: true } });

  const other = await verifyInboundExecution({ connectionId: 'conn_a', requestStudio: answer({ ok: true, result: { connection_id: 'conn_b', result: { execution: { ok: true } } } }) });
  assert.deepEqual([other.verified, other.reason], [false, 'inbound_wrong_connection']);

  const failedProbe = await verifyInboundExecution({ connectionId: 'conn_a', requestStudio: answer({ ok: true, result: { connection_id: 'conn_a', result: { execution: { ok: false, reason: 'exec_timeout' } } } }) });
  assert.deepEqual([failedProbe.verified, failedProbe.reason], [false, 'exec_timeout']);

  const refused = (status, error) => async () => { const e = new Error('x'); e.status = status; if (error) e.payload = { error }; throw e; };
  for (const [status, code, reason] of [
    [401, null, 'account_session_rejected'],
    [404, 'runtime_connection_not_found', 'connection_not_registered'],
    [403, 'runtime_credential_missing', 'inbound_credential_missing'],
    [403, 'runtime_operation_unsupported', 'inbound_operation_unsupported'],
    [403, 'transport_error', 'inbound_unreachable'],
    [403, 'terminal_runtime_unreachable', 'hosted_terminal_runtime_unreachable'],
    [0, null, 'hosted_unreachable'],
  ]) {
    const result = await verifyInboundExecution({ connectionId: 'conn_a', requestStudio: refused(status, code) });
    assert.deepEqual([result.verified, result.reason], [false, reason], `${status} ${code}`);
  }
  const none = await verifyInboundExecution({ requestStudio: async () => { throw new Error('must not be called'); } });
  assert.deepEqual([none.verified, none.reason], [false, 'connection_not_registered']);
});

test('upgrade-runtime stops, rebuilds the runtime and leaves pairing untouched; a failed build says why', async () => {
  const paired = pairedHome();
  const before = fs.readFileSync(path.join(paired.env.AGENTSAM_HOME, 'machine.json'), 'utf8');
  const runs = [];
  const make = (installCode) => options(paired, {
    fetchImpl: async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } }),
    runRuntimeImpl: async (args) => { runs.push(args.join(' ')); return args[0] === 'install' ? installCode : 0; },
  });
  const ok = make(0);
  assert.equal(await runRemote(['upgrade-runtime'], ok.options), 0);
  assert.deepEqual(runs, ['stop', 'install --yes']);
  assert.match(ok.output.join(''), /Runtime updated\. Run remote to reconnect/);
  assert.deepEqual(ok.calls, [], 'no account or enrollment call is made');
  assert.equal(fs.readFileSync(path.join(paired.env.AGENTSAM_HOME, 'machine.json'), 'utf8'), before, 'pairing is untouched');

  runs.length = 0;
  const bad = make(2);
  assert.equal(await runRemote(['upgrade-runtime'], bad.options), 2);
  assert.match(bad.output.join(''), /Go toolchain/);
  assert.match(bad.output.join(''), /left in place/);
});

test('an outdated runtime is told to upgrade with a command the consumer package actually has', async () => {
  const paired = pairedHome();
  const { options: opts, output } = options(paired, {
    verifyExecutionReadinessImpl: async () => ({ ready: false, stage: 'liveness', reason: 'daemon_outdated' }),
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
    studioRequestImpl: async () => ({ machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, name: 'example-mac', isActive: true, endpointUrl: 'https://device.example.test', status: 'online' }] }),
    managedTunnelStatePath: path.join(paired.home, 'none.json'),
  });
  await runRemote(['doctor'], opts);
  const text = output.join('');
  assert.match(text, /remote upgrade-runtime/);
  assert.doesNotMatch(text, /agentsam runtime install/);
  const help = [];
  await runRemote(['help'], { consumerRemote: true, write: (v) => help.push(v) });
  assert.match(help.join(''), /upgrade-runtime/);
});

test('doctor resolves hosted verification with session authority rather than the default API key', async () => {
  const state = pairedHome();
  const calls = [];
  const { options: opts } = options(state, {
    consumerRemote: false,
    probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
    authorityLoader: async (args) => {
      calls.push(args.browserSessionOnly === true);
      return args.browserSessionOnly ? { value: 'session', kind: 'agentsam_local_studio_session' }
        : { value: 'api-key', kind: 'agentsam_api_key' };
    },
    studioRequestImpl: async () => ({ machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, isActive: true, endpointUrl: 'https://device.example.test', status: 'online' }] }),
    verifyInboundExecutionImpl: async ({ studioOptions }) => {
      assert.equal(studioOptions.authorityMode, 'session');
      const auth = await studioOptions.authorityLoader({ browserSessionOnly: true });
      assert.equal(auth.value, 'session');
      return { verified: true, durationMs: 3 };
    },
  });
  assert.equal(await runRemote(['doctor'], opts), 0);
  assert.ok(calls.includes(true));
});

test('selected foreground transport verifies once and does not verify again after stopping', async () => {
  const state = pairedHome();
  let probes=0;
  const { options:opts, output } = options(state,{
    runConnectImpl:async (_args, o)=>{
      o.onTransportSelected('cloudflare');
      await o.onTunnelRegistered();
      return 0;
    },
    verifyExecutionReadinessImpl:async()=>{ probes++; return { ready:true, stages:{ execution:{ok:true,duration_ms:1} } }; },
  });
  assert.equal(await runRemote(['start','--server',SERVER],opts),0);
  assert.equal(probes,1);
  assert.equal((output.join('').match(/Remote execution verified — AgentSam ran/g)||[]).length,1);
});
