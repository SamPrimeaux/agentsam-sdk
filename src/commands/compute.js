/**
 * Provider-neutral compute inventory and capability-based runtime selection.
 *
 * Compute describes where work can run. Provider-specific commands (for example
 * google-cloud) remain responsible for their own authentication and inventory.
 * The native local host is a first-class runtime; Docker is an optional adapter.
 */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRuntimeSelector } from '../../packages/runtime-protocol/src/selection.js';
import { terminalRuntimesFromAuthorityStatus } from '../../packages/runtime-protocol/src/candidates.js';
import {
  RUNTIME_PROTOCOL_SCHEMA,
  RUNTIME_PROVIDERS,
  normalizeArch,
} from '../../packages/runtime-protocol/src/index.js';
import { runRuntime } from './runtime.js';
import { collectTerminalAuthorityStatus } from './runtime-status.js';
import { planRuntimeSetup, renderRuntimePlan } from '../lib/setup/runtime.js';

const execFileAsync = promisify(execFile);

function writeLine(write, value = '') {
  write(`${value}\n`);
}

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function objectValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (typeof value !== 'string' || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function csv(value) {
  if (Array.isArray(value)) return value.map(clean).filter(Boolean);
  return clean(value).split(',').map((item) => item.trim()).filter(Boolean);
}

function flagValue(argv, name) {
  const flag = `--${name}`;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === flag) return argv[index + 1] || '';
    if (argv[index]?.startsWith(`${flag}=`)) return argv[index].slice(flag.length + 1);
  }
  return '';
}

function normalizeOs(value) {
  const platform = clean(value).toLowerCase();
  if (['darwin', 'macos'].includes(platform)) return 'darwin';
  if (['win32', 'windows'].includes(platform)) return 'windows';
  if (platform === 'linux') return 'linux';
  return 'unknown';
}

function localHostRuntime(status = {}) {
  const facts = status.facts || {};
  const host = facts.host || {};
  const probe = status.probe || {};
  const healthy = probe.ok === true;
  const capabilities = healthy
    ? { ...objectValue(probe.body?.capabilities || facts.available_capabilities) }
    : {};
  // Docker is a separate runtime candidate. A discovered CLI binary does not
  // prove the daemon/context is healthy, so never copy that flag onto the host.
  delete capabilities.docker;
  const hostname = clean(host.hostname || os.hostname());
  const installed = facts.agentsamd?.installed === true;
  return Object.freeze({
    id: `local:${hostname || 'host'}`,
    runtime_id: `local:${hostname || 'host'}`,
    schema: RUNTIME_PROTOCOL_SCHEMA,
    protocol: RUNTIME_PROTOCOL_SCHEMA,
    name: `${clean(host.label) || 'My Computer'} · ${hostname || 'local host'}`,
    provider: 'local',
    substrate: 'host',
    provider_product: 'native_host',
    lifecycle: 'persistent',
    runtime_adapter: 'agentsamd',
    transport: 'loopback_http',
    auth_mode: 'connection_token',
    status: healthy ? 'online' : 'offline',
    capabilities: Object.freeze({ ...capabilities }),
    os: normalizeOs(host.platform || process.platform),
    architecture: normalizeArch(host.arch || process.arch) || 'unknown',
    selectable: healthy && capabilities.exec === true,
    source: 'local_host',
    availability: healthy ? 'ready' : installed ? 'daemon_offline' : 'daemon_not_installed',
    health: healthy ? 'healthy' : clean(probe.error) || 'agentsamd_not_running',
  });
}

async function collectLocalRuntime(options = {}) {
  if (typeof options.collectLocalRuntime === 'function') {
    return options.collectLocalRuntime(options);
  }
  const output = [];
  const runner = options.runRuntimeImpl || runRuntime;
  let code = 0;
  let status = {};
  try {
    code = await runner(['status', '--json'], {
      env: options.env || process.env,
      home: options.home,
      write: (chunk) => output.push(String(chunk)),
    });
    status = objectValue(output.join('').trim());
  } catch (error) {
    status = { probe: { ok: false, error: clean(error?.message || error) } };
    code = 2;
  }
  return {
    code,
    facts: status.facts || {},
    probe: status.probe || {},
    runtime: localHostRuntime(status),
  };
}

