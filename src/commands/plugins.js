import fs from 'node:fs';
import path from 'node:path';
import {
  buildPluginQualityReceipt,
  syncHostManifests,
  inspectPluginProduct,
  readPluginEvidenceBundle,
  normalizePluginKey,
  verifyPluginProduct,
} from '../plugins/index.js';
import * as pluginModules from '../plugins/index.js';
import { authenticateViaBrowser } from '../lib/auth.js';
import { runMcp } from './mcp.js';
import { readMcpServer } from '../mcp/index.js';
import { promptToOpenUrl } from '../lib/open-url.js';
import { readAccountSession, saveAccountSession } from '../lib/account-session.js';
import { resolveAccountAuthority } from '../lib/auth.js';
import {
  loadAccountCatalog, findCatalogPlugin, installCatalogPlugin, connectCatalogPlugin,
  disconnectCatalogPlugin, renderCatalog, renderPluginInfo,
} from './plugins-catalog.js';
import { processError, usageError } from '../../packages/agentsam-errors/src/cli.js';
import { resolveHostedOrigin } from '../remote-control/hosted-account.js';

/**
 * Local-install manifests are discovered from the plugin modules, never listed here:
 * any export shaped like a normalized manifest is installable by its plugin_key.
 * The account registry remains the list of what is offered.
 */
const isManifest = (value) => value && typeof value === 'object' && typeof value.plugin_key === 'string' && typeof value.display_name === 'string' && Array.isArray(value.tools);
const CATALOG = new Proxy({}, {
  get: (_, key) => (typeof key === 'string' ? Object.values(pluginModules).find((value) => isManifest(value) && value.plugin_key === key) : undefined),
  ownKeys: () => [...new Set(Object.values(pluginModules).filter(isManifest).map((value) => value.plugin_key))],
  getOwnPropertyDescriptor: (_, key) => (typeof key === 'string' && Object.values(pluginModules).some((value) => isManifest(value) && value.plugin_key === key) ? { enumerable: true, configurable: true } : undefined),
});
const PLUGIN_MIGRATION = '0001_agentsam_plugin_runtime.sql';

function statePath(cwd) { return path.join(path.resolve(cwd), '.agentsam', 'plugins.json'); }
function readState(cwd) {
  const filename = statePath(cwd);
  if (!fs.existsSync(filename)) return { schema_version: 1, plugins: {} };
  const parsed = JSON.parse(fs.readFileSync(filename, 'utf8'));
  return { schema_version: 1, plugins: parsed?.plugins || {} };
}

function installMigration(cwd) {
  const source = new URL(`../../migrations/d1/${PLUGIN_MIGRATION}`, import.meta.url);
  const migrationsDir = path.join(path.resolve(cwd), 'migrations', 'd1');
  const destination = path.join(migrationsDir, PLUGIN_MIGRATION);
  fs.mkdirSync(migrationsDir, { recursive: true });
  if (!fs.existsSync(destination)) fs.copyFileSync(source, destination);
  return path.relative(path.resolve(cwd), destination);
}
function parse(argv) {
  const out = {
    action: (['available', 'ls', 'browse'].includes(argv[0]) ? 'list' : argv[0]) || 'list', key: '', cwd: process.cwd(), json: false,
    client: 'agentsam', credentialRole: 'session',
    origin: '', evidence: '',
    timeoutMs: 180_000, noOpen: false, pack: '', check: false,
  };
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--cwd') out.cwd = argv[++i] || out.cwd;
    else if (argv[i] === '--client') out.client = argv[++i] || out.client;
    else if (argv[i] === '--json') out.json = true;
    else if (argv[i] === '--check') out.check = true;
    else if (argv[i] === '--authority') {
      out.credentialRole = argv[++i];
      if (!['session', 'api-key', 'account'].includes(out.credentialRole)) throw usageError('plugins --authority requires session, api-key or account', { command: 'agentsam plugins' });
    }
    else if (argv[i] === '--origin') out.origin = argv[++i] || out.origin;
    else if (argv[i] === '--evidence') out.evidence = argv[++i] || out.evidence;
    else if (argv[i] === '--timeout') out.timeoutMs = Math.max(1_000, Number(argv[++i]) || out.timeoutMs);
    else if (argv[i] === '--no-open') out.noOpen = true;
    else if (argv[i] === '--allow-writes') out.allowWrites = true;
    else if (argv[i] === '--plugin' || argv[i] === '--plugins' || argv[i] === '--pack') out.pack = argv[++i] || out.pack;
    else if (argv[i].startsWith('--plugin=') || argv[i].startsWith('--plugins=') || argv[i].startsWith('--pack=')) out.pack = argv[i].slice(argv[i].indexOf('=') + 1) || out.pack;
    else if (!out.key) out.key = argv[i];
    else throw usageError(`unknown plugins option:${argv[i]}`, { command: 'agentsam plugins' });
  }
  return out;
}

