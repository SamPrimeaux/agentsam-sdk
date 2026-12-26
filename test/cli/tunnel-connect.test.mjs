import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildTunnelCommand, providerById, startTunnel, TUNNEL_PROVIDERS } from '../../src/tunnel/providers.js';
import { runTunnelSession } from '../../src/tunnel/session.js';
import { readMachineConfig, writeMachineConfig, pairThisMachine } from '../../src/remote-control/machine-connection.js';
import { runRuntime } from '../../src/commands/runtime.js';

function fakeSpawn(lines, { exitAfter = 5 } = {}) {
  const calls = [];
  const spawn = (bin, args) => {
    calls.push({ bin, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => setImmediate(() => child.emit('exit', 0));
    setTimeout(() => { for (const l of lines) child.stderr.emit('data', l + '\n'); }, 1);
    setTimeout(() => child.emit('exit', 0), exitAfter);
    return child;
  };
  spawn.calls = calls;
  return spawn;
}

const healthy = async () => ({ status: 200, json: async () => ({ ok: true, service: 'agentsamd' }) });
const tmpHome = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agsm-home-'));
const okFetch = (log, body = {}, status = 200) => async (url, init) => {
  log.push({ url, init });
  return { status, json: async () => body };
};

test('every provider builds a command and ssh requires a target', () => {
  for (const p of TUNNEL_PROVIDERS.filter((x) => !x.needs)) {
    const cmd = buildTunnelCommand(p, { port: 18765 });
    assert.equal(cmd.bin, p.bin);
    assert.ok(cmd.args.length > 0);
  }
  assert.throws(() => buildTunnelCommand(providerById('ssh'), {}), /needs a server/);
  assert.throws(() => buildTunnelCommand(providerById('ssh'), { target: '-oProxyCommand=x' }), /does not look right/);
  assert.deepEqual(buildTunnelCommand(providerById('ssh'), { target: 'me@box', port: 18765 }).args.slice(-3), ['-R', '18765:127.0.0.1:18765', 'me@box']);
});

test('startTunnel finds each provider address in program output once', async () => {
  const seen = [];
  const spawn = fakeSpawn(['INF |  https://quiet-river-1234.trycloudflare.com  |', 'again https://quiet-river-1234.trycloudflare.com']);
  const t = startTunnel(providerById('cloudflare'), { port: 18765 }, { spawn, onUp: (u) => seen.push(u) });
  const config = spawn.calls[0].args[2];
  assert.equal(fs.readFileSync(config, 'utf8'), '{}\n');
  await t.done;
  assert.equal(fs.existsSync(config), false);
  assert.deepEqual(seen, ['https://quiet-river-1234.trycloudflare.com']);
  assert.deepEqual(spawn.calls[0].args, ['tunnel', '--config', config, '--no-autoupdate', '--url', 'http://127.0.0.1:18765']);
});

test('ssh announces its address after the short wait and tailscale url is recognised', async () => {
  const seen = [];
  const ssh = { ...providerById('ssh'), readyAfterMs: 2 };
  const t = startTunnel(ssh, { target: 'me@box', port: 18765 }, { spawn: fakeSpawn([], { exitAfter: 20 }), onUp: (u) => seen.push(u) });
  await t.done;
  assert.deepEqual(seen, ['http://127.0.0.1:18765']);
  assert.match('Available within your tailnet:\nhttps://mac.tail1234.ts.net/', providerById('tailscale').urlPattern);
});

test('session: public provider needs --yes when not interactive, and reports then clears the address', async () => {
  const home = tmpHome();
  writeMachineConfig({ server: 'https://studio.test', connectionId: 'conn_a', instanceId: 'tinst_a', credential: 'agsc_x', endpointUrl: 'http://127.0.0.1:18765' }, home, {});
  const out = []; const log = [];
  const refused = await runTunnelSession({ providerId: 'cloudflare', yes: false, interactive: false, write: (v) => out.push(v), home, env: {}, spawn: fakeSpawn([]), onSignal: false });
  assert.equal(refused, 1);
  assert.match(out.join(''), /--yes/);

  out.length = 0;
  const code = await runTunnelSession({
    providerId: 'cloudflare', yes: true, write: (v) => out.push(v), home, env: {}, onSignal: false,
    fetch: async (url, init) => {
      if (JSON.parse(init.body).tunnel) await new Promise((resolve) => setTimeout(resolve, 25));
      return okFetch(log)(url, init);
    },
    healthFetch: healthy, spawn: fakeSpawn(['https://abc-def.trycloudflare.com']),
  });
  assert.equal(code, 0);
  const bodies = log.map((l) => JSON.parse(l.init.body));
  assert.deepEqual(bodies[0].tunnel, { provider: 'cloudflare', publicUrl: 'https://abc-def.trycloudflare.com' });
  assert.equal(bodies[1].tunnel, null);
  assert.equal(log[0].init.headers.authorization, 'Bearer agsc_x');
  assert.match(out.join(''), /Tunnel address: https:\/\/abc-def/);
});

test('pairThisMachine saves the credential file and explains a used code', async () => {
  const home = tmpHome(); const log = [];
  const { cfg, file } = await pairThisMachine({ server: 'https://studio.test/some/path', code: 'agsm-AAAA-BBBB-CCCC', home, env: {}, fetch: okFetch(log, { connectionId: 'conn_z', instanceId: 'tinst_z', credential: 'agsc_z', runtimeToken: 'a'.repeat(64) }, 201) });
  assert.equal(cfg.server, 'https://studio.test');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(readMachineConfig(home, {}).credential, 'agsc_z');
  await assert.rejects(pairThisMachine({ server: 'https://studio.test', code: 'x', home: tmpHome(), env: {}, fetch: okFetch([], { error: 'machine_code_invalid_or_used' }, 400) }), /wrong, already used, or expired/);
});

test('runtime connect: local-only end to end, then disconnect', async () => {
  const home = tmpHome(); const out = []; const log = [];
  const fetch = (url, init) => String(url).endsWith('/api/machines/report')
    ? okFetch(log, {}, 200)(url,init)
    : okFetch(log, { connectionId: 'conn_q', instanceId: 'tinst_q', credential: 'agsc_q', runtimeToken: 'b'.repeat(64) }, 201)(url,init);
  let code = await runRuntime(['connect', '--server', 'https://studio.test', '--code', 'agsm-AAAA-BBBB-CCCC', '--local'], { write: (v) => out.push(v), home, env: {}, fetch, interactive: false });
  assert.equal(code, 0);
  assert.match(out.join(''), /Paired with https:\/\/studio.test/);
  assert.match(out.join(''), /Device paired\. Remote access is not enabled\./);
  assert.equal(JSON.parse(log.at(-1).init.body).tunnel, null, 'existing advertised endpoint must be cleared for local-only');
  assert.ok(readMachineConfig(home, {}));

  out.length = 0;
  code = await runRuntime(['disconnect', '--yes'], { write: (v) => out.push(v), home, env: {}, fetch: okFetch([]), interactive: false });
  assert.equal(code, 0);
  // Disconnect stops presence only; pairing/credential remain for reconnect.
  assert.equal(readMachineConfig(home, {}).connectionId, 'conn_q');
  assert.match(out.join(''), /Disconnected conn_q/);
  assert.match(out.join(''), /Pairing and credential remain saved/);
});

test('runtime connect: missing pieces tell you the exact flag; help is grouped', async () => {
  const out = [];
  const code = await runRuntime(['connect'], { write: (v) => out.push(v), home: tmpHome(), env: {}, interactive: false });
  assert.equal(code, 1);
  assert.match(out.join(''), /--server https:\/\//);
  out.length = 0;
  await runRuntime(['--help'], { write: (v) => out.push(v) });
  const help = out.join('');
  assert.ok(help.indexOf('Get started') < help.indexOf('Day to day') && help.indexOf('Day to day') < help.indexOf('When something is wrong'));
  out.length = 0;
  await runRuntime(['connect', '--help'], { write: (v) => out.push(v) });
  assert.match(out.join(''), /--via cloudflare \| tailscale \| ngrok/);
});

import { runConnect } from '../../src/commands/runtime-connect.js';

function remoteFixture(t) {
  const home = tmpHome();
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const log = [];
  writeMachineConfig({ server: 'https://studio.test', connectionId: 'conn_a', credential: 'test' }, home, {});
  const opts = { home, env: {}, write() {}, interactive: true, consumerRemote: true, fetch: okFetch(log), healthFetch: healthy,
    prompts: { select: () => assert.fail('unexpected setup'), text: () => assert.fail('unexpected URL prompt'), confirm: () => true },
    onSignal: false, managedTunnelStatePath: path.join(home, 'managed.json') };
  return { opts, log, saved: () => readMachineConfig(home, {}).remoteAccess };
}

test('remote restores a stable URL, rejects secrets, preserves it on failure and forgets on local-only', async t => {
  const { opts, log, saved } = remoteFixture(t);
  const args = address => ['--via', 'url', '--address', address];
  const address = 'https://mac.example.org';
  assert.equal(await runConnect(args(address), opts), 0);
  assert.equal(await runConnect([], opts), 0);
  assert.equal(log[0].init.body, log[1].init.body);
  assert.equal(await runConnect(args(address + '?token=private'), opts), 1);
  assert.equal(log.length, 2);
  assert.equal(await runConnect(args('https://other.example.org'), { ...opts, fetch: okFetch(log, {}, 403) }), 1);
  assert.deepEqual(saved(), { via: 'url', address });
  assert.equal(await runConnect(['--via', 'local'], opts), 0);
  assert.equal(saved(), null);
  assert.equal(JSON.parse(log.at(-1).init.body).tunnel, null);
});

test('remote restarts cloudflare with fresh address and asks before public exposure', async t => {
  const { opts, saved, log } = remoteFixture(t);
  let prompts = 0;
  opts.prompts.confirm = () => { prompts++; return true; };
  for (const name of ['first', 'next']) {
    const url = 'https://' + name + '.trycloudflare.com';
    assert.equal(await runConnect(name === 'first' ? ['--via','cloudflare'] : [], { ...opts, spawn: fakeSpawn([url]) }), 0);
    assert.equal(JSON.parse(log.at(-2).init.body).tunnel.publicUrl, url);
    assert.deepEqual(saved(), { via: 'cloudflare', port: 18765 });
  }
  assert.equal(prompts, 2);
});

test('managed tunnel retries temporary report failure and stops on revoked pairing', async t => {
  const { opts, log } = remoteFixture(t);
  const run = fetch => runTunnelSession({ ...opts, providerId: 'cloudflare', yes: true, heartbeatMs: 3,
    managedStatePath: opts.managedTunnelStatePath, fetch, spawn: fakeSpawn(['https://abc.trycloudflare.com'], { exitAfter: 60 }) });
  assert.equal(await run((...a) => okFetch(log, {}, log.length ? 200 : 503)(...a)), 0);
  assert.ok(log.length >= 3);
  log.length = 0;
  assert.equal(await run(okFetch(log, {}, 401)), 2);
  assert.equal(log.length, 1);
});

// The provider has exited; the remote controller owns the canonical offline
// report. A second clear from the lower layer would duplicate it.
test('foreground tunnel delegates offline report exactly once on signal', async () => {
  const home = tmpHome();
  writeMachineConfig({ server:'https://studio.test', connectionId:'conn_once', instanceId:'tinst_once', credential:'agsc_x', endpointUrl:'http://127.0.0.1:18765' }, home, {});
  const bodies=[]; let cleared=0; let registered=0;
  const output=[];
  const code=await runTunnelSession({providerId:'cloudflare',yes:true,home,env:{},write:v=>output.push(v),
    healthFetch: healthy, spawn:fakeSpawn(['https://one.trycloudflare.com'],{exitAfter:50}),
    fetch:async (_url,init)=>{ bodies.push(JSON.parse(init.body)); return {status:200,json:async()=>({ok:true})}; },
    onRegistered:async()=>{ registered++; process.emit('SIGINT'); process.emit('SIGINT'); },
    onRemoteShutdown:async()=>{ cleared++; return {markedOffline:true}; },
  });
  assert.equal(code,0);
  assert.equal(registered,1);
  assert.equal(cleared,1);
  assert.equal(bodies.filter(body=>body.tunnel===null).length,0,'offline report is owned by onRemoteShutdown');
  assert.match(output.join(''),/Stopping foreground transport/);
});

test('unhealthy quick tunnel never replaces or clears a registered address', async t => {
  const { opts, log } = remoteFixture(t);
  const output = [];
  const code = await runTunnelSession({ ...opts, providerId: 'cloudflare', yes: true,
    managedStatePath: opts.managedTunnelStatePath, healthTimeoutMs: 20, healthRetryMs: 2,
    healthFetch: async () => ({ status: 404 }), write: v => output.push(v),
    spawn: fakeSpawn(['https://broken.trycloudflare.com'], { exitAfter: 100 }) });
  assert.equal(code, 2);
  assert.equal(log.length, 0, 'no report or clear for unverified candidate');
  assert.match(output.join(''), /Existing registered endpoint unchanged/);
});

test('quick tunnel retries public health before publishing, with no credential sent to candidate', async t => {
  const { opts, log } = remoteFixture(t);
  let attempts = 0;
  const code = await runTunnelSession({ ...opts, providerId: 'cloudflare', yes: true,
    healthRetryMs: 2, healthTimeoutMs: 100, healthFetch: async (url, init) => {
      assert.equal(url, 'https://ready.trycloudflare.com/health');
      assert.equal(init.redirect, 'error');
      assert.equal(init.headers, undefined);
      assert.equal(log.length, 0);
      attempts++;
      return attempts === 1 ? { status: 404 } : healthy();
    },
    spawn: fakeSpawn(['https://ready.trycloudflare.com'], { exitAfter: 60 }) });
  assert.equal(code, 0);
  assert.equal(attempts, 2);
  assert.equal(JSON.parse(log[0].init.body).tunnel.publicUrl, 'https://ready.trycloudflare.com');
  assert.equal(JSON.parse(log[1].init.body).tunnel, null);
});
