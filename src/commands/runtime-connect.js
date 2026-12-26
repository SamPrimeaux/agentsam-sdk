/**
 * agentsam runtime connect | disconnect
 *
 * Connects this machine/runtime to an AgentSam host: pair it with a one-time
 * code, then (optionally) make it reachable from outside through a tunnel.
 * Every step can be answered by prompt or by flag.
 */
import { usageError } from '@inneranimalmedia/agentsam-errors';
import { cancel, confirm, intro, isCancel, outro, select, text } from '@clack/prompts';
import {
  DEFAULT_DAEMON_ADDRESS, normalizeServer, pairThisMachine, readMachineConfig, writeMachineConfig, reportMachine,
} from '../remote-control/machine-connection.js';
import { DEFAULT_LOCAL_PORT, TUNNEL_PROVIDERS, detectProviders, providerById } from '../tunnel/providers.js';
import { runTunnelSession } from '../tunnel/session.js';

const line = (write, v = '') => write(`${v}\n`);

export function parseConnectFlags(args = []) {
  const flags = {};
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('--')) continue;
    const [key, inline] = arg.slice(2).split('=');
    const boolean = ['yes', 'json', 'local'].includes(key);
    flags[key] = boolean ? true : (inline ?? args[++i]);
  }
  return flags;
}

export const CONNECT_HELP = `
  Connect this runtime to AgentSam

  agentsam runtime connect
      Walks you through it. You'll need the address of your AgentSam host and a
      pairing code (Settings → Machines & Runtimes → Add machine).

  Or in one line:
  agentsam runtime connect --server https://your-studio --code agsm-XXXX-XXXX-XXXX
      Add --via <how> to also make this machine reachable from outside:
        --via cloudflare | tailscale | ngrok    needs that program installed
        --via ssh --target you@your-server      reach it from a server you own
        --via url --address https://…           use an address you already have
      Leave --via off to keep the runtime endpoint private to this machine.
      Add --yes to skip questions.

  agentsam runtime disconnect
      Stop remote presence for the selected connection. The pairing and its
      credential stay saved, so reconnecting resumes without re-pairing.
      Use agentsam remote --logout to revoke and remove a pairing.
`;

async function ask(promptFn, options) {
  const answer = await promptFn(options);
  if (isCancel(answer)) { cancel('Cancelled. Nothing was changed.'); return undefined; }
  return answer;
}

export async function runConnect(args = [], options = {}) {
  const flags = parseConnectFlags(args);
  if (!flags.json) return runConnectCommand(args, options);
  let transport = null;
  const code = await runConnectCommand(args, { ...options, interactive: false, write: () => {},
    onTransportSelected(via) { transport = via; options.onTransportSelected?.(via); } });
  (options.write || ((v) => process.stdout.write(v)))(JSON.stringify({
    schema: 'agentsam.runtime.connect.v1', ok: code === 0, exit_code: code, transport,
    verification: 'Connection setup is not remote execution proof. Run remote doctor.',
  }, null, 2) + '\n');
  return code;
}

