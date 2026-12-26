/**
 * Tunnel providers. A tunnel makes the agentsamd on this computer reachable from
 * somewhere else. Cloudflare is one provider among several; each one is a row
 * here, so adding another needs no change to the commands that use it.
 *
 * A provider is { id, label, summary, visibility, bin, install, args(), urlPattern }:
 *   visibility  'public' (anyone with the address can reach the service port) or
 *               'private' (only your own devices / the machine you connect to)
 *   args(ctx)   command-line arguments; ctx = { localUrl, port, target, remotePort }
 *   urlPattern  matched against the tunnel program's output to find its address
 *   needs       option names the user must supply (e.g. ssh needs "target")
 *   readyAfterMs / address(ctx)  for programs that never print an address (ssh)
 */
import { spawn as nodeSpawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export const DEFAULT_LOCAL_PORT = 18765;

export const TUNNEL_PROVIDERS = Object.freeze([
  {
    id: 'cloudflare',
    label: 'Cloudflare Tunnel',
    summary: 'A public https address through Cloudflare. A quick tunnel needs no account; the address changes each time.',
    visibility: 'public',
    bin: 'cloudflared',
    install: 'brew install cloudflared  (other systems: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/)',
    isolatedConfig: true,
    verifyHealth: true,
    args: ({ localUrl, configPath }) => ['tunnel', ...(configPath ? ['--config', configPath] : []), '--no-autoupdate', '--url', localUrl],
    urlPattern: /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i,
  },
  {
    id: 'tailscale',
    label: 'Tailscale',
    summary: 'A private https address that only your own Tailscale devices can open.',
    visibility: 'private',
    bin: 'tailscale',
    install: 'brew install tailscale  (or https://tailscale.com/download), then sign in with: tailscale up',
    args: ({ localUrl }) => ['serve', localUrl],
    urlPattern: /https:\/\/[a-z0-9.-]+\.ts\.net/i,
  },
  {
    id: 'ngrok',
    label: 'ngrok',
    summary: 'A public https address through ngrok. Needs a free ngrok account on this computer.',
    visibility: 'public',
    bin: 'ngrok',
    install: 'brew install ngrok  (or https://ngrok.com/download), then add your token: ngrok config add-authtoken <token>',
    args: ({ localUrl }) => ['http', localUrl, '--log', 'stdout', '--log-format', 'logfmt'],
    urlPattern: /https:\/\/[a-z0-9-]+\.ngrok[a-z0-9.-]*/i,
  },
  {
    id: 'ssh',
    label: 'SSH to a server I own',
    summary: 'Reaches this computer from a server you control, over an ordinary SSH login. Nothing becomes public.',
    visibility: 'private',
    bin: 'ssh',
    install: 'ssh comes with macOS and Linux; on Windows enable the OpenSSH client.',
    needs: ['target'],
    args: ({ port, target, remotePort }) => ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-R', `${remotePort}:127.0.0.1:${port}`, target],
    readyAfterMs: 2500,
    address: ({ remotePort }) => `http://127.0.0.1:${remotePort}`,
  },
]);

/** An address the user already provides (their own tunnel, VPN or proxy). No program is run. */
export const OWN_ADDRESS = Object.freeze({
  id: 'url',
  label: 'An address I already have',
  summary: 'You run your own tunnel, VPN or reverse proxy. Give AgentSam the address; it starts nothing.',
  visibility: 'unknown',
});

export const providerById = (id) => TUNNEL_PROVIDERS.find((p) => p.id === String(id || '').toLowerCase()) || null;

export function findOnPath(bin, env = process.env, platform = process.platform) {
  const exts = platform === 'win32' ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    for (const ext of exts) {
      const candidate = path.join(dir, bin + ext);
      try { fs.accessSync(candidate, fs.constants.X_OK); return candidate; } catch { /* keep looking */ }
    }
  }
  return null;
}

export function detectProviders({ env = process.env, platform = process.platform } = {}) {
  return TUNNEL_PROVIDERS.map((provider) => ({ ...provider, installed: Boolean(findOnPath(provider.bin, env, platform)) }));
}

/** Check the options a provider needs and return the final command. */
export function buildTunnelCommand(provider, options = {}) {
  const port = Number(options.port || DEFAULT_LOCAL_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port must be a number from 1 to 65535.');
  for (const name of provider.needs || []) {
    if (!String(options[name] || '').trim()) {
      throw new Error(name === 'target'
        ? 'SSH needs a server to connect to, e.g. --target you@server.example.com'
        : `${provider.label} needs ${name}.`);
    }
  }
  const remotePort = Number(options.remotePort || port);
  const ctx = { port, localUrl: `http://127.0.0.1:${port}`, target: String(options.target || '').trim(), remotePort, configPath: options.configPath };
  if (/\s/.test(ctx.target) || ctx.target.startsWith('-')) throw new Error('That SSH target does not look right. Use user@host or a name from your ssh config.');
  return { bin: provider.bin, args: provider.args(ctx), ctx };
}

/**
 * Run a provider's program and tell us when its address is known.
 * Returns { stop(), done } where done resolves with the exit code.
 */
export function startTunnel(provider, options = {}, { spawn = nodeSpawn, onUp = () => {}, onLine = () => {}, env = process.env } = {}) {
  let configDir;
  const cleanup = () => { if (configDir) { fs.rmSync(configDir, { recursive: true, force: true }); configDir = undefined; } };
  let bin, args, ctx, child;
  try {
    if (provider.isolatedConfig) {
      configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentsam-quick-tunnel-'));
      const configPath = path.join(configDir, 'config.yaml');
      fs.writeFileSync(configPath, '{}\n', { mode: 0o600 });
      options = { ...options, configPath };
    }
    ({ bin, args, ctx } = buildTunnelCommand(provider, options));
    child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'], env });
  } catch (error) { cleanup(); throw error; }
  let announced = false;
  const announce = (url) => { if (!announced) { announced = true; onUp(url); } };
  const scan = (chunk) => {
    for (const line of String(chunk).split(/\r?\n/)) {
      if (!line.trim()) continue;
      onLine(line);
      const hit = provider.urlPattern && line.match(provider.urlPattern);
      if (hit) announce(hit[0]);
    }
  };
  child.stdout?.on('data', scan);
  child.stderr?.on('data', scan);
  let timer = null;
  if (provider.readyAfterMs && provider.address) timer = setTimeout(() => announce(provider.address(ctx)), provider.readyAfterMs);
  const done = new Promise((resolve, reject) => {
    child.once('error', (error) => { cleanup(); clearTimeout(timer); reject(error.code === 'ENOENT' ? new Error(`${provider.label} could not start because "${bin}" is not installed. Install it: ${provider.install}`) : error); });
    child.once('exit', (code) => { cleanup(); clearTimeout(timer); resolve(code ?? 0); });
  });
  return { stop: () => { clearTimeout(timer); try { child.kill('SIGTERM'); } catch { /* already gone */ } }, done, command: { bin, args }, pid: child.pid };
}