function writeJson(value) { process.stdout.write(`${JSON.stringify(value, null, 2)}\n`); }

async function resolveCliBearer(opts) {
  let auth = await resolveAccountAuthority({ credentialRole: opts.credentialRole, home: opts.home });
  if (!auth.value && opts.credentialRole === 'session' && opts.action === 'connect' && !opts.noOpen) {
    if (!opts.json) console.log('\n  No AgentSam account session found. Opening account sign-in first.\n');
    const session = await authenticateViaBrowser({ home: opts.home, studioHost: opts.origin || undefined });
    if (!readAccountSession({ home: opts.home })) saveAccountSession(session, { home: opts.home });
    auth = await resolveAccountAuthority({ credentialRole: 'session', home: opts.home });
  }
  if (!auth.value) throw processError(auth.error || (opts.credentialRole === 'api-key'
    ? 'account_api_key_missing' : 'account_login_required: run agentsam login'), { command: 'agentsam plugins', reason: 'execution_failed' });
  return { token: auth.value, source: auth.source, kind: auth.kind, host_origin: auth.session?.host_origin || '' };
}

async function fetchConnector(opts, token, pathname, init = {}) {
  // API-key authority has no recorded host: fall back to the default hosted
  // origin (hosted-account owns that rule) instead of host_not_selected.
  const { origin } = resolveHostedOrigin(opts, { kind: opts.authKind, session: { host_origin: opts.hostOrigin || '' } });
  if (!origin) {
    throw usageError(
      'host_not_selected: pass --origin https://<your-local-studio-host> or sign in with `agentsam login`.',
      { command: 'agentsam plugins' },
    );
  }
  const headers = new Headers(init.headers || {});
  headers.set('accept', 'application/json');
  headers.set('authorization', `Bearer ${token}`);
  return fetch(`${origin}${pathname}`, { ...init, headers });
}

/**
 * Hosted OAuth plugins are owned by the Local Studio registry, not by a local manifest.
 * The CLI reads their readiness from the same routes the dashboard uses (/api/connections,
 * /api/work/gmail/status, /api/plugins/:id/tools) and never keeps a second registry.
 */
const HOSTED_OAUTH_PLUGINS = Object.freeze({
  'google-gmail': Object.freeze({
    plugin_key: 'google-gmail',
    provider: 'google_gmail',
    display_name: 'Google Gmail',
    status_path: '/api/work/gmail/status',
    start_path: '/api/work/gmail/oauth/start',
  }),
});