async function runConnectCommand(args = [], options = {}) {
  const write = options.write || ((v) => process.stdout.write(v));
  const env = options.env || process.env;
  const flags = parseConnectFlags(args);
  const scopedPort = env.AGENTSAM_RC_PROFILE ? Number(String(env.AGENTSAMD_LISTEN || '').split(':').at(-1)) : null;
  const localPort = scopedPort || DEFAULT_LOCAL_PORT;
  if (scopedPort && flags.port && Number(flags.port) !== scopedPort) throw usageError('The selected tunnel port does not match this pairing listener.', { command: 'agentsam runtime connect' });
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const prompts = { text, select, confirm, ...(options.prompts || {}) };
  const ctx = { home: options.home, fetch: options.fetch, env };
  if (interactive && !flags.json && !options.consumerRemote) intro('Connect this runtime to AgentSam');

  // 1. Pair (skip when already paired and no new code given). Selectors pick
  // which of this computer's pairings this run acts on; a new --code for a
  // different host adds a pairing beside the existing ones.
  const selector = flags.connection ? { connectionId: flags.connection }
    : flags['instance-id'] ? { instanceId: flags['instance-id'] }
    : flags.server ? { server: flags.server } : null;
  let cfg = readMachineConfig(ctx.home, env, selector || undefined);
  if (cfg && !flags.code) {
    if (!options.consumerRemote) line(write, `  Pairing saved for ${cfg.server}. (Use --code to pair with a different AgentSam host.)`);
  } else {
    if (options.consumerRemote && !flags.code) { line(write, '  Pairing was not saved. Run AgentSam Remote again.'); return 2; }
    let server = flags.server || cfg?.server || env.AGENTSAM_SERVER;
    let code = flags.code;
    if (!server) {
      if (!interactive) { line(write, '  I need the address of your AgentSam host: --server https://your-studio'); return 1; }
      server = await ask(prompts.text, { message: 'What is the address of your AgentSam host?', placeholder: 'https://agentsam.example.com', validate: (v) => { try { normalizeServer(v); } catch (e) { return e.message; } } });
      if (server === undefined) return 1;
    }
    if (!code) {
      if (!interactive) { line(write, '  I need a pairing code: --code agsm-XXXX-XXXX-XXXX\n  Make one in AgentSam → Settings → Machines & Runtimes → Add machine.'); return 1; }
      code = await ask(prompts.text, { message: 'Pairing code (from AgentSam Machines & Runtimes → Add machine)', placeholder: 'agsm-XXXX-XXXX-XXXX', validate: (v) => (String(v || '').trim() ? undefined : 'Paste the code from AgentSam Machines & Runtimes') });
      if (code === undefined) return 1;
    }
    try {
      const paired = await pairThisMachine({ server, code, endpointUrl: flags.endpoint || DEFAULT_DAEMON_ADDRESS, ...ctx });
      cfg = paired.cfg;
      line(write, `  ✓ Paired with ${cfg.server}`);
      line(write, `  ✓ Runtime token installed at ${paired.tokenFile}`);
      line(write, '  If agentsamd expose is already running, restart it to load the new machine credentials.');
    } catch (error) {
      line(write, `  ✕ ${error.message}`);
      return 1;
    }
  }

  // 2. How should it be reached?
  let via = flags.via ? String(flags.via).toLowerCase() : (flags.local ? 'local' : undefined);
  // Only the interactive standalone command restores a previous selection.
  const saved = options.consumerRemote && interactive && !flags.yes && !via &&
    !flags.address && !flags.port && !flags.target && !flags['remote-port'] && cfg.remoteAccess;
  if (saved && ['url', 'cloudflare', 'ngrok', 'tailscale'].includes(saved.via)) {
    via = saved.via;
    line(write, '  Restoring ' + via + ' for this paired device. Use --via to change it.');
  } else if (options.consumerRemote && interactive && !flags.yes && !via && !flags.address && !flags.port &&
      !flags.target && !flags['remote-port'] && cfg.remoteAccess === null) {
    // An explicit earlier "only on this machine" choice (stored as null, never
    // absent) is restored, so a returning customer is not asked again.
    via = 'local';
    line(write, '  Restoring local-only access for this paired device. Use --via to change it.');
  }
  const remember = (remoteAccess) => {
    if (!options.consumerRemote) return;
    const current = readMachineConfig(ctx.home, env, { connectionId: cfg.connectionId });
    if (!current || current.connectionId !== cfg.connectionId || current.server !== cfg.server ||
        current.credential !== cfg.credential) return;
    writeMachineConfig({ ...current, remoteAccess }, ctx.home, env);
  };
  if (!via && interactive && !flags.yes) {
    const found = detectProviders({ env });
    via = await ask(prompts.select, {
      message: 'Where will you use this machine from?',
      options: [
        { value: 'local', label: 'Only on this machine', hint: 'nothing is opened to the network' },
        ...found.map((p) => ({ value: p.id, label: p.label, hint: `${p.installed ? 'installed' : 'not installed'} · ${p.visibility === 'public' ? 'public address' : 'private'}` })),
        { value: 'url', label: 'An address I already have', hint: 'you run your own tunnel, VPN or proxy' },
      ],
    });
    if (via === undefined) return 1;
  }
  via = via || 'local';
  options.onTransportSelected?.(via);

  let outcome = 'Device paired. Remote access is not enabled.';
  if (via === 'url') {
    let address = flags.address || saved?.address;
    if (!address && interactive) address = await ask(prompts.text, { message: 'The https address that reaches this machine', placeholder: 'https://my-machine.example.com' });
    if (!address || !/^https:\/\//i.test(address)) { line(write, '  The address must start with https://   (--address https://…)'); return 1; }
    let endpoint;
    try { endpoint = new URL(address); } catch { return 1; }
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
      line(write, '  Use an HTTPS endpoint without credentials, query parameters or fragments.');
      return 1;
    }
    address = endpoint.href.replace(/\/$/, '');
    try { await reportMachine(cfg, { tunnel: { provider: 'url', publicUrl: address }, fetch: ctx.fetch, home: ctx.home, env }); }
    catch (error) { line(write, `  ✕ ${error.message}`); return 1; }
    const ephemeral = /(^|\.)trycloudflare\.com$/i.test(endpoint.hostname);
    remember(ephemeral ? { via: 'cloudflare' } : { via, address });
    outcome = `AgentSam will reach this machine at ${address}.`;
  } else if (via !== 'local') {
    const provider = providerById(via);
    if (!provider) { line(write, `  I don't know "${via}". Choose one of: local, url, ${TUNNEL_PROVIDERS.map((p) => p.id).join(', ')}`); return 1; }
    let target = flags.target;
    if (provider.needs?.includes('target') && !target && interactive) {
      target = await ask(prompts.text, { message: 'Which server should reach this machine? (user@host)', placeholder: 'you@your-server.example.com' });
      if (target === undefined) return 1;
    }
    line(write, '');
    const code = await runTunnelSession({
      onRegistered: () => { remember({ via, port: Number(flags.port || saved?.port || localPort) }); return options.onTunnelRegistered?.(); },
      onRemoteShutdown: options.onRemoteShutdown,
      connectionId: cfg.connectionId,
      providerId: provider.id, port: Number(flags.port || saved?.port || localPort), target, remotePort: flags['remote-port'],
      yes: Boolean(flags.yes), interactive, write, env, home: ctx.home, fetch: ctx.fetch, healthFetch: options.healthFetch, spawn: options.spawn, onSignal: options.onSignal ?? true, managedStatePath: options.managedTunnelStatePath, confirmFn: prompts.confirm,
    });
    if (interactive && !flags.json) outro(code === 0 ? 'Remote transport stopped.' : 'Remote transport stopped · see diagnostics above.');
    return code;
  }

  if (via === 'local') {
    // A local-only selection also clears any previously advertised address.
    // Do not claim local-only remote state if the server could not confirm it.
    try {
      await reportMachine(cfg, { tunnel: null, fetch: ctx.fetch, home: ctx.home, env });
      remember(null);
    } catch {
      line(write, '  ○ Local runtime remains available, but AgentSam could not confirm the endpoint was cleared. Run remote doctor.');
      return 2;
    }
  }
  line(write, `  ✓ ${outcome}`);
  if (via === 'local') line(write, '  Stop any separately running tunnel to disable its network exposure.');
  line(write, '  Manage it in AgentSam: Settings → Machines & Runtimes.');
  if (interactive && !flags.json) outro(via === 'local' ? 'Paired · local access only' : 'Device endpoint registered');
  return 0;
}

