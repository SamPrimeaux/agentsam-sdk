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
      verifyExecutionReadinessImpl: async () => ({ ready: true, durationMs: 12 }),
      ...extra,
    },
  };
}

test('returning customer: one command restores the session, recognizes the device, verifies, connects and proves readiness', async () => {
  const state = pairedHome();
  const { options: opts, output, calls } = options(state);
  assert.equal(await runRemote(['start', '--server', SERVER], opts), 0);
  const text = output.join('').replace(/\x1b\[[0-9;]*m/g, '');
  const order = ['Signed in — Example · session restored', 'Device recognized — example-mac · tinst_example_mac', 'Runtime credential verified', 'Connecting your device', 'Presence confirmed', 'Ready to execute', 'Device   example-mac · tinst_example_mac', 'Account  Example', 'Version  agentsam-rc 9.9.9', 'Next'];
  let at = -1;
  for (const fragment of order) {
    const found = text.indexOf(fragment);
    assert.ok(found > at, `"${fragment}" appears, in order (after ${at}): \n${text}`);
    at = found;
  }
  assert.deepEqual(calls, ['/api/sdk/context', 'setup', 'connect'], 'no device list, no enrollment');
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
  assert.match(text, /Not ready to execute: the local runtime \(agentsamd\) is not running/);
  assert.doesNotMatch(text, /Ready to execute/);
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
  assert.deepEqual(calls, ['/api/sdk/context', 'setup']);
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
  for (const [ready, code] of [[{ ready: true, durationMs: 5 }, 0], [{ ready: false, reason: 'runtime_token_rejected' }, 2]]) {
    const output = [];
    const result = await runRemote(['doctor'], {
      consumerRemote: true, ...state, write: (value) => output.push(value),
      probeAgentsamdImpl: async () => ({ ok: true, url: 'http://127.0.0.1:18765/health' }),
      studioRequestImpl: async () => ({ machines: [{ connectionId: 'conn_example', instanceId: INSTANCE, name: 'example-mac', isActive: true, endpointUrl: 'https://device.example.test', status: 'online' }] }),
      authorityLoader: async () => ({ value: 'session', kind: 'agentsam_local_studio_session' }),
      managedTunnelStatePath: path.join(state.home, 'none.json'),
      verifyExecutionReadinessImpl: async () => ready,
    });
    assert.equal(result, code);
    assert.match(output.join(''), ready.ready ? /Execution\s+ready/ : /Execution\s+not ready · the running runtime holds a different token/);
  }
});

// -- readiness against a stand-in daemon speaking the real /v1/exec contract --
function daemon(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => handler(request, body, response));
    }).listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

test('readiness sends the runtime token only as a header and requires the echoed nonce', async () => {
  const state = pairedHome();
  const seen = [];
  const { server, port } = await daemon((request, body, response) => {
    const payload = JSON.parse(body);
    seen.push({ url: request.url, token: request.headers['x-agentsamd-token'], payload });
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ ok: true, exit_code: 0, stdout: payload.args.at(-1) }));
  });
  try {
    const env = { ...state.env, AGENTSAMD_LISTEN: `127.0.0.1:${port}` };
    const result = await verifyExecutionReadiness({ home: state.home, env });
    assert.equal(result.ready, true);
    assert.equal(seen[0].url, '/v1/exec');
    assert.equal(seen[0].token, 'a'.repeat(64));
    assert.doesNotMatch(JSON.stringify(result), /a{64}/);
    assert.doesNotMatch(JSON.stringify(seen[0].payload), /a{64}/);
  } finally { server.close(); }
});

test('readiness distinguishes missing token, unreachable daemon, rejected token and a daemon that does not execute', async () => {
  const state = pairedHome();
  assert.equal((await verifyExecutionReadiness({ home: state.home, env: { ...state.env, AGENTSAMD_LISTEN: '127.0.0.1:1' } })).reason, 'daemon_unreachable');
  fs.rmSync(path.join(state.home, '.agentsam', 'agentsamd.token'));
  assert.equal((await verifyExecutionReadiness({ home: state.home, env: state.env })).reason, 'runtime_token_missing');
  writeRuntimeToken('b'.repeat(64), state.home, state.env);
  for (const [status, body, reason] of [[401, { error: 'auth_required' }, 'runtime_token_rejected'], [200, { ok: true, stdout: 'wrong' }, 'exec_output_mismatch'], [200, { ok: false, exit_code: 1 }, 'exec_status_200']]) {
    const { server, port } = await daemon((_request, _body, response) => { response.statusCode = status; response.setHeader('content-type', 'application/json'); response.end(JSON.stringify(body)); });
    try {
      const result = await verifyExecutionReadiness({ home: state.home, env: { ...state.env, AGENTSAMD_LISTEN: `127.0.0.1:${port}` } });
      assert.equal(result.ready, false);
      assert.equal(result.reason, reason);
    } finally { server.close(); }
  }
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
