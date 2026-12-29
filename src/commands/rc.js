/** AgentSam Remote Control CLI: account-owned machine and connection management. */
import { isCancel, select } from '@clack/prompts';
import { renderRemoteBanner } from '../ui/cli/remote-banner.js';
import { colorEnabled } from '../ui/cli/terminal.js';
import { readAccountSession } from '../lib/account-session.js';
import { resolveLocalStudioHostOrigin } from '../lib/app-authority.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { usageError } from '../errors/index.js';
import { assertExecutionLane } from '../lib/setup/execution-lane.js';

const line = (write, value = '') => write(`${value}\n`);

function parse(args = []) {
  const [resource = 'machines', action = 'list', ...rest] = args.filter((arg) => arg !== '--json');
  const flags = { json: args.includes('--json'), service: false, host: '', name: '', lane: '', instanceId: '', runtimeName: '', substrate: 'host', connection: '', endpointUrl: '', priority: null, tunnelProvider: '', tunnelUrl: '', active: null, isDefault: null };
  const positionals = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === '--service') flags.service = true;
    else if (arg === '--host') flags.host = String(rest[++i] || '').trim();
    else if (arg === '--name') flags.name = String(rest[++i] || '').trim();
    else if (arg === '--instance-id') flags.instanceId = String(rest[++i] || '').trim();
    else if (arg === '--runtime-name') flags.runtimeName = String(rest[++i] || '').trim();
    else if (arg === '--lane') flags.lane = String(rest[++i] || '').trim().toLowerCase();
    else if (arg === '--substrate') flags.substrate = String(rest[++i] || '').trim().toLowerCase();
    else if (arg === '--connection') flags.connection = String(rest[++i] || '').trim();
    else if (arg === '--endpoint-url') flags.endpointUrl = String(rest[++i] || '').trim();
    else if (arg === '--priority') flags.priority = Number(rest[++i]);
    else if (arg === '--provider') flags.tunnelProvider = String(rest[++i] || '').trim();
    else if (arg === '--url') flags.tunnelUrl = String(rest[++i] || '').trim();
    else if (arg === '--active') flags.active = true;
    else if (arg === '--inactive') flags.active = false;
    else if (arg === '--default') flags.isDefault = true;
    else if (arg === '--not-default') flags.isDefault = false;
    else if (arg.startsWith('-')) throw usageError(`unknown rc option: ${arg}`, { command: 'agentsam rc' });
    else positionals.push(arg);
  }
  if (!flags.connection && positionals[0]) flags.connection = positionals[0];
  if (!['machines', 'machine'].includes(resource)) throw usageError(`unknown rc resource: ${resource}`, { command: 'agentsam rc' });
  if (!['list', 'create', 'update', 'rotate', 'revoke', 'remove', 'tunnel'].includes(action)) throw usageError(`unknown rc machines action: ${action}`, { command: 'agentsam rc' });
  assertExecutionLane(flags, { command: 'agentsam rc', subject: 'machine', requireLane: false, checkSandboxSubstrate: action === 'create' });
  if (flags.priority !== null && (!Number.isInteger(flags.priority) || flags.priority < 0 || flags.priority > 10000)) throw usageError('priority must be an integer between 0 and 10000', { command: 'agentsam rc' });
  if (action !== 'list' && action !== 'create' && !/^conn_[a-z0-9]+$/i.test(flags.connection)) throw usageError(`agentsam rc machines ${action} requires --connection <conn_id>`, { command: 'agentsam rc' });
  if (action === 'tunnel' && flags.tunnelUrl && !flags.tunnelProvider) throw usageError('tunnel --url requires --provider', { command: 'agentsam rc' });
  return { resource, action, flags };
}

function selectedHost(parsed, options) {
  const session = readAccountSession({ env: options.env || process.env, home: options.home });
  return parsed.flags.host || session?.host_origin || resolveLocalStudioHostOrigin({ root: options.root, env: options.env });
}