function classifyDockerEndpoint(endpoint) {
  const value = clean(endpoint).toLowerCase();
  if (value.startsWith('unix://') || value.startsWith('npipe://')) {
    return { provider: 'local', transport: 'local_socket' };
  }
  if (value.startsWith('ssh://')) return { provider: 'custom', transport: 'ssh' };
  if (value.startsWith('tcp://')) return { provider: 'custom', transport: 'vpc_network' };
  if (value.startsWith('https://')) return { provider: 'custom', transport: 'direct_https' };
  if (value.startsWith('http://')) return { provider: 'custom', transport: 'vpc_network' };
  return { provider: 'custom', transport: 'provider_api' };
}

async function collectDockerRuntime(local = {}, options = {}) {
  if (typeof options.collectDockerRuntime === 'function') {
    return options.collectDockerRuntime(local, options);
  }
  const installed = Boolean(local.facts?.tools?.docker);
  if (!installed) return { installed: false, connected: false, runtime: null, context: null };

  const execute = options.execFileAsync || (options.execFileImpl
    ? promisify(options.execFileImpl)
    : execFileAsync);
  let context = 'default';
  let endpoint = '';
  let info = {};
  let connected = false;
  let error = null;
  try {
    const selected = await execute('docker', ['context', 'show'], {
      env: options.env || process.env,
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    context = clean(selected.stdout) || 'default';

    const inspected = await execute('docker', ['context', 'inspect', context], {
      env: options.env || process.env,
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    const parsedContexts = Array.isArray(inspected.stdout)
      ? inspected.stdout
      : JSON.parse(String(inspected.stdout || '[]'));
    endpoint = clean(parsedContexts[0]?.Endpoints?.docker?.Host);

    const result = await execute('docker', ['info', '--format', '{{json .}}'], {
      env: options.env || process.env,
      timeout: 8000,
      maxBuffer: 2 * 1024 * 1024,
    });
    info = objectValue(result.stdout);
    connected = true;
  } catch (failure) {
    error = clean(failure?.stderr || failure?.message || failure) || 'docker_engine_unavailable';
  }

  const location = classifyDockerEndpoint(endpoint);
  const capabilities = connected
    ? { exec: true, filesystem: true, process: true, docker: true, pty: true, ports: true }
    : {};
  return {
    installed: true,
    connected,
    context,
    error,
    runtime: Object.freeze({
      id: `docker:${context}`,
      runtime_id: `docker:${context}`,
      schema: RUNTIME_PROTOCOL_SCHEMA,
      protocol: RUNTIME_PROTOCOL_SCHEMA,
      name: `Docker Engine · ${context}`,
      provider: location.provider,
      substrate: 'container',
      provider_product: 'docker',
      lifecycle: 'persistent',
      runtime_adapter: 'docker_engine',
      transport: location.transport,
      status: connected ? 'ready' : 'offline',
      capabilities: Object.freeze(capabilities),
      os: normalizeOs(info.OSType),
      architecture: normalizeArch(info.Architecture) || 'unknown',
      selectable: connected,
      source: 'docker_engine',
      context,
      health: connected ? 'verified' : error,
    }),
  };
}

function sameLocalHost(runtime, hostname) {
  if (runtime.provider !== 'local' || runtime.substrate !== 'host' || !hostname) return false;
  const name = clean(runtime.name).toLowerCase();
  return name === hostname.toLowerCase() || name.endsWith(`· ${hostname.toLowerCase()}`);
}

/** Apple Container as a local container substrate, as reported by this machine's agentsamd. */
export async function collectAppleContainerRuntime(options = {}) {
  const env = options.env || process.env;
  const addr = clean(env.AGENTSAMD_LISTEN) || '127.0.0.1:18765';
  const base = (addr.startsWith('http') ? addr : `http://${addr}`).replace(/\/+$/, '');
  let status = null;
  try {
    let token = clean(env.AGENTSAMD_TOKEN);
    if (!token) {
      const dir = clean(env.AGENTSAM_HOME) || path.join(os.homedir(), '.agentsam');
      try { token = fs.readFileSync(path.join(dir, 'agentsamd.token'), 'utf8').trim(); } catch { token = ''; }
    }
    const response = await (options.fetchImpl || fetch)(`${base}/v1/capabilities`, { headers: { 'x-agentsamd-token': token }, signal: AbortSignal.timeout(4000) });
    const body = await response.json().catch(() => ({}));
    status = body?.capabilities?.['container.providers']?.apple_container || null;
  } catch { status = null; }
  if (!status || status.state === 'unsupported_host') return { installed: false, connected: false, runtime: null };
  const ready = status.ready === true;
  return {
    installed: status.state !== 'not_installed', connected: ready, error: ready ? '' : clean(status.detail || status.state),
    runtime: Object.freeze({
      id: 'apple_container:local', runtime_id: 'apple_container:local', schema: RUNTIME_PROTOCOL_SCHEMA, protocol: RUNTIME_PROTOCOL_SCHEMA,
      name: 'Apple Container · local', provider: 'local', substrate: 'container', provider_product: 'apple_container',
      lifecycle: 'persistent', runtime_adapter: 'agentsamd', transport: 'loopback', status: ready ? 'ready' : 'offline',
      capabilities: Object.freeze(ready ? { container: true, exec: true, pty: true } : {}),
      os: 'darwin', architecture: 'unknown', selectable: ready, source: 'agentsamd',
      health: ready ? 'verified' : clean(status.remediation || status.state),
    }),
  };
}

export async function collectComputeInventory(options = {}) {
  const local = await collectLocalRuntime(options);
  const [terminal, docker, apple] = await Promise.all([
    (options.collectTerminal || collectTerminalAuthorityStatus)(options).catch((error) => ({
      connected: false,
      instances: [],
      connections: [],
      error: clean(error?.message || error),
    })),
    collectDockerRuntime(local, options).catch((error) => ({
      installed: Boolean(local.facts?.tools?.docker),
      connected: false,
      runtime: null,
      error: clean(error?.message || error),
    })),
    (options.collectAppleContainer || collectAppleContainerRuntime)(options).catch(() => ({ installed: false, connected: false, runtime: null })),
  ]);

  const registered = terminalRuntimesFromAuthorityStatus(terminal);
  const hostname = clean(local.facts?.host?.hostname || os.hostname());
  const localRuntime = local.runtime || localHostRuntime({});
  const items = [
    localRuntime,
    ...(docker.runtime ? [docker.runtime] : []),
    ...(apple?.runtime ? [apple.runtime] : []),
    ...registered.filter((runtime) => !sameLocalHost(runtime, hostname)),
  ];
  const seen = new Set();
  const uniqueItems = items.filter((runtime) => {
    const key = clean(runtime.id || runtime.runtime_id);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return Object.freeze({
    schema: 'agentsam.compute-inventory.v1',
    generated_at: new Date().toISOString(),
    sources: Object.freeze({
      local_host: {
        installed: local.facts?.agentsamd?.installed === true,
        status: localRuntime.status,
        selectable: localRuntime.selectable === true,
      },
      apple_container: {
        installed: apple?.installed === true,
        connected: apple?.connected === true,
        error: apple?.error || null,
      },
      docker: {
        installed: docker.installed === true,
        connected: docker.connected === true,
        context: docker.context || null,
        error: docker.error || null,
      },
      account_registry: {
        connected: terminal.connected === true,
        runtime_count: registered.length,
        error: terminal.error || null,
      },
    }),
    items: uniqueItems,
  });
}

function matchesFilter(runtime, providers, substrates, capabilities) {
  if (providers.length && !providers.includes(runtime.provider)) return false;
  if (substrates.length && !substrates.includes(runtime.substrate)) return false;
  return capabilities.every((capability) => runtime.capabilities?.[capability] === true);
}

function renderInventory(inventory, items, write) {
  writeLine(write, '');
  writeLine(write, '  AgentSam · Compute');
  writeLine(write, '  Provider-neutral runtime inventory · Docker is optional; My Computer is native.');
  writeLine(write, '');
  writeLine(write, `  Local host       ${inventory.sources.local_host.selectable ? 'online' : inventory.sources.local_host.installed ? 'daemon offline' : 'daemon not installed'}`);
  const dockerSummary = inventory.sources.docker.connected
    ? `verified · ${inventory.sources.docker.context}`
    : inventory.sources.docker.installed
      ? `installed · engine not verified${inventory.sources.docker.error ? ` · ${inventory.sources.docker.error}` : ''}`
      : 'not installed';
  const registrySummary = inventory.sources.account_registry.connected
    ? `${inventory.sources.account_registry.runtime_count} registered runtime(s)`
    : `not connected${inventory.sources.account_registry.error ? ` · ${inventory.sources.account_registry.error}` : ''}`;
  writeLine(write, `  Docker Engine    ${dockerSummary}`);
  writeLine(write, `  Account registry ${registrySummary}`);
  writeLine(write, '');
  if (!items.length) {
    writeLine(write, '  No matching compute resources.');
    writeLine(write, '');
    return;
  }
  writeLine(write, '  ID                         PROVIDER       SUBSTRATE    PRODUCT          STATUS    CAPABILITIES');
  for (const runtime of items) {
    const id = clean(runtime.id || runtime.runtime_id).slice(0, 26).padEnd(26);
    const provider = clean(runtime.provider).slice(0, 14).padEnd(14);
    const substrate = clean(runtime.substrate).slice(0, 12).padEnd(12);
    const product = clean(runtime.provider_product || '—').slice(0, 16).padEnd(16);
    const status = clean(runtime.status || 'unknown').slice(0, 9).padEnd(9);
    const capabilities = Object.entries(runtime.capabilities || {})
      .filter(([, enabled]) => enabled === true)
      .map(([name]) => name)
      .join(',');
    writeLine(write, `  ${id} ${provider} ${substrate} ${product} ${status} ${capabilities || '—'}`);
  }
  writeLine(write, '');
}

function renderRuntime(runtime, write) {
  writeLine(write, '');
  writeLine(write, `  ${runtime.name || runtime.id}`);
  writeLine(write, '');
  for (const [label, value] of [
    ['ID', runtime.id],
    ['Provider', runtime.provider],
    ['Substrate', runtime.substrate],
    ['Product', runtime.provider_product],
    ['Lifecycle', runtime.lifecycle],
    ['Adapter', runtime.runtime_adapter],
    ['Transport', runtime.transport],
    ['Status', runtime.status],
    ['OS', runtime.os],
    ['Architecture', runtime.architecture],
    ['Source', runtime.source],
    ['Selectable', runtime.selectable ? 'yes' : 'no'],
  ]) {
    if (value != null && value !== '') writeLine(write, `  ${label.padEnd(14)} ${value}`);
  }
  const capabilities = Object.entries(runtime.capabilities || {})
    .filter(([, enabled]) => enabled === true)
    .map(([name]) => name);
  writeLine(write, `  Capabilities   ${capabilities.join(', ') || 'none verified'}`);
  writeLine(write, '');
}

function selectionRequirements(argv) {
  const providers = csv(flagValue(argv, 'provider'));
  const substrates = csv(flagValue(argv, 'substrate'));
  const preferredProviders = csv(flagValue(argv, 'prefer-provider'));
  const preferredSubstrates = csv(flagValue(argv, 'prefer-substrate'));
  const requirements = {
    capabilities: csv(flagValue(argv, 'capability') || 'exec'),
  };
  if (providers.length === 1) requirements.provider = providers[0];
  else if (providers.length > 1) requirements.preferred_providers = providers;
  if (substrates.length === 1) requirements.substrate = substrates[0];
  else if (substrates.length > 1) requirements.preferred_substrates = substrates;
  if (preferredProviders.length) requirements.preferred_providers = preferredProviders;
  if (preferredSubstrates.length) requirements.preferred_substrates = preferredSubstrates;
  const product = clean(flagValue(argv, 'product'));
  const adapter = clean(flagValue(argv, 'adapter'));
  if (product) requirements.provider_product = product;
  if (adapter) requirements.runtime_adapter = adapter;
  return requirements;
}

function printHelp(write) {
  writeLine(write, '');
  writeLine(write, '  AgentSam · Compute');
  writeLine(write, '');
  writeLine(write, '  agentsam compute list [--provider <id>] [--substrate <kind>] [--json]');
  writeLine(write, '  agentsam compute inspect <runtime-id> [--json]');
  writeLine(write, '  agentsam compute select [--capability exec,filesystem] [--prefer-provider local,cloudflare] [--json]');
  writeLine(write, '  agentsam compute plan [--profile <id>] [--json]');
  writeLine(write, '  agentsam compute providers [--json]');
  writeLine(write, '');
  writeLine(write, '  Local host execution uses agentsamd and does not require Docker.');
  writeLine(write, '  Docker is an optional container adapter. Provider-specific inventory remains under its provider command.');
  writeLine(write, '  Google Cloud: agentsam google-cloud · Cloudflare: agentsam cloudflare');
  writeLine(write, '');
}

export async function runCompute(argv = [], options = {}) {
  const write = options.write || ((value) => process.stdout.write(value));
  const json = argv.includes('--json');
  const args = argv.filter((value) => value !== '--json');
  const subcommand = args[0] || 'list';

  if (['help', '--help', '-h'].includes(subcommand)) {
    printHelp(write);
    return 0;
  }

  if (subcommand === 'plan') {
    const profileId = clean(flagValue(args, 'profile')) || null;
    const plan = await planRuntimeSetup({ ...options, profileId });
    if (json) write(`${JSON.stringify({ schema: 'agentsam.compute-plan.v1', plan }, null, 2)}\n`);
    else write(renderRuntimePlan(plan));
    return plan.recommended ? 0 : 2;
  }

  if (subcommand === 'providers') {
    const result = { schema: 'agentsam.compute-providers.v1', providers: [...RUNTIME_PROVIDERS] };
    if (json) write(`${JSON.stringify(result, null, 2)}\n`);
    else {
      writeLine(write, '');
      writeLine(write, '  Compute providers');
      for (const provider of result.providers) writeLine(write, `    ${provider}`);
      writeLine(write, '');
    }
    return 0;
  }

  if (!['list', 'inspect', 'select'].includes(subcommand)) {
    printHelp(write);
    writeLine(write, `  Unknown compute subcommand: ${subcommand}`);
    return 1;
  }

  const inventory = await (options.collectInventory || collectComputeInventory)(options);
  if (subcommand === 'list') {
    const providers = csv(flagValue(args, 'provider'));
    const substrates = csv(flagValue(args, 'substrate'));
    const capabilities = csv(flagValue(args, 'capability'));
    const items = inventory.items.filter((runtime) => matchesFilter(runtime, providers, substrates, capabilities));
    if (json) write(`${JSON.stringify({ ...inventory, items }, null, 2)}\n`);
    else renderInventory(inventory, items, write);
    return 0;
  }

  if (subcommand === 'inspect') {
    const id = args[1];
    if (!id || id.startsWith('--')) {
      writeLine(write, '  Usage: agentsam compute inspect <runtime-id>');
      return 1;
    }
    const runtime = inventory.items.find((item) => item.id === id || item.runtime_id === id);
    if (!runtime) {
      writeLine(write, `  Compute resource not found: ${id}`);
      return 1;
    }
    if (json) write(`${JSON.stringify({ schema: 'agentsam.compute-resource.v1', runtime }, null, 2)}\n`);
    else renderRuntime(runtime, write);
    return 0;
  }

  const requirements = selectionRequirements(args);
  const selector = createRuntimeSelector({
    listRuntimes: async () => inventory.items.filter((runtime) => runtime.selectable === true),
  });
  try {
    const selection = await selector(requirements, { source: 'agentsam-compute-cli' });
    if (json) write(`${JSON.stringify({ schema: 'agentsam.compute-selection.v1', selection }, null, 2)}\n`);
    else {
      writeLine(write, '');
      writeLine(write, '  Selected compute runtime');
      renderRuntime(selection.runtime, write);
    }
    return 0;
  } catch (error) {
    if (error?.code !== 'runtime_unavailable') throw error;
    if (json) write(`${JSON.stringify({
      schema: 'agentsam.compute-selection.v1',
      ok: false,
      error: error.code,
      diagnostics: error.diagnostics || [],
    }, null, 2)}\n`);
    else {
      writeLine(write, '');
      writeLine(write, '  No registered runtime satisfies the requested capabilities.');
      for (const row of error.diagnostics || []) {
        const missing = row.mismatches.map((item) => item.field).join(', ');
        writeLine(write, `    ${row.id || 'unknown'} · ${row.provider || 'unknown'} / ${row.substrate || 'unknown'} · ${missing}`);
      }
      writeLine(write, '  Choose a different provider or substrate, or add a runtime (adding your own machine is optional).');
      writeLine(write, '');
    }
    return 2;
  }
}
