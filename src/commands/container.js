/**
 * agentsam container — Apple Container and Docker through the same canonical
 * container.* runtime operations served by agentsamd. The substrate is chosen by
 * readiness (or --provider), never by a different command per product.
 */
import fs from 'node:fs';
import os from 'node:os';
import { processError, usageError } from '../../packages/agentsam-errors/src/cli.js';
import { runtimeTokenPath, DEFAULT_DAEMON_ADDRESS } from '../remote-control/machine-connection.js';
import { postJson } from '../lib/core-client.js';

const COMMAND = 'agentsam container';
const PROVIDERS = { apple: 'apple_container', apple_container: 'apple_container', 'apple-container': 'apple_container', docker: 'docker' };

const HELP = `
  agentsam container — Apple Container and Docker, one command set

    agentsam container providers                 Which substrates are ready, and what to do for the rest
    agentsam container setup [--provider apple]  Start a substrate's own service (explicit; nothing auto-starts)
    agentsam container list [--provider <p>]
    agentsam container inspect <id>
    agentsam container create <name> --image <ref> [--cpus 2] [--memory 2g] [--mount src:dst[:ro]]
                              [--port host:container] [--env K=V] [--workdir /w] [--read-only]
                              [--no-start] [-- <command…>]
    agentsam container start|stop <id>
    agentsam container delete <id> --yes [--force]
    agentsam container shell <id> [--shell /bin/sh]
    agentsam container logs <id> [--tail 250]
    agentsam container exec <id> [--provider <p>] -- <command…>

  Providers: apple (Apple Container, macOS) or docker. With several ready, pass --provider.
  Targets this machine's agentsamd; use --base-url for another reachable agentsamd.
  Add --json for machine-readable output.
`;

const clean = (value) => (value == null ? '' : String(value).trim());

function parseSize(text) {
  const match = /^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?$/i.exec(clean(text));
  if (!match) throw usageError(`memory_invalid: use e.g. 512m or 2g`, { command: COMMAND });
  const unit = { '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[match[2].toLowerCase()];
  return Math.round(Number(match[1]) * unit);
}

export function parseContainerArgs(args = []) {
  const out = { positionals: [], env: {}, mounts: [], ports: [], command: [], start: true };
  const list = [...args];
  const dash = list.indexOf('--');
  if (dash >= 0) { out.command = list.splice(dash).slice(1); }
  for (let i = 0; i < list.length; i += 1) {
    const arg = list[i];
    const next = () => {
      const value = list[++i];
      if (value == null || value.startsWith('--')) throw usageError(`${arg}_value_required`, { command: COMMAND });
      return value;
    };
    if (arg === '--json') out.json = true;
    else if (arg === '--yes' || arg === '-y') out.yes = true;
    else if (arg === '--force') out.force = true;
    else if (arg === '--read-only') out.readOnly = true;
    else if (arg === '--no-start') out.start = false;
    else if (arg === '--provider') out.provider = next();
    else if (arg === '--image') out.image = next();
    else if (arg === '--cpus') out.cpus = Number(next());
    else if (arg === '--memory') out.memoryBytes = parseSize(next());
    else if (arg === '--workdir') out.workingDir = next();
    else if (arg === '--shell') out.shell = next();
    else if (arg === '--tail') out.tail = Number(next());
    else if (arg === '--base-url') out.baseUrl = next();
    else if (arg === '--env') { const [k, ...v] = next().split('='); out.env[k] = v.join('='); }
    else if (arg === '--mount') {
      const [source, target, mode] = next().split(':');
      if (!source || !target) throw usageError('mount_invalid: use <source>:<target>[:ro]', { command: COMMAND });
      out.mounts.push({ source, target, ...(mode === 'ro' ? { readOnly: true } : {}) });
    } else if (arg === '--port') {
      const [hostPort, containerPort] = next().split(':');
      if (!hostPort || !containerPort) throw usageError('port_invalid: use <host>:<container>', { command: COMMAND });
      out.ports.push({ hostPort, containerPort });
    } else if (arg.startsWith('--')) throw usageError(`container_option_unknown:${arg}`, { command: COMMAND });
    else out.positionals.push(arg);
  }
  if (out.provider) {
    const resolved = PROVIDERS[clean(out.provider).toLowerCase()];
    if (!resolved) throw usageError('provider_invalid: use apple or docker', { command: COMMAND });
    out.provider = resolved;
  }
  return out;
}

function daemon(opts, env, home) {
  const addr = clean(opts.baseUrl || env.AGENTSAMD_LISTEN) || DEFAULT_DAEMON_ADDRESS;
  const base = (addr.startsWith('http') ? addr : `http://${addr}`).replace(/\/+$/, '');
  let token = clean(env.AGENTSAMD_TOKEN);
  if (!token) { try { token = fs.readFileSync(runtimeTokenPath(home, env), 'utf8').trim(); } catch { token = ''; } }
  return { base, token };
}

async function invoke(target, operation, input, fetchImpl) {
  if (!target.token) throw processError('agentsamd_not_paired: run `agentsam runtime connect` first', { command: COMMAND, reason: 'execution_failed' });
  let response;
  try {
    response = await fetchImpl(`${target.base}/v1/runtime/invoke`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(130000),
      headers: { 'content-type': 'application/json', 'x-agentsamd-token': target.token },
      body: JSON.stringify({ operation, input }),
    });
  } catch (error) {
    throw processError(`agentsamd_unreachable: ${clean(error?.message)} — run \`agentsam runtime start\``, { command: COMMAND, reason: 'execution_failed' });
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok || body.ok === false) {
    const code = clean(body?.error?.code) || `http_${response.status}`;
    throw processError(`${code}: ${clean(body?.error?.message) || 'container operation failed'}`, { command: COMMAND, reason: 'execution_failed' });
  }
  return body.result;
}

