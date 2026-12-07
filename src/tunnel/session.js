/**
 * Run one tunnel from start to Ctrl+C, in plain language. Shared by
 * `agentsam tunnel start` and `agentsam runtime connect`.
 */
import { confirm, isCancel } from '@clack/prompts';
import fs from 'node:fs';
import path from 'node:path';
import { findOnPath, providerById, startTunnel } from './providers.js';
import { readMachineConfig, reportMachine } from '../lib/machine-connection.js';

const line = (write, text = '') => write(`${text}\n`);

/** Returns an exit code: 0 stopped normally, 1 bad input, 2 could not run. */
export async function runTunnelSession({
  providerId, port, target, remotePort, yes = false, interactive = false,
  write = (v) => process.stdout.write(v), env = process.env, home, fetch: fetchImpl,
  spawn, announceOnly = false, onSignal = true, confirmFn = confirm, managedStatePath,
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

  const cfg = readMachineConfig(home, env);
  let session;
  let address = null;
  let registration;
  let registered = false;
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
    address = url;
    if (managedState) writeManagedState({ ...managedState, address });
    line(write, `  Tunnel address: ${url}`);
    if (reportable(url)) {
      try {
        await reportMachine(cfg, { tunnel: { provider: provider.id, publicUrl: url }, fetch: fetchImpl });
        registered = true;
        line(write, '  ✓ Address reported. Check the connection in Settings → Machines & Runtimes.');
      }
      catch (error) { line(write, `  ○ Could not tell Local Studio the address: ${error.message}`); }
    } else if (cfg) {
      line(write, '  This address is only for the machine at the other end, so Local Studio was not told about it.');
    } else {
      line(write, '  This computer is not connected to a Local Studio yet. Run: agentsam runtime connect');
    }
    if (!announceOnly) line(write, '  Press Ctrl+C to stop.');
  };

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
  line(write, '  Starting ' + provider.label + '…');

  const onSig = () => session.stop();
  if (onSignal) { process.once('SIGINT', onSig); process.once('SIGTERM', onSig); }
  let code;
  try { code = await session.done; }
  catch (error) { line(write, `  ${error.message}`); code = 2; }
  finally {
    if (onSignal) { process.off('SIGINT', onSig); process.off('SIGTERM', onSig); }
    if (managedStatePath && managedState) {
      const current = (() => { try { return JSON.parse(fs.readFileSync(managedStatePath, 'utf8')); } catch { return null; } })();
      if (current?.pid === managedState.pid) { try { fs.unlinkSync(managedStatePath); } catch { /* already cleared */ } }
    }
  }

  await registration;
  if (registered) {
    try { await reportMachine(cfg, { tunnel: null, fetch: fetchImpl }); } catch { /* best effort */ }
  }
  line(write, address ? '  Tunnel stopped.' : `  ${provider.label} stopped before it gave an address (exit ${code}).`);
  return address ? 0 : (code || 2);
}