export async function runDisconnect(args = [], options = {}) {
  const flags = parseConnectFlags(args);
  if (!flags.json) return runDisconnectCommand(args, options);
  const code = await runDisconnectCommand(args, { ...options, interactive: false, write: () => {} });
  (options.write || ((v) => process.stdout.write(v)))(JSON.stringify({
    schema: 'agentsam.runtime.disconnect.v1', ok: code === 0, exit_code: code,
  }, null, 2) + '\n');
  return code;
}

async function runDisconnectCommand(args = [], options = {}) {
  const write = options.write || ((v) => process.stdout.write(v));
  const flags = parseConnectFlags(args);
  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  const cfg = readMachineConfig(options.home, options.env,
    flags.connection ? { connectionId: flags.connection } : flags['instance-id'] ? { instanceId: flags['instance-id'] } : flags.server ? { server: flags.server } : undefined);
  if (!cfg) { line(write, '  This machine is not connected to an AgentSam host.'); return 0; }
  if (!flags.yes) {
    if (!interactive) { line(write, '  Run again with --yes to disconnect.'); return 1; }
    const ok = await (options.prompts?.confirm || confirm)({ message: `Disconnect remote presence for ${cfg.connectionId} (${cfg.server})? The pairing stays saved.`, initialValue: false });
    if (isCancel(ok) || ok !== true) { line(write, '  Okay, nothing changed.'); return 0; }
  }
  // Disconnect stops presence only: clear the registered endpoint, keep the
  // pairing and credential so reconnect resumes without re-pairing. Logout
  // (agentsam remote --logout) is the operation that revokes and removes.
  if (!options.presenceAlreadyStopped) {
    try { await reportMachine(cfg, { tunnel: null, fetch: options.fetch, home: options.home, env: options.env }); }
    catch {
      line(write, '  ○ AgentSam could not confirm the registered endpoint was cleared. Retry disconnect or inspect remote doctor.');
      return 2;
    }
  }
  line(write, `  ✓ Disconnected ${cfg.connectionId} from ${cfg.server}. Remote presence is off.`);
  line(write, '  Pairing and credential remain saved on this computer; reconnect resumes without re-pairing.');
  line(write, '  To revoke and remove this pairing instead: agentsam remote --logout');
  return 0;
}
