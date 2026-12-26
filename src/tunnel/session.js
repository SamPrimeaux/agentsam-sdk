/**
 * Run one tunnel from start to Ctrl+C, in plain language. Shared by
 * `agentsam tunnel start` and `agentsam runtime connect`.
 */
import { confirm, isCancel } from '@clack/prompts';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { findOnPath, providerById, startTunnel } from './providers.js';
import { readMachineConfig, reportMachine } from '../remote-control/machine-connection.js';

const line = (write, text = '') => write(`${text}\n`);

// A printed quick-tunnel URL is not proof of daemon reachability.
async function verifyHealth(url, { fetchImpl, signal, timeoutMs, retryMs }) {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]);
  while (!deadline.aborted) {
    try {
      const res = await fetchImpl(new URL('/health', url).href, {
        method: 'GET', redirect: 'error', signal: AbortSignal.any([deadline, AbortSignal.timeout(4000)]),
      });
      if (res.status === 200) {
        const body = await res.json();
        if (!deadline.aborted && body?.ok === true && body.service === 'agentsamd') return true;
      } else await res.body?.cancel?.();
    } catch { /* transient DNS, readiness, or HTTP failure */ }
    try { await sleep(retryMs, undefined, { signal: deadline }); } catch { break; }
  }
  return false;
}