export function renderContainers(rows = []) {
  if (!rows.length) return '\n  No containers.\n';
  const lines = ['', '  ' + ['ID'.padEnd(28), 'PROVIDER'.padEnd(16), 'STATE'.padEnd(10), 'IMAGE'].join(' ')];
  for (const c of rows) lines.push('  ' + [clean(c.id).padEnd(28), clean(c.provider).padEnd(16), clean(c.state).padEnd(10), clean(c.image)].join(' '));
  return lines.join('\n') + '\n';
}

export function renderProviders(providers = {}) {
  const lines = [''];
  for (const status of Object.values(providers)) {
    lines.push(`  ${status.provider.padEnd(16)} ${status.ready ? '✓ ready' : '✗ ' + status.state}${status.version ? '  ' + status.version : ''}`);
    if (!status.ready && status.detail) lines.push(`    ${status.detail}`);
    if (!status.ready && status.remediation) lines.push(`    → ${status.remediation}`);
    if (!status.ready && status.canPrepare) lines.push('    → `agentsam container setup --provider ' + (status.provider === 'apple_container' ? 'apple' : status.provider) + '` starts it');
  }
  return lines.join('\n') + '\n';
}

export async function runContainer(argv = [], options = {}) {
  const write = options.write || ((s) => process.stdout.write(s));
  const fetchImpl = options.fetchImpl || fetch;
  const env = options.env || process.env;
  const home = options.home || os.homedir();
  if (!argv.length || argv[0] === 'help' || argv.includes('--help') || argv.includes('-h')) { write(HELP); return 0; }
  const [sub, ...rest] = argv;
  const flags = parseContainerArgs(rest);
  const target = daemon(flags, env, home);
  const emit = (value, text) => write(flags.json || !text ? JSON.stringify(value, null, 2) + '\n' : text);
  const provider = flags.provider ? { provider: flags.provider } : {};
  const id = flags.positionals[0];
  const needId = () => { if (!id) throw usageError(`container_id_required: agentsam container ${sub} <id>`, { command: COMMAND }); return id; };

  if (sub === 'providers' || sub === 'status') {
    const response = await fetchImpl(`${target.base}/v1/capabilities`, { headers: { 'x-agentsamd-token': target.token }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    const body = await response?.json().catch(() => null);
    const providers = body?.capabilities?.['container.providers'] || body?.['container.providers'];
    if (!providers) throw processError('container_providers_unavailable: agentsamd did not report container substrates (run `agentsam runtime doctor`)', { command: COMMAND, reason: 'execution_failed' });
    emit({ providers }, renderProviders(providers));
    return 0;
  }
  if (sub === 'setup') {
    if (!flags.provider) throw usageError('provider_required: agentsam container setup --provider apple|docker', { command: COMMAND });
    const result = await invoke(target, 'container.start', { scope: 'provider', provider: flags.provider }, fetchImpl);
    emit({ action: 'setup', provider: flags.provider, result }, `\n  ✓ ${flags.provider} service started\n`);
    return 0;
  }
  if (sub === 'list' || sub === 'ls') {
    const result = await invoke(target, 'container.list', { ...provider }, fetchImpl);
    emit(result, renderContainers(result?.containers || []));
    return 0;
  }
  if (sub === 'inspect') {
    emit(await invoke(target, 'container.inspect', { id: needId(), ...provider }, fetchImpl));
    return 0;
  }
  if (sub === 'create') {
    const name = needId();
    if (!flags.image) throw usageError('image_required: --image <ref>', { command: COMMAND });
    const input = {
      name, image: flags.image, ...provider, start: flags.start, env: flags.env, mounts: flags.mounts, ports: flags.ports,
      ...(flags.command.length ? { command: flags.command } : {}),
      ...(flags.cpus ? { cpus: flags.cpus } : {}), ...(flags.memoryBytes ? { memoryBytes: flags.memoryBytes } : {}),
      ...(flags.workingDir ? { workingDir: flags.workingDir } : {}), ...(flags.readOnly ? { readOnly: true } : {}),
    };
    const result = await invoke(target, 'container.create', input, fetchImpl);
    emit(result, `\n  ✓ ${result?.container?.id || name} ${result?.container?.state || 'created'}\n`);
    return 0;
  }
  if (sub === 'start' || sub === 'stop') {
    emit(await invoke(target, `container.${sub}`, { id: needId(), ...provider }, fetchImpl), `\n  ✓ ${sub === 'start' ? 'started' : 'stopped'} ${id}\n`);
    return 0;
  }
  if (sub === 'delete' || sub === 'rm') {
    needId();
    if (!flags.yes) throw usageError(`delete_confirmation_required: re-run with --yes to delete ${id}`, { command: COMMAND });
    emit(await invoke(target, 'container.delete', { id, force: flags.force === true, ...provider }, fetchImpl), `\n  ✓ deleted ${id}\n`);
    return 0;
  }
  if (sub === 'exec') {
    needId();
    if (!flags.command.length) throw usageError(`command_required: agentsam container exec ${id} -- <command…>`, { command: COMMAND });
    const result = await invoke(target, 'container.exec', { id, ...provider, command: flags.command }, fetchImpl);
    emit(result, (result?.stdout || '') + (result?.stderr || ''));
    return result?.exitCode === 0 ? 0 : 1;
  }
  if (sub === 'logs') {
    const result = await invoke(target, 'container.logs', { id: needId(), ...provider, ...(flags.tail ? { tail: flags.tail } : {}) }, fetchImpl);
    emit(result, result?.logs ? (result.logs.endsWith('\n') ? result.logs : result.logs + '\n') : '\n  No log output yet.\n');
    return 0;
  }
  if (sub === 'shell' || sub === 'connect') {
    const result = await invoke(target, 'container.connect', { id: needId(), ...provider, ...(flags.shell ? { shell: flags.shell } : {}), cols: process.stdout.columns || 120, rows: process.stdout.rows || 32 }, fetchImpl);
    // The daemon minted a PTY: record it on the account terminal_sessions
    // spine (surface cli) so desktop/web list and close the same session.
    // A record failure never hides the shell; it is said plainly.
    let recordNote = '';
    if (result?.session?.id) {
      try {
        const record = options.recordSessionImpl
          ? await options.recordSessionImpl(result)
          : await postJson('/api/agent/terminal/sessions/record', {
            surface: 'cli',
            daemon_session_id: result.session.id,
            client_id: `container:${needId()}`,
            shell: flags.shell || '/bin/sh',
            cols: process.stdout.columns || 120,
            rows: process.stdout.rows || 32,
          }, { env: options.env || process.env, home: options.home, fetchImpl: options.accountFetchImpl });
        result.terminal_session_id = record?.terminal_session_id || null;
        result.session_record = { state: record?.state || 'recorded', terminal_session_id: result.terminal_session_id };
        recordNote = `\n  recorded: ${result.terminal_session_id} (agentsam terminal sessions)`;
      } catch (error) {
        result.terminal_session_id = null;
        result.session_record = { state: 'unavailable', error: String(error?.message || 'terminal_session_record_failed') };
        recordNote = `\n  not recorded: ${result.session_record.error} — desktop/web will not see this session`;
      }
    }
    emit(result, `\n  ✓ shell session ${result?.session?.id}\n  attach: ${target.base}${result?.attach}${recordNote}\n`);
    return 0;
  }
  throw usageError(`container_subcommand_unknown:${sub}`, { command: COMMAND });
}