export function summarizeHostedPluginReadiness(hosted, { registry = null, connections = [], tools = null } = {}) {
  const plugin = (Array.isArray(registry?.plugins) ? registry.plugins : [])
    .find((row) => row?.plugin_key === hosted.plugin_key) || null;
  const accounts = (Array.isArray(connections) ? connections : []).map((connection) => ({
    account: connection.accountIdentifier || connection.accountLabel || null,
    status: connection.status || 'unknown',
    capabilities: Array.isArray(connection.capabilities) ? connection.capabilities : [],
    scopes: Array.isArray(connection.scopes) ? connection.scopes : [],
  }));
  let status = 'needs_connect';
  if (accounts.some((row) => row.status === 'connected')) status = 'connected';
  else if (accounts.some((row) => row.status === 'needs_scope')) status = 'needs_scope';
  else if (accounts.some((row) => row.status === 'reconnect_required')) status = 'reconnect_required';
  const toolRows = Array.isArray(tools?.tools) ? tools.tools : [];
  const providerTools = toolRows.filter((tool) => String(tool.name || '').startsWith('agentsam_gmail_mcp_'));
  return {
    ok: true,
    plugin_key: hosted.plugin_key,
    provider: hosted.provider,
    registered: Boolean(plugin),
    status,
    setup_status: plugin?.setup_status || null,
    health_status: plugin?.health_status || null,
    last_error_code: plugin?.last_error_code || null,
    accounts,
    tools: {
      count: toolRows.length,
      provider_managed: providerTools.length,
      read: toolRows.filter((tool) => tool.access === 'read').length,
      write: toolRows.filter((tool) => tool.access === 'write').length,
      items: toolRows.map((tool) => ({ name: tool.name, access: tool.access, capability: tool.capabilityKey || null })),
    },
    approvals: 'Write tools return the provider approval request through the shared approval queue; decide it with the existing /api/agent-control approvals route or the dashboard Approvals tab. A missing OAuth scope is a grant failure (reconnect), never an approval.',
    next: status === 'connected' ? null : `agentsam plugins connect ${hosted.plugin_key}`,
  };
}

async function readHostedJson(opts, token, pathname) {
  const response = await fetchConnector(opts, token, pathname);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw processError(`plugin_status_failed:${pathname}:${body.error || response.status}`, { command: 'agentsam plugins', reason: 'execution_failed' });
  return body;
}


/**
 * The account plugin registry (agentsam_plugins via /api/connections) is the
 * single catalog. Local manifests only describe what can be installed into a
 * project; they are never the list of what the account offers.
 */
export function mergeRegistryPlugins(localRows, registry) {
  const byKey = new Map(localRows.map((row) => [row.plugin_key, { ...row, source: 'local' }]));
  const remote = [...(Array.isArray(registry?.plugins) ? registry.plugins : []), ...(Array.isArray(registry?.composer_plugins) ? registry.composer_plugins : [])];
  for (const row of remote) {
    const key = String(row?.plugin_key || '').trim();
    if (!key) continue;
    const previous = byKey.get(key) || {};
    byKey.set(key, {
      ...previous,
      plugin_key: key,
      display_name: row.display_name || row.name || previous.display_name || key,
      description: row.description || previous.description || '',
      installed: previous.installed || row.enabled === true || row.enabled === 1,
      hosted: true,
      category: row.category || previous.category || '',
      provider_key: row.provider_key || row.provider || previous.provider_key || '',
      setup_status: row.setup_status || null,
      health_status: row.health_status || null,
      tools: previous.tools || [],
      source: previous.source ? 'local+registry' : 'registry',
    });
  }
  return [...byKey.values()];
}

export async function readAccountRegistry(opts) {
  try {
    const auth = await resolveAccountAuthority({ credentialRole: opts.credentialRole || 'session', home: opts.home });
    const { origin } = resolveHostedOrigin(opts, auth);
    if (!auth?.value || !origin) return { registry: null, reason: !auth?.value ? 'not_signed_in' : 'host_not_selected' };
    const body = await readHostedJson({ ...opts, origin }, auth.value, '/api/connections');
    return { registry: body, reason: null };
  } catch (error) {
    return { registry: null, reason: String(error?.message || error).slice(0, 160) };
  }
}

async function collectHostedStatus(opts, hosted, token) {
  const [registry, gmail] = await Promise.all([
    readHostedJson(opts, token, '/api/connections'),
    readHostedJson(opts, token, hosted.status_path),
  ]);
  const plugin = (registry.plugins || []).find((row) => row.plugin_key === hosted.plugin_key);
  const tools = plugin?.id ? await readHostedJson(opts, token, `/api/plugins/${encodeURIComponent(plugin.id)}/tools`).catch(() => null) : null;
  return summarizeHostedPluginReadiness(hosted, { registry, connections: gmail.connections, tools });
}