function request(path, method, body, parsed, options = {}) {
  const requestImpl = options.studioRequestImpl || studioRequest;
  return requestImpl(path, {
    method,
    ...(body !== undefined ? { body } : {}),
    env: options.env || process.env,
    home: options.home,
    fetchImpl: options.fetchImpl,
    authorityLoader: options.authorityLoader,
    authorityMode: parsed.flags.service ? 'bridge' : 'account',
    hostOrigin: selectedHost(parsed, options),
    root: options.root,
    signal: options.signal,
  });
}

function renderMachines(rows = []) {
  const lines = ['', '  AgentSam Remote Control · machines', ''];
  if (!rows.length) lines.push('  No machines added yet. Your own machine is optional: add one with agentsam rc machines create.');
  for (const machine of rows) {
    const lane = machine.executionLane || 'unknown';
    const status = `${machine.status || 'unknown'}${machine.isActive ? ' · active' : ''}${machine.isDefault ? ' · default' : ''}`;
    lines.push(`  ${machine.name || machine.instanceId || machine.connectionId}`);
    lines.push(`    ${lane} · ${machine.substrate || 'host'} · ${status}`);
    lines.push(`    instance   ${machine.instanceId || '—'}`);
    lines.push(`    connection ${machine.connectionId || '—'} · ${machine.transport || 'pairing'}`);
    if (machine.endpointUrl) lines.push(`    endpoint   ${machine.endpointUrl}`);
  }
  lines.push('');
  return lines.join('\n');
}

function renderPairing(result, host) {
  const lines = ['', `  ✓ Machine ${result.name || result.instanceId} registered`, ''];
  lines.push(`  Instance    ${result.instanceId || '—'}`);
  lines.push(`  Connection  ${result.connectionId || '—'}`);
  lines.push(`  Expires     ${result.expiresAt ? new Date(result.expiresAt * 1000).toISOString() : 'never (single use; replaced if you issue a new code)'}`);
  lines.push(`  Pairing     ${result.code || '—'}`);
  lines.push('');
  lines.push('  On the machine you want to connect, run:');
  lines.push(`    agentsam runtime connect --server ${host} --code ${result.code}`);
  lines.push('');
  return lines.join('\n');
}

async function runRcMenu(options, write) {
  write(renderRemoteBanner({
    columns: options.columns || process.stdout.columns || 80,
    // Reserve vertical space for the menu and keyboard guidance.
    rows: Math.max(8, (options.rows || process.stdout.rows || 24) - 9),
    color: colorEnabled({ env: options.env || process.env, tty: true }),
  }));
  const choose = options.selectFn || select;
  const selection = await choose({
    message: 'Remote Control',
    initialValue: 'back',
    options: [
      { value: 'start', label: 'Connect or start remote access', hint: 'Review setup and choose a transport' },
      { value: 'status', label: 'Inspect this machine', hint: 'View remote runtime status' },
      { value: 'machines', label: 'List account machines', hint: 'View registered machines and connections' },
      { value: 'back', label: 'Back', hint: 'Exit without changes' },
    ],
  });
  if (isCancel(selection) || selection === 'back') return 0;
  if (selection === 'machines') return runRc(['machines', 'list'], options);
  if (selection === 'start' || selection === 'status') {
    const runRemote = options.runRemoteImpl || (await import('./remote.js')).runRemote;
    const code = await runRemote([selection], { ...options, remoteBannerRendered: true });
    // The RC dispatcher checks object results, unlike the remote dispatcher.
    return { ok: code === 0, exit_code: code };
  }
  return 0;
}

