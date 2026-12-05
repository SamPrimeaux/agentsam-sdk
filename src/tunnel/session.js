/**
 * Run one tunnel from start to Ctrl+C, in plain language. Shared by
 * `agentsam tunnel start` and `agentsam runtime connect`.
 */
import { confirm, isCancel } from '@clack/prompts';
import { findOnPath, providerById, startTunnel } from './providers.js';
import { readMachineConfig, reportMachine } from '../lib/machine-connection.js';

const line = (write, text = '') => write(`${text}\n`);

/** Returns an exit code: 0 stopped normally, 1 bad input, 2 could not run. */
export async function runTunnelSession({
  providerId, port, target, remotePort, yes = false, interactive = false,
  write = (v) => process.stdout.write(v), env = process.env, home, fetch: fetchImpl,
  spawn, announceOnly = false, onSignal = true, confirmFn = confirm,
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
  const reportable = (url) => cfg && /^https:\/\//i.test(url || '');
  const up = async (url) => {
    address = url;
    line(write, `  ✓ Reachable at ${url}`);
    if (reportable(url)) {
      try { await reportMachine(cfg, { tunnel: { provider: provider.id, publicUrl: url }, fetch: fetchImpl }); line(write, '  ✓ Local Studio now knows this address (Settings → Machines & Runtimes).'); }
      catch (error) { line(write, `  ○ Could not tell Local Studio the address: ${error.message}`); }
    } else if (cfg) {
      line(write, '  This address is only for the machine at the other end, so Local Studio was not told about it.');
    } else {
      line(write, '  This computer is not connected to a Local Studio yet. Run: agentsam runtime connect');
    }
    if (!announceOnly) line(write, '  Press Ctrl+C to stop.');
  };

  try {
    session = startTunnel(provider, { port, target, remotePort }, { spawn, env, onUp: up });
  } catch (error) {
    line(write, `  ${error.message}`);
    return 1;
  }
  line(write, `  Starting ${provider.label}…`);

  const onSig = () => session.stop();
  if (onSignal) { process.once('SIGINT', onSig); process.once('SIGTERM', onSig); }
  let code;
  try { code = await session.done; }
  catch (error) { line(write, `  ${error.message}`); code = 2; }
  finally { if (onSignal) { process.off('SIGINT', onSig); process.off('SIGTERM', onSig); } }

  if (address && reportable(address)) {
    try { await reportMachine(cfg, { tunnel: null, fetch: fetchImpl }); } catch { /* best effort */ }
  }
  line(write, address ? '  Tunnel stopped.' : `  ${provider.label} stopped before it gave an address (exit ${code}).`);
  return address ? 0 : (code || 2);
}