async function statusHostedPlugin(opts, hosted) {
  const bearer = await resolveCliBearer(opts);
  const result = await collectHostedStatus({ ...opts, authKind: bearer.kind, hostOrigin: bearer.host_origin }, hosted, bearer.token);
  if (opts.json) writeJson(result);
  else {
    console.log(`\n  ${result.status === 'connected' ? '✓' : '○'} @${hosted.plugin_key}  ${result.status}`);
    for (const account of result.accounts) console.log(`    ${account.status.padEnd(18)} ${account.account || ''}  [${account.capabilities.join(', ')}]`);
    console.log(`    tools: ${result.tools.count} (${result.tools.read} read, ${result.tools.write} write)`);
    if (result.next) console.log(`    next: ${result.next}`);
    console.log('');
  }
  return result;
}

async function connectHostedPlugin(opts, hosted) {
  const bearer = await resolveCliBearer(opts);
  const token = bearer.token;
  opts = { ...opts, authKind: bearer.kind, hostOrigin: bearer.host_origin };
  const start = await fetchConnector(opts, token, hosted.start_path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ return_to: '/admin/settings/customize?view=plugins' }),
  });
  const startBody = await start.json().catch(() => ({}));
  if (!start.ok || !startBody.authorize_url) throw processError(`plugin_connect_start_failed:${startBody.error || start.status}`, { command: 'agentsam plugins', reason: 'execution_failed' });
  if (opts.noOpen) process.stdout.write(`${startBody.authorize_url}\n`);
  else await promptToOpenUrl(startBody.authorize_url, {
    heading: `Open ${hosted.display_name} authorization:`,
    prompt: `Press ENTER to open Google in your browser, or copy the URL above.`,
  });
  const started = Date.now();
  let result = null;
  while (Date.now() - started < opts.timeoutMs) {
    result = await collectHostedStatus(opts, hosted, token).catch(() => null);
    if (result?.status === 'connected') break;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  return { ...(result || { plugin_key: hosted.plugin_key }), action: 'connect', ok: result?.status === 'connected' };
}