export async function runRc(argv = [], options = {}) {
  const write = options.write || ((value) => process.stdout.write(value));
  if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') {
    line(write, 'agentsam rc    # interactive remote control menu; lists machines when piped');
    line(write, 'agentsam rc status|doctor [--connection <id>] [--json]  # use the existing remote runtime diagnostics');
    line(write, 'agentsam rc machines list [--service] [--json]');
    line(write, 'agentsam rc machines create [--name <label>] [--lane local|remote|sandbox] [--substrate host|vm|container|sandbox] [--instance-id <id>] [--runtime-name <name>]');
    line(write, 'agentsam rc machines update --connection <conn_id> [--name <label>] [--active|--inactive] [--default|--not-default] [--priority N]');
    line(write, 'agentsam rc machines rotate|revoke|remove --connection <conn_id>');
    line(write, 'agentsam rc machines tunnel --connection <conn_id> --provider <id> --url <https-url>');
    line(write, 'agentsam rc machines tunnel --connection <conn_id>   # clear the tunnel');
    line(write, 'Add --service to use a resource-scoped brk_* credential from AGENTSAM_BRIDGE_KEY.');
    return 0;
  }

  if (!argv.length && (options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY))) {
    return runRcMenu(options, write);
  }

  if (['status', 'doctor'].includes(argv[0])) {
    // Keep one implementation of runtime diagnostics and preserve its exit code.
    const runRemote = options.runRemoteImpl || (await import('./remote.js')).runRemote;
    const code = await runRemote(argv, options);
    return { ok: code === 0, exit_code: code };
  }

  const parsed = parse(argv);
  const { action, flags } = parsed;
  const id = encodeURIComponent(flags.connection);
  const host = selectedHost(parsed, options);

  if (action === 'list') {
    const result = await request('/api/machines', 'GET', undefined, parsed, options);
    const rows = result?.machines || [];
    if (flags.json) line(write, JSON.stringify({ ok: true, machines: rows }, null, 2));
    else write(renderMachines(rows));
    return { ok: true, machines: rows };
  }

  if (action === 'create') {
    const result = await request('/api/machines', 'POST', {
      name: flags.name,
      executionLane: flags.lane || 'local',
      substrate: flags.substrate,
      ...(flags.instanceId ? { instanceId: flags.instanceId } : {}),
      ...(flags.runtimeName ? { runtimeName: flags.runtimeName } : {}),
    }, parsed, options);
    if (flags.json) line(write, JSON.stringify(result, null, 2));
    else write(renderPairing(result, host));
    return result;
  }

  if (action === 'update') {
    const body = {
      ...(flags.name ? { name: flags.name } : {}),
      ...(flags.lane ? { executionLane: flags.lane } : {}),
      ...(flags.active !== null ? { isActive: flags.active } : {}),
      ...(flags.isDefault !== null ? { isDefault: flags.isDefault } : {}),
      ...(flags.priority !== null ? { priority: flags.priority } : {}),
      ...(flags.endpointUrl ? { endpointUrl: flags.endpointUrl } : {}),
    };
    if (!Object.keys(body).length) throw usageError('update requires at least one of --name, --lane, --active, --inactive, --default, --not-default, --priority, or --endpoint-url', { command: 'agentsam rc' });
    const result = await request(`/api/machines/${id}`, 'PATCH', body, parsed, options);
    if (flags.json) line(write, JSON.stringify(result, null, 2));
    else line(write, '  ✓ Machine updated');
    return result;
  }

  if (action === 'rotate') {
    const result = await request(`/api/machines/${id}/rotate`, 'POST', {}, parsed, options);
    if (flags.json) line(write, JSON.stringify(result, null, 2));
    else write(renderPairing(result, host));
    return result;
  }

  if (action === 'revoke') {
    const result = await request(`/api/machines/${id}/revoke`, 'POST', {}, parsed, options);
    if (flags.json) line(write, JSON.stringify(result, null, 2));
    else line(write, result?.ok ? '  ✓ Machine credentials revoked' : '  Machine credential revocation failed');
    return result;
  }

  if (action === 'remove') {
    const result = await request(`/api/machines/${id}`, 'DELETE', undefined, parsed, options);
    if (flags.json) line(write, JSON.stringify(result, null, 2));
    else line(write, result?.ok ? '  ✓ Machine removed' : '  Machine removal failed');
    return result;
  }

  if (action === 'tunnel') {
    const result = flags.tunnelUrl
      ? await request(`/api/machines/${id}/tunnel`, 'PUT', { provider: flags.tunnelProvider, publicUrl: flags.tunnelUrl }, parsed, options)
      : await request(`/api/machines/${id}/tunnel`, 'DELETE', undefined, parsed, options);
    if (flags.json) line(write, JSON.stringify(result, null, 2));
    else line(write, flags.tunnelUrl ? '  ✓ Machine tunnel updated' : '  ✓ Machine tunnel cleared');
    return result;
  }

  return 0;
}