/** Returns an exit code: 0 stopped normally, 1 bad input, 2 could not run. */
export async function runTunnelSession({
  providerId, port, target, remotePort, yes = false, interactive = false,
  write = (v) => process.stdout.write(v), env = process.env, home, fetch: fetchImpl,
  healthFetch = globalThis.fetch, healthTimeoutMs = 45000, healthRetryMs = 1000,
  spawn, announceOnly = false, onSignal = true, confirmFn = confirm, managedStatePath, onRegistered, onRemoteShutdown, heartbeatMs = 30000, connectionId, instanceId, server,
} = {}) {
  const provider = providerById(providerId);
  if (!provider) { line(write, `  I don't know a tunnel called "${providerId}". Run: agentsam tunnel providers`); return 1; }
  if (!findOnPath(provider.bin, env) && !spawn) {
    line(write, `  ${provider.label} is not installed on this computer, so I can't start it.`);
    line(write, `  To install it: ${provider.install}`);
    return 2;
  }

  if (provider.visibility === 'public') {
    line(write, `  Heads up: ${provider.label} gives this computer an address on the open internet.`);
    line(write, '  Anyone who finds the address can reach the AgentSam service on it; every request still needs');
    line(write, '  this machine\'s secret token, but you should only leave it running while you need it.');
    if (!yes) {
      if (!interactive) { line(write, '  Run again with --yes to confirm you want this.'); return 1; }
      const ok = await confirmFn({ message: 'Make this computer reachable on the internet?', initialValue: false });
      if (isCancel(ok) || ok !== true) { line(write, '  Okay, nothing was started.'); return 0; }
    }
  }

  const cfg = readMachineConfig(home, env, connectionId ? { connectionId } : instanceId ? { instanceId } : server ? { server } : undefined);
  let session;
  let address = null;
  let registration;
  let registered = false;
  let keptEndpoint = null;
  let stopped = false;
  const healthAbort = new AbortController();
  let heartbeat;
  let failures = 0;
  const reportable = (url) => cfg && /^https:\/\//i.test(url || '');
  let managedState = null;
  const writeManagedState = (value) => {
    if (!managedStatePath) return;
    fs.mkdirSync(path.dirname(managedStatePath), { recursive: true, mode: 0o700 });
    const temporary = `${managedStatePath}.tmp-${process.pid}`;
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(temporary, managedStatePath);
    try { fs.chmodSync(managedStatePath, 0o600); } catch { /* platform may not support chmod */ }
  };
  const up = async (url) => {
    if (provider.verifyHealth) {
      line(write, '  Checking public daemon reachability…');
      const healthy = await verifyHealth(url, { fetchImpl: healthFetch, signal: healthAbort.signal, timeoutMs: healthTimeoutMs, retryMs: healthRetryMs });
      if (!healthy || stopped) {
        if (!stopped) {
          line(write, '  Public daemon health failed. Existing registered endpoint unchanged.');
          session.stop();
        }
        return;
      }
    }
    address = url;
    if (managedState) writeManagedState({ ...managedState, address });
    line(write, `  Tunnel address: ${url}`);
    if (reportable(url)) {
      const publish = async () => {
        const current = readMachineConfig(home, env, { connectionId: cfg.connectionId });
        if (!current || current.credential !== cfg.credential || current.connectionId !== cfg.connectionId ||
            current.server !== cfg.server) {
          line(write, '  Pairing changed. Stopping tunnel.');
          session.stop();
          return;
        }
        try {
          const reply = await reportMachine(cfg, { tunnel: { provider: provider.id, publicUrl: url }, fetch: fetchImpl, home, env });
          if (reply?.keptEndpoint) {
            keptEndpoint = reply.keptEndpoint;
            line(write, `  This computer already has a permanent address: ${keptEndpoint}`);
            line(write, '  Keeping it. The temporary tunnel is not needed, so it is being stopped.');
            session.stop();
            return;
          }
          const firstReport = !registered;
          const recovering = failures > 0;
          registered = true;
          failures = 0;
          if (firstReport) {
            line(write, '  ✓ Address registered · remote reachability not yet verified.');
            if (!stopped) {
              try { await onRegistered?.(); }
              catch { line(write, '  Could not finish connection verification. Run remote doctor.'); }
            }
          } else if (recovering) line(write, '  ✓ Machine reporting restored.');
        } catch (error) {
          if (!managedStatePath || [401, 403, 404, 410].includes(error.status)) {
            line(write, '  Could not register the tunnel: ' + error.message);
            failures++;
            if (managedStatePath) session.stop();
            return;
          }
          failures++;
          line(write, '  Machine report failed. Retrying…');
        }
        if (!stopped && managedStatePath) {
          const delay = failures ? Math.min(heartbeatMs, 1000 * 2 ** Math.min(5, failures - 1)) : heartbeatMs;
          heartbeat = setTimeout(() => { registration = publish(); }, delay);
        }
      };
      await publish();
      if (keptEndpoint) return;
    } else if (cfg) {
      line(write, '  This address is only for the machine at the other end, so Local Studio was not told about it.');
    } else {
      line(write, '  This computer is not connected to a Local Studio yet. Run: agentsam runtime connect');
    }
    if (!announceOnly && !stopped) line(write, '  Press Ctrl+C to stop.');
  };

  line(write, '  Starting ' + provider.label + '…');
  try {
    session = startTunnel(provider, { port, target, remotePort }, { spawn, env, onUp: (url) => { registration = up(url); } });
    if (managedStatePath && session.pid) {
      managedState = { schema: 'agentsam.remote-tunnel.v1', provider: provider.id, pid: session.pid, bin: session.command.bin, args: session.command.args, started_at: new Date().toISOString() };
      writeManagedState(managedState);
    }
  } catch (error) {
    if (session) {
      session.stop();
      try { await session.done; } catch { /* preserve the state-write/start error */ }
    }
    line(write, '  ' + error.message);
    return 1;
  }
  // Stop the child and heartbeat immediately; settle in-flight registration
  // before clearing the hosted endpoint, so a late report cannot restore it.
  // The offline report is owned by onRemoteShutdown when supplied, otherwise
  // by this session. Never call both for the same shutdown.
  let shuttingDown = false;
  const onSig = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    stopped = true;
    healthAbort.abort();
    clearTimeout(heartbeat);
    line(write, '  Stopping foreground transport…');
    session.stop();
  };
  if (onSignal) { process.on('SIGINT', onSig); process.on('SIGTERM', onSig); }
  let code;
  try { code = await session.done; }
  catch (error) { line(write, `  ${error.message}`); code = 2; }
  finally {
    stopped = true;
    healthAbort.abort();
    clearTimeout(heartbeat);
    if (onSignal) { process.off('SIGINT', onSig); process.off('SIGTERM', onSig); }
    if (managedStatePath && managedState) {
      const current = (() => { try { return JSON.parse(fs.readFileSync(managedStatePath, 'utf8')); } catch { return null; } })();
      if (current?.pid === managedState.pid) { try { fs.unlinkSync(managedStatePath); } catch { /* already cleared */ } }
    }
  }

  await registration;
  if (keptEndpoint) return 0;
  let offlineFailed = false;
  if (registered) {
    try {
      if (onRemoteShutdown) {
        const result = await onRemoteShutdown(shuttingDown ? 'sigint' : 'transport_exit');
        offlineFailed = result?.markedOffline === false;
      } else {
        await reportMachine(cfg, { tunnel: null, fetch: fetchImpl, home, env });
      }
    } catch {
      offlineFailed = true;
      line(write, '  ○ Transport stopped locally; hosted endpoint could not be cleared.');
    }
  }
  if (!shuttingDown) line(write, address ? '  Tunnel stopped.' : `  ${provider.label} stopped before it gave an address (exit ${code}).`);
  if (offlineFailed) return 2;
  if (shuttingDown) return 0;
  return address && (!managedStatePath || !reportable(address) || (registered && !failures)) ? (code || 0) : (code || 2);
}