async function connectPlugin(opts, key, hostOptions = {}) {
  const manifest = CATALOG[key];
  const serverName = manifest?.config?.protocol === 'stdio' ? manifest.config.server_name : '';
  if (!serverName && manifest?.provider_key !== 'cloudflare') throw usageError(`plugin_connect_not_supported:${key} — use \`agentsam plugins connect ${key}\` against the account catalog (agentsam login)`, { command: 'agentsam plugins' });
  const state = readState(opts.cwd);
  if (!state.plugins[key]) {
    state.plugins[key] = { plugin_key: key, installed_at: new Date().toISOString(), manifest: CATALOG[key] };
    fs.mkdirSync(path.dirname(statePath(opts.cwd)), { recursive: true, mode: 0o700 });
    fs.writeFileSync(statePath(opts.cwd), `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    installMigration(opts.cwd);
    if (!opts.json) console.log(`\n  Installed @${key}.`);
  }

  if (serverName) {
    const result = await runMcp(['add', serverName, '--client', opts.client, '--json'], {
      ...hostOptions,
      home: hostOptions.home,
      write: () => {},
    });
    const payload = {
      ok: Boolean(result.ok), plugin_key: key, provider: manifest.provider_key,
      status: 'configured', pairing_status: 'unverified',
      server_initialized: result.ping?.ok === true,
      adapters: result.syncedAdapters,
      next: `Finish authorizing ${manifest.display_name} on this device, then run: ${manifest.config.status_command || `agentsam plugins status @${key}`}`,
    };
    if (opts.json) writeJson(payload);
    else console.log(`\n  ${manifest.display_name} configured locally. ${payload.next}\n`);
    return payload;
  }

  const bearer = await resolveCliBearer(opts);
  const token = bearer.token;
  opts = { ...opts, authKind: bearer.kind, hostOrigin: bearer.host_origin };
  const pack = String(opts.pack || '').trim();
  if (!pack) throw usageError('cloudflare_plugin_required: pass --plugin <cloudflare-domain-plugin-key>', { command: 'agentsam plugins connect' });
  const startPath = `/api/connections/cloudflare/start?packs=${encodeURIComponent(pack)}`;
  const start = await fetchConnector(opts, token, startPath);
  const startBody = await start.json().catch(() => ({}));
  if (!start.ok || !startBody.authorize_url) {
    throw processError(`plugin_connect_start_failed:${startBody.error || start.status}`, { command: 'agentsam plugins', reason: 'execution_failed' });
  }

  if (!opts.json) {
    console.log('\n  Connect the Cloudflare API Runtime');
    console.log(`  Plugin identity: ${pack}`);
    console.log('  Your browser will ask you to approve the requested Cloudflare access.');
  }
  if (opts.noOpen) {
    process.stdout.write(`${startBody.authorize_url}\n`);
  } else {
    await promptToOpenUrl(startBody.authorize_url, {
      heading: 'Open Cloudflare authorization:',
      prompt: 'Press ENTER to open Cloudflare in your browser, or copy the URL above.',
    });
  }

  const started = Date.now();
  let statusBody = {};
  while (Date.now() - started < opts.timeoutMs) {
    const status = await fetchConnector(opts, token, '/api/connections/cloudflare');
    statusBody = await status.json().catch(() => ({}));
    if (statusBody?.status === 'connected' || statusBody?.connection?.status === 'connected') break;
    if (!opts.json) process.stdout.write('.');
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  const connected = statusBody?.status === 'connected' || statusBody?.connection?.status === 'connected';
  const result = {
    ok: connected,
    action: 'connect',
    plugin_key: key,
    provider: 'cloudflare',
    status: connected ? 'connected' : (statusBody?.status || 'pending'),
    cloudflare_account_id: statusBody?.cloudflareAccountId
      || statusBody?.connection?.cloudflareAccountId
      || statusBody?.connection?.cloudflare_account_id
      || null,
    scopes: statusBody?.scopes || statusBody?.connection?.scopes || [],
    packs: startBody?.packs || [pack],
    plugin_keys: startBody?.plugin_keys || [],
  };
  if (opts.json) writeJson(result);
  else console.log(connected ? `\n\n  ✓ Connected @${key}\n` : `\n\n  Authorization is still pending. Run \'agentsam plugins status @${key}\' to check again.\n`);
  return result;
}

async function statusPlugin(opts, key, hostOptions = {}) {
  const manifest = CATALOG[key];
  const serverName = manifest?.config?.protocol === 'stdio' ? manifest.config.server_name : '';
  if (serverName) {
    const server = readMcpServer(serverName, { home: hostOptions.home });
    const probe = server ? await runMcp(['status', serverName, '--json'], {
      ...hostOptions, home: hostOptions.home, write: () => {},
    }) : null;
    const result = {
      ok: Boolean(server), plugin_key: key, provider: manifest.provider_key,
      status: server ? 'configured' : 'unconfigured',
      server_initialized: probe?.ping?.ok === true,
      pairing_status: 'unverified',
      adapters: probe?.clients || [],
      next: server ? `Finish authorizing ${manifest.display_name} on this device, then verify a real tool call.` : `Run agentsam plugins connect @${key}`,
    };
    if (opts.json) writeJson(result);
    else console.log(`\n  @${key}: ${result.status} (${result.server_initialized ? 'MCP server initialized' : 'server not verified'}; authorization unverified)\n`);
    return result;
  }
  if (manifest?.provider_key !== 'cloudflare') throw usageError(`unknown_plugin:${key}`, { command: 'agentsam plugins' });
  const bearer = await resolveCliBearer(opts);
  const token = bearer.token;
  opts = { ...opts, authKind: bearer.kind, hostOrigin: bearer.host_origin };
  const response = await fetchConnector(opts, token, '/api/connections/cloudflare');
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw processError(`plugin_status_failed:${body.error || response.status}`, { command: 'agentsam plugins', reason: 'execution_failed' });
  const result = { ok: true, plugin_key: key, provider: 'cloudflare', ...body };
  if (opts.json) writeJson(result);
  else console.log(`\n  ${result.status === 'connected' ? '✓' : '○'} @${key}  ${result.status || 'not_configured'}\n`);
  return result;
}

export async function runPlugins(argv = [], hostOptions = {}) {
  const opts = { ...parse(argv), home: hostOptions.home };
  const hostedTarget = HOSTED_OAUTH_PLUGINS[String(opts.key || '').trim().toLowerCase()];
  if (opts.action === 'inspect' && hostedTarget) return statusHostedPlugin(opts, hostedTarget);
  if (opts.action === 'sync') {
    const result = syncHostManifests(path.resolve(opts.cwd, opts.key || '.'), { check: opts.check });
    if (opts.json) writeJson(result);
    else for (const row of result.hosts) console.log(`  ${row.status.padEnd(9)} ${row.file}`);
    if (!result.ok) process.exitCode = 1;
    return result;
  }
  if (['inspect','verify','receipt'].includes(opts.action)) {
    const target = path.resolve(opts.cwd, opts.key || '.');
    const evidenceBundle = opts.evidence ? readPluginEvidenceBundle(path.resolve(opts.cwd, opts.evidence)) : null;
    const verification = opts.action === 'inspect' ? null : verifyPluginProduct(target,{evidenceBundle});
    const result = opts.action === 'inspect'
      ? inspectPluginProduct(target,{evidenceBundle})
      : opts.action === 'verify'
        ? verification
        : buildPluginQualityReceipt(target,{verification,evidenceBundle});
    if (opts.json || opts.action === 'receipt') writeJson(result);
    else {
      console.log(`\n  Plugin ${result.product?.identity?.id || path.basename(target)}`);
      console.log(`  status: ${result.status}`);
      for (const row of result.findings || []) console.log(`  ${row.severity.toUpperCase().padEnd(5)} ${row.code}: ${row.message}`);
      if (opts.action === 'verify') {
        for (const [id, check] of Object.entries(result.checks || {})) {
          console.log(`  ${String(check.status).padEnd(12)} ${id}`);
        }
      }
      console.log('');
    }
    if (opts.action !== 'inspect' && result.status !== 'READY') process.exitCode = 1;
    return result;
  }
  if (opts.action === 'list') {
    const state = readState(opts.cwd);
    const rows = Object.values(CATALOG).map((manifest) => ({
      plugin_key: manifest.plugin_key,
      display_name: manifest.display_name,
      description: manifest.description,
      category: manifest.category || '',
      provider_key: manifest.provider_key || '',
      installed: Boolean(state.plugins[manifest.plugin_key]),
      tools: manifest.tools.map((tool) => tool.tool_key),
    }));
    for (const hostedPlugin of Object.values(HOSTED_OAUTH_PLUGINS)) {
      rows.push({ plugin_key: hostedPlugin.plugin_key, display_name: hostedPlugin.display_name, category: 'connections', provider_key: hostedPlugin.provider, description: 'Hosted OAuth plugin; use `agentsam plugins status ' + hostedPlugin.plugin_key + '`', installed: false, hosted: true, tools: [] });
    }
    const catalog = await loadAccountCatalog(opts);
    if (catalog.rows) {
      const local = new Map(rows.map((row) => [row.plugin_key, row]));
      const merged = catalog.rows.map((row) => ({ ...row, installed: row.state !== 'available', local: local.has(row.plugin_key) }));
      for (const row of rows) if (!catalog.rows.some((entry) => entry.plugin_key === row.plugin_key)) merged.push({ plugin_key: row.plugin_key, name: row.display_name, description: row.description, state: row.installed ? 'installed' : 'available', installed: row.installed, local: true });
      if (opts.json) writeJson(merged);
      else process.stdout.write(renderCatalog(merged));
      return merged;
    }
    const { registry, reason } = await readAccountRegistry(opts);
    const merged = mergeRegistryPlugins(rows, registry);
    if (opts.json) process.stdout.write(`${JSON.stringify(merged, null, 2)}\n`);
    else {
      const grouped = merged.map((row) => ({
        ...row,
        name: row.display_name,
        state: row.installed ? 'installed' : 'available',
      }));
      process.stdout.write(renderCatalog(grouped, {
        reason: registry ? null : `account registry unavailable: ${reason}`,
      }));
    }
    return merged;
  }
  if (!opts.key) throw usageError('plugin_key_required: pass an explicit plugin key', { command: 'agentsam plugins' });
  const accountAction = ['info', 'install', 'connect', 'status', 'disconnect'].includes(opts.action);
  const localKey = CATALOG[normalizePluginKey(opts.key)] || HOSTED_OAUTH_PLUGINS[String(opts.key).trim().toLowerCase()];
  if (accountAction && (!localKey || opts.action === 'info' || opts.action === 'disconnect')) {
    const found = await findCatalogPlugin(opts);
    if (found.plugin) {
      const { plugin, ctx } = found;
      let result;
      if (opts.action === 'info' || opts.action === 'status') {
        if (opts.json) writeJson(plugin); else process.stdout.write(renderPluginInfo(plugin));
        return plugin;
      }
      if (opts.action === 'install') result = await installCatalogPlugin(ctx, plugin);
      else if (opts.action === 'connect') result = await connectCatalogPlugin(ctx, plugin, opts);
      else result = await disconnectCatalogPlugin(ctx, plugin);
      if (opts.json) writeJson(result);
      else console.log(`\n  ${result.ok ? '✓' : '○'} @${plugin.plugin_key}  ${result.action}: ${result.status}\n${result.action === 'install' && plugin.authType !== 'none' ? `  next: agentsam plugins connect ${plugin.plugin_key}\n` : ''}`);
      return result;
    }
    if (!localKey) throw usageError(`unknown_plugin:${opts.key} — run \`agentsam plugins\` to see what is available${found.rows === null ? ' (sign in with `agentsam login` for the full catalog)' : ''}`, { command: 'agentsam plugins' });
  }
  const hosted = HOSTED_OAUTH_PLUGINS[String(opts.key).trim().toLowerCase()];
  if (hosted && opts.action === 'status') return statusHostedPlugin(opts, hosted);
  if (hosted && opts.action === 'connect') return connectHostedPlugin(opts, hosted);
  const key = normalizePluginKey(opts.key);
  const manifest = CATALOG[key];
  if (!manifest) throw usageError(`unknown_plugin:${key}`, { command: 'agentsam plugins' });
  if (opts.action === 'connect') return connectPlugin(opts, key, hostOptions);
  if (opts.action === 'status') return statusPlugin(opts, key, hostOptions);
  if (opts.action !== 'install' && opts.action !== 'remove') throw usageError(`unknown plugins action:${opts.action}`, { command: 'agentsam plugins' });
  const state = readState(opts.cwd);
  let migration = null;
  if (opts.action === 'install') {
    state.plugins[key] = { plugin_key: key, installed_at: new Date().toISOString(), manifest };
    migration = installMigration(opts.cwd);
  } else {
    delete state.plugins[key];
  }
  const filename = statePath(opts.cwd);
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  fs.writeFileSync(filename, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
  const result = { ok: true, action: opts.action, plugin_key: key, state_file: '.agentsam/plugins.json', migration };
  if (opts.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else console.log(`\n${opts.action === 'install' ? 'Installed' : 'Removed'} @${key}\n  state: ${result.state_file}${migration ? `\n  migration: ${migration}` : ''}\n`);
  return result;
}
