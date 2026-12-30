import {
  deleteMcpServer,
  detectInstalledClients,
  getCloudflareMcpBundle,
  getClientConfigPath,
  inspectClientAdapter,
  listCloudflareMcpBundles,
  listKnownServers,
  listMcpServers,
  listMcpTools,
  callMcpTool,
  listRegisteredClients,
  pingMcpServer,
  readMcpServer,
  recordToolReceipt,
  removeServerFromClient,
  resolveServerPreset,
  scopesForCloudflareMcpBundle,
  syncServerToClient,
  writeMcpServer,
} from '../mcp/index.js';
import { authenticateViaBrowser } from '../lib/auth.js';
import {
  IAM_MCP_RESOURCE, IAM_MCP_SCOPE, IAM_MCP_WRITE_SCOPE, IAM_MCP_SERVER, describeMcpServer, resolveMcpResourceServer, McpResourceError,
} from '../mcp/oauth-connection.js';
import { createMcpServerProject, renderMcpCreationResult } from '../lib/scaffold/mcp-server.js';
import { runMcpProject, runLocalMcpProject } from '../lib/scaffold/mcp-project.js';
import { requestCustomMcpRegistration, serveNativeWorkspace } from '../mcp/server/studio-host.js';
import { runMcpServerWizard } from '../lib/scaffold/wizards/mcp-server.js';
import { listMcpServerPresets } from '../lib/scaffold/templates/mcp-server/presets.js';
import { isCancel, select } from '@clack/prompts';
import { MCP_GROUPS, MCP_CREATE_EXAMPLES, resolveMcpRoute, mcpHelpData, renderMcpHelp } from '../cli/mcp-command-grammar.js';

async function probeMcpServer(server, name, options) {
  if (name !== IAM_MCP_SERVER) return { server, error: null };
  try {
    return { server: await (options.resolveMcpServerImpl || resolveMcpResourceServer)({
      home: options.home,
    }), error: null };
  } catch (error) {
    return { server: null, error: error.code || 'mcp_resource_authority_unavailable',
      next: error.next || 'agentsam mcp connect inneranimalmedia' };
  }
}

function publicMcpServer(server) {
  if (!server) return null;
  const { auth, ...safe } = server;
  return { ...safe, auth: {
    type: auth?.type || null,
    configured: Boolean(auth?.token),
    refreshable: Boolean(auth?.refresh_token),
    expires_at: auth?.expires_at || null,
  } };
}

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function parseMcpLegacyArgs(argv = []) {
  let subcommand = clean(argv[0]);
  let help = false;
  if (subcommand === '--help' || subcommand === '-h') {
    help = true;
    subcommand = '';
  }
  const target = clean(argv[1]);
  let client = '';
  let url = '';
  let token = '';
  let json = false;
  let catalog = false;
  let bundles = false;
  let pack = '';
  let preset = '';
  let runtime = '';
  let pythonSdkSource = '';
  let workspaceId = '';
  let connectionId = '';
  let transport = '';
  let output = '';
  let issuer = '';
  let audience = '';
  let displayName = '';
  let description = '';
  let registrationAuthMode = 'oauth';
  let connectionMode = 'server_url';
  let trustServer = false;
  let toolName = '';
  let toolInput = '{}';
  let authMode = '';
  let trustProject = false;
  let writeAccess = false;
  let force = false;
  let verbose = false;
  let nonInteractive = false;
  let dryRun = false;

  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--client') client = argv[++i] || '';
    else if (arg === '--url') url = argv[++i] || '';
    else if (arg === '--token') token = argv[++i] || '';
    else if (arg === '--pack') pack = argv[++i] || '';
    else if (arg === '--preset') preset = argv[++i] || '';
    else if (arg === '--runtime') runtime = argv[++i] || '';
    else if (arg === '--python-sdk-source') pythonSdkSource = argv[++i] || '';
    else if (arg === '--workspace-id') workspaceId = argv[++i] || '';
    else if (arg === '--connection-id') connectionId = argv[++i] || '';
    else if (arg === '--transport') transport = argv[++i] || '';
    else if (arg === '--output' || arg === '--out') output = argv[++i] || '';
    else if (arg === '--issuer') issuer = argv[++i] || '';
    else if (arg === '--audience') audience = argv[++i] || '';
    else if (arg === '--display-name') displayName = argv[++i] || '';
    else if (arg === '--description') description = argv[++i] || '';
    else if (arg === '--no-auth') registrationAuthMode = 'none';
    else if (arg === '--optional-auth') registrationAuthMode = 'optional';
    else if (arg === '--tunnel') connectionMode = 'tunnel';
    else if (arg === '--trust-server') trustServer = true;
    else if (arg === '--tool') toolName = argv[++i] || '';
    else if (arg === '--input') toolInput = argv[++i] || '{}';
    else if (arg === '--public') authMode = 'public';
    else if (arg === '--oauth') { authMode = 'oauth'; registrationAuthMode = 'oauth'; }
    else if (arg === '--trust-project') trustProject = true;
    else if (arg === '--write') writeAccess = true;
    else if (arg === '--force') force = true;
    else if (arg === '--verbose') verbose = true;
    else if (arg === '--non-interactive') nonInteractive = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--json') json = true;
    else if (arg === '--catalog' || arg === '--all') catalog = true;
    else if (arg === '--bundles' || arg === '--cloudflare') bundles = true;
    else if (arg === '--help' || arg === '-h') help = true;
  }

  return {
    subcommand,
    target: target.startsWith('-') ? '' : target,
    client: client.toLowerCase(),
    url,
    token,
    pack: pack.toLowerCase(),
    preset: preset.toLowerCase(),
    runtime,
    pythonSdkSource,
    workspaceId,
    connectionId,
    transport,
    output,
    issuer,
    audience,
    displayName,
    description,
    registrationAuthMode,
    connectionMode,
    trustServer,
    toolName,
    toolInput,
    authMode,
    trustProject,
    writeAccess,
    force,
    verbose,
    nonInteractive,
    dryRun,
    json,
    catalog,
    bundles,
    help,
  };
}

export function parseMcpArgs(argv = []) {
  const route = resolveMcpRoute(argv);
  return {
    ...parseMcpLegacyArgs(route.argv),
    json: argv.includes('--json'),
    nonInteractive: argv.includes('--non-interactive'),
    help: route.help,
  };
}

function writeMcpHelp(route, args, write) {
  if (args.json) write(JSON.stringify(mcpHelpData(route), null, 2) + '\n');
  else {
    write(renderMcpHelp(route));
    if (route.kind === 'root' && args.help) {
      const presets = listKnownServers().map(server => server.name || server.server_key).filter(Boolean);
      const bundles = listCloudflareMcpBundles().map(bundle => bundle.name).filter(Boolean);
      write('  Known server presets: ' + [...new Set([...presets, ...bundles])].join(', ') + '\n');
    }
  }
}

function interactiveMcp(args, options) {
  const env = options.env || process.env;
  if (args.json || args.help || args.nonInteractive || env.AGENTSAM_NON_INTERACTIVE || env.CI || env.TERM === 'dumb') return false;
  return options.interactive ?? (!options.write && Boolean(process.stdin.isTTY && process.stdout.isTTY));
}

async function chooseMcpAction(route, options, write) {
  const choose = options.selectImpl || select;
  const initial = route.group || null;
  // Menus never authorize mutations or invent missing credentials. Operations
  // with mandatory input show their exact invocation; safe reads can execute.
  while (true) {
    const groupId = initial?.id || await choose({
      message: 'AgentSam · MCP',
      options: [...MCP_GROUPS.map(group => ({ value: group.id, label: group.label, hint: group.summary })),
        { value: 'exit', label: 'Exit' }],
    });
    if (isCancel(groupId) || groupId === 'exit') return null;
    const group = MCP_GROUPS.find(item => item.id === groupId);
    if (!group) return null;
    const action = await choose({
      message: 'MCP / ' + group.label,
      options: [...group.commands.map(command => ({ value: command.id, label: command.id, hint: command.summary })),
        { value: 'back', label: 'Back' }],
    });
    if (isCancel(action)) return null;
    if (action === 'back') {
      if (initial) return null;
      continue;
    }
    const command = group.commands.find(row => row.id === action);
    if (!command) return null;
    if (group.id === 'factory' && command.id === 'create') return runMcpServerWizard(options);
    if (command.immediate) return runMcp([group.id, command.id], { ...options, interactive: false });
    if (command.serverPicker) {
      const servers = listMcpServers(options);
      if (servers.length) {
        const name = await choose({
          message: 'Select a configured server',
          options: [...servers.map(server => ({ value: server.name, label: server.name, hint: server.protocol })), { value: null, label: 'Back' }],
        });
        if (isCancel(name) || name == null) return null;
        return runMcp([group.id, command.id, name], { ...options, interactive: false });
      }
      write('  No configured servers. Start with: agentsam mcp connection add <name>\n');
      return null;
    }
    write(renderMcpHelp({ group, command, help: true }));
    return null;
  }
}

function safeClientStatus(client, name, options) {
  const status = inspectClientAdapter(client, name, options);
  const details = status.serverDetails;
  if (status.client === 'chatgpt' && details?.name && details.name !== name) {
    return { ...status, configured: false, serverDetails: null };
  }
  if (!details) return status;
  const safe = {};
  // Never emit raw adapter headers, auth, process env or arbitrary metadata.
  for (const key of ['schema', 'name', 'url', 'server_url', 'protocol', 'type', 'command', 'updated_at']) {
    if (typeof details[key] === 'string') safe[key] = details[key];
  }
  if (details.type === 'stdio' && Array.isArray(details.args) && name === 'browsermcp' && status.configured) safe.args = details.args;
  if (details.auth) safe.auth = publicMcpServer({ auth: details.auth }).auth;
  if (details.headers) safe.headers = { configured: Object.keys(details.headers).length > 0 };
  return { ...status, serverDetails: safe };
}

function mcpPingLabel(ping, isStdio) {
  if (!ping.ok) return '✗ Unavailable (' + (ping.error || ping.status || 'unknown') + ')';
  if (isStdio) return '✓ MCP initialized; browser approval unverified';
  if (ping.transport === 'http_jsonrpc_ping') return '○ HTTP reachable; MCP session unverified';
  return '✓ Connected';
}

const NON_READ_ONLY_MCP_COMMANDS = new Set([
  'register', 'serve-workspace', 'project-tools', 'project-call', 'install', 'test', 'build',
  'dev', 'deploy', 'create', 'connect', 'add', 'call', 'remove', 'client-install', 'client-remove',
]);

export async function runMcp(argv = [], options = {}) {
  const route = resolveMcpRoute(argv);
  const args = parseMcpArgs(argv);
  const write = options.write || ((text) => process.stdout.write(text));

  if (route.kind === 'root' || route.kind === 'group') {
    if (interactiveMcp(args, options)) return chooseMcpAction(route, options, write);
    writeMcpHelp(route, args, write);
    return null;
  }
  if (route.kind === 'unknown') {
    throw new McpResourceError('unknown_mcp_command', 'agentsam mcp ' + (route.group ? route.group.id + ' ' : '') + '--help');
  }
  if (args.help) {
    writeMcpHelp(route, args, write);
    return null;
  }

  const { subcommand, target } = args;
  if (args.dryRun && NON_READ_ONLY_MCP_COMMANDS.has(subcommand)) {
    throw new McpResourceError('mcp_dry_run_not_supported', 'No changes were made. Review the command options before executing without --dry-run.');
  }

  if (subcommand === 'templates') {
    const templates = listMcpServerPresets();
    if (args.json) write(JSON.stringify({ templates, targets: MCP_CREATE_EXAMPLES }, null, 2) + '\n');
    else {
      write('\n  MCP server factory templates\n\n');
      for (const template of templates) write('  ' + template.key + '  ' + template.display_name + '\n');
      write('\n' + MCP_CREATE_EXAMPLES.map(example => '  ' + example.label + '\n    ' + example.command).join('\n') + '\n\n  Guided setup: agentsam mcp factory create\n');
    }
    return templates;
  }

  if (subcommand === 'clients') {
    const detected = new Set(detectInstalledClients(options));
    const clients = listRegisteredClients(options).map(client => ({
      client_key: client.client_key, display_name: client.display_name, detected: detected.has(client.client_key),
    }));
    if (args.json) write(JSON.stringify({ clients }, null, 2) + '\n');
    else {
      write('\n  MCP client adapters\n\n');
      for (const client of clients) write('  ' + client.client_key.padEnd(12) + ' ' + client.display_name + ' · ' + (client.detected ? 'configuration detected' : 'not detected') + '\n');
      write('\n  Sync: agentsam mcp client install <name> --client <client>\n');
    }
    return clients;
  }

  if (subcommand === 'client-install' || subcommand === 'client-remove') {
    if (!target || !args.client) throw new McpResourceError('mcp_server_and_client_required', 'agentsam mcp client ' + (subcommand === 'client-install' ? 'install' : 'remove') + ' <name> --client <client>|all');
    if (args.token || args.url) throw new McpResourceError('mcp_client_changes_require_configured_server', 'Use agentsam mcp connection add to configure a server URL or token.');
    const server = readMcpServer(target, options);
    if (!server) throw new McpResourceError('mcp_server_not_configured:' + target, 'agentsam mcp connection add ' + target);
    const install = subcommand === 'client-install';
    const clients = args.client === 'all'
      ? (install ? detectInstalledClients(options).filter(client => server.protocol !== 'stdio' || client !== 'chatgpt') : server.clients || [])
      : [args.client];
    if (!clients.length && install) throw new McpResourceError('mcp_no_client_adapters_detected', 'Run agentsam mcp client list and pass --client explicitly.');
    for (const client of clients) {
      getClientConfigPath(client, options);
      if (install && server.protocol === 'stdio' && client === 'chatgpt') throw new McpResourceError('stdio_mcp_requires_local_host', 'Select a local client adapter.');
    }
    const results = [];
    for (const client of clients) {
      if (install) results.push(syncServerToClient(client, server.name, server, options));
      else {
        const current = safeClientStatus(client, server.name, options);
        results.push(current.configured ? removeServerFromClient(client, server.name, options) : { client, configPath: current.path, removed: false });
      }
      // Preserve URL, OAuth grant, metadata and every unrelated adapter.
      const enrolled = new Set(server.clients || []);
      if (install) enrolled.add(client);
      else enrolled.delete(client);
      server.clients = [...enrolled];
      writeMcpServer(server.name, server, options);
    }
    const result = install ? { ok: true, name: server.name, syncedAdapters: results } : { name: server.name, removedAdapters: results, deletedAuthority: false };
    if (args.json) write(JSON.stringify(result, null, 2) + '\n');
    else {
      for (const entry of results) write('  ' + entry.client + ': ' + (install ? 'synced' : entry.removed ? 'removed' : 'not configured') + '\n');
      write('  Server authority preserved: ' + server.name + '\n');
    }
    return result;
  }

  if (subcommand === 'register') {
    if (!target || !args.url) throw new McpResourceError('mcp_register_name_and_url_required', 'agentsam mcp register <name> --url <https-url> --trust-server');
    if (!args.trustServer) throw new McpResourceError('mcp_risk_acknowledgement_required', 'Review the server trust warning, then repeat with --trust-server.');
    const result=await requestCustomMcpRegistration({
      name:args.displayName||target,url:args.url,description:args.description||undefined,
      authMode:args.registrationAuthMode,connectionMode:args.connectionMode,riskAcknowledged:true,
    },options);
    if(args.json)write(JSON.stringify(result,null,2)+'\n');
    else {
      write(`Registered ${result.name||target} (${result.pluginKey||result.pluginId}). Status: ${result.status}.\n`);
      if(result.status==='requires_connection')write('Complete OAuth from Settings → Customize → MCPs before enabling this server.\n');
      else if(result.status==='connected')write(`Discovered ${result.registeredTools||0} tools. The plugin remains disabled until you enable it.\n`);
      else if(result.status==='unreachable')write(`The server did not respond during validation (${result.errorCode||'unknown'}). Review its endpoint in Settings.\n`);
    }
    return result;
  }
  if (subcommand === 'serve-workspace') {
    if (!target || !args.workspaceId || !args.connectionId) throw new McpResourceError('mcp_workspace_root_and_ids_required', 'agentsam mcp serve-workspace <root> --workspace-id <id> --connection-id <id>');
    await serveNativeWorkspace({...options,root:target,workspaceId:args.workspaceId,connectionId:args.connectionId});
    return null;
  }

  if (['project-tools','project-call'].includes(subcommand)) {
    const result=await runLocalMcpProject(subcommand==='project-tools'?'tools':'call',target||'.',{
      cwd:options.cwd,trustProject:args.trustProject,allowWrite:args.writeAccess,
      tool:args.toolName,input:subcommand==='project-call'?JSON.parse(args.toolInput):{},
    });
    write(JSON.stringify(result,null,2)+'\n');
    return result;
  }

  if (['validate','inspect','install','test','build','dev','deploy'].includes(subcommand)) {
    const result = await runMcpProject(subcommand, target || '.', options);
    if (args.json || subcommand === 'inspect') write(JSON.stringify(result, null, 2) + '\n');
    else if (subcommand === 'validate') write(`Valid MCP project: ${result.manifest.name} · ${result.runtime} · ${result.transport}\n`);
    return result;
  }

  if (subcommand === 'create') {
    if (!target) {
      if (route.argv.length === 1 && interactiveMcp(args, options)) return runMcpServerWizard(options);
      throw new McpResourceError('input_invalid', 'Project name required. Run agentsam mcp factory create my-mcp-server, or agentsam mcp factory create in an interactive terminal.');
    }
    const preset = args.preset || 'heuristics';
    const result = await createMcpServerProject({
      projectName: target,
      preset,
      runtime: args.runtime || undefined,
      pythonSdkSource: args.pythonSdkSource || undefined,
      transport: args.transport || undefined,
      output: args.output || target,
      issuer: args.issuer || undefined,
      audience: args.audience || undefined,
      displayName: args.displayName || undefined,
      authMode: args.authMode || undefined,
      force: args.force,
    }, {
      cwd: options.cwd || process.cwd(),
    });

    if (args.json) {
      write(JSON.stringify(result, null, 2) + '\n');
      return result;
    }

    write(renderMcpCreationResult(result));
    return result;
  }

  if (subcommand === 'connect') {
    const name = target || IAM_MCP_SERVER;
    if (name !== IAM_MCP_SERVER) throw new McpResourceError('mcp_oauth_connection_unsupported:' + name);
    // This is user-consented, resource-scoped OAuth. Do not reuse the CLI
    // account token: its scope/audience may be invalid for the MCP worker.
    const login = options.authenticateImpl || authenticateViaBrowser;
    const grant = await login({
      home: options.home, env: options.env || process.env,
      input: options.input, output: options.output,
      scope: args.writeAccess ? IAM_MCP_WRITE_SCOPE : IAM_MCP_SCOPE,
      resource: IAM_MCP_RESOURCE,
      saveSession: false,
    });
    const grantedScopes = clean(grant?.scope).split(/\s+/);
    if (!clean(grant?.access_token) || !grantedScopes.includes('mcp:tools')) {
      throw new McpResourceError('mcp_oauth_scope_not_granted');
    }
    if (args.writeAccess && !grantedScopes.includes('iam:agent')) {
      throw new McpResourceError('mcp_oauth_agent_scope_not_granted');
    }
    if (grant.audience && grant.audience !== IAM_MCP_RESOURCE) {
      throw new McpResourceError('mcp_oauth_wrong_audience');
    }
    const lifetime = Number(grant.expires_in);
    const expiresAt = Number.isFinite(lifetime) && lifetime > 0
      ? new Date(Date.now() + lifetime * 1000).toISOString() : null;
    const existing = readMcpServer(name, options);
    const record = writeMcpServer(name, {
      name,
      url: IAM_MCP_RESOURCE,
      protocol: 'streamable_http',
      clients: existing?.clients?.length ? existing.clients : ['agentsam'],
      metadata: { ...(existing?.metadata || {}), provider: 'inneranimalmedia', resource_scoped_oauth: true },
      auth: {
        type: 'oauth',
        token: grant.access_token,
        refresh_token: grant.refresh_token || null,
        client_id: grant.client_id,
        scope: grant.scope,
        resource: IAM_MCP_RESOURCE,
        expires_at: expiresAt,
      },
    }, options);
    const status = describeMcpServer(record);
    if (args.json) write(JSON.stringify({ ok: true, connection: status }, null, 2) + '\n');
    else {
      write('  InnerAnimalMedia MCP OAuth connection saved.\n');
      write('  Resource: ' + IAM_MCP_RESOURCE + '\n');
      write('  Next: agentsam mcp doctor inneranimalmedia --json\n');
    }
    return { ok: true, connection: status };
  }

  if (subcommand === 'list') {
    if (args.bundles) {
      const bundles = listCloudflareMcpBundles().map((b) => ({
        ...b,
        suggested_oauth_scopes: scopesForCloudflareMcpBundle(b.name),
      }));
      if (args.json) {
        write(JSON.stringify({ bundles }, null, 2) + '\n');
        return bundles;
      }
      write('\n  Cloudflare MCP portal bundles\n\n');
      for (const b of bundles) {
        write(`  • ${b.name} — ${b.display_name}\n`);
        write(`      url:     ${b.url}\n`);
        write(`      packs:   ${(b.feature_packs || []).join(', ') || '(portal OAuth only)'}\n`);
        write(`      manage:  ${(b.portal_manage_scopes || []).join(', ')}\n`);
        write(`      scopes:  ${b.suggested_oauth_scopes.slice(0, 8).join(' ')}${b.suggested_oauth_scopes.length > 8 ? ' …' : ''}\n\n`);
      }
      return bundles;
    }

    if (args.catalog) {
      const catalog = listKnownServers(options);
      if (args.json) {
        write(JSON.stringify({ catalog }, null, 2) + '\n');
        return catalog;
      }
      write('\n  Known MCP Server Catalog\n\n');
      for (const s of catalog) {
        write(`  • ${s.name || s.server_key} (${s.display_name || s.name})\n`);
        write(`      url:       ${s.url || 'local stdio'}\n`);
        write(`      auth_type: ${s.auth_type || 'none'}\n`);
        write(`      protocol:  ${s.protocol || 'streamable_http'}\n\n`);
      }
      return catalog;
    }

    const servers = listMcpServers(options);
    if (args.json) {
      write(JSON.stringify({ servers: servers.map(publicMcpServer) }, null, 2) + '\n');
      return servers.map(publicMcpServer);
    }
    if (servers.length === 0) {
      write('  No MCP servers configured yet. Add one with: agentsam mcp connection add <name>\n');
      write('  Browse available servers: agentsam mcp discover catalog\n');
      return servers;
    }
    write('\n  Configured MCP servers · ' + servers.length + '\n\n');
    for (const server of servers) {
      const auth = server.auth?.token ? 'credential configured' : 'no credential';
      const target = server.protocol === 'stdio' ? 'local stdio' : server.url;
      write('  ' + server.name + ' · ' + target + ' · ' + auth + '\n');
      write('    Clients: ' + ((server.clients || []).join(', ') || 'none') + '\n');
      if (args.verbose) write('    Updated: ' + (server.updated_at || server.created_at || 'unknown') + '\n');
    }
    write('\n  Inspect: agentsam mcp diagnostics doctor <name>\n');
    return servers;
  }

  if (subcommand === 'scopes') {
    const name = target;
    if (!name) throw new Error('mcp_bundle_name_required');
    const bundle = getCloudflareMcpBundle(name);
    if (!bundle) {
      throw new Error(`unknown_cloudflare_mcp_bundle:${name}`);
    }
    const scopes = scopesForCloudflareMcpBundle(name);
    const payload = {
      bundle: bundle.name,
      url: bundle.url,
      feature_packs: bundle.feature_packs,
      capability_ids: bundle.capability_ids,
      permission_packs: bundle.feature_packs || [],
      permission_capabilities: bundle.capability_ids || [],
      scope_expansion_requires_plugin_catalog: Boolean((bundle.feature_packs || []).length || (bundle.capability_ids || []).length),
      portal_manage_scopes: bundle.portal_manage_scopes,
      oauth_scopes: scopes,
      authorize_hint: 'agentsam cloudflare login --pack ' + (bundle.feature_packs || []).join(',') + ' --capability ' + (bundle.capability_ids || []).join(','),
      note: 'Provider scopes are resolved by the host from the registered Cloudflare plugin permission catalog.',
    };
    if (args.json) {
      write(JSON.stringify(payload, null, 2) + '\n');
      return payload;
    }
    write(`\n  OAuth scopes for MCP bundle: ${name}\n`);
    write(`      URL:    ${bundle.url}\n`);
    write(`      Packs:  ${(bundle.feature_packs || []).join(', ') || '(none)'}\n`);
    write(`      Manage: ${(bundle.portal_manage_scopes || []).join(', ')}\n`);
    write(`      Scopes (${scopes.length}):\n`);
    for (const s of scopes) write(`        • ${s}\n`);
    write(`\n  ${payload.authorize_hint}\n\n`);
    return payload;
  }

  if (subcommand === 'add') {
    const name = target;
    if (!name) {
      throw new Error('mcp_server_name_required: agentsam mcp add <name> [--url <url>]');
    }

    const preset = resolveServerPreset(name, options);
    const isStdio = preset?.protocol === 'stdio';
    const url = args.url || preset?.url;

    if (!isStdio && !url) {
      throw new Error(`missing_url: specify --url for custom MCP server "${name}" (or use a catalog name from: agentsam mcp list --catalog)`);
    }

    let requestedClients = ['cursor'];
    if (args.client) {
      if (args.client === 'all') {
        const detected = detectInstalledClients(options);
        requestedClients = detected.length > 0 ? detected : ['cursor', 'claude'];
      } else {
        requestedClients = [args.client];
      }
    } else if (preset?.defaultClients?.length) {
      requestedClients = preset.defaultClients;
    }

    if (isStdio && (args.url || args.token)) throw new McpResourceError('browsermcp_local_stdio_does_not_accept_url_or_token', 'agentsam mcp add browsermcp --client agentsam');
    if (isStdio && requestedClients.includes('chatgpt')) throw new McpResourceError('stdio_mcp_requires_local_host', 'agentsam mcp add browsermcp --client agentsam');

    const cfBundle = getCloudflareMcpBundle(name);
    const packHint = args.pack || (cfBundle?.feature_packs || [])[0] || '';

    const serverConfig = {
      name,
      url: url || '',
      protocol: preset?.protocol || 'streamable_http',
      ...(isStdio ? { command: preset.command, args: [...preset.args] } : {}),
      auth: args.token
        ? { type: preset?.auth_type === 'none' ? 'bearer' : (preset?.auth_type || 'bearer'), token: args.token }
        : null,
      clients: requestedClients,
      metadata: {
        ...(preset
          ? {
              preset: name,
              description: preset.description,
              provider: preset.provider || null,
              kind: preset.kind || null,
              feature_packs: preset.feature_packs || [],
              capability_ids: preset.capability_ids || [],
              portal_manage_scopes: preset.portal_manage_scopes || [],
            }
          : {}),
        pack_hint: packHint || null,
      },
    };

    const written = writeMcpServer(name, serverConfig, options);

    const syncedAdapters = [];
    for (const c of requestedClients) {
      const res = syncServerToClient(c, name, serverConfig, options);
      syncedAdapters.push(res);
    }

    const ping = await (options.pingMcpServerImpl || pingMcpServer)(serverConfig, options);
    const scopePreview = cfBundle ? scopesForCloudflareMcpBundle(name) : null;

    if (args.json) {
      const payload = {
        ok: true,
        server: publicMcpServer(written),
        syncedAdapters,
        ping,
        cloudflare_bundle: cfBundle
          ? {
              feature_packs: cfBundle.feature_packs,
              portal_manage_scopes: cfBundle.portal_manage_scopes,
              suggested_oauth_scopes: scopePreview,
            }
          : null,
      };
      write(JSON.stringify(payload, null, 2) + '\n');
      return payload;
    }

    write(`\n  ✓ Configured MCP server: ${name}\n`);
    write(`      Authority:   ~/.agentsam/mcp/${name}.json\n`);
    if (isStdio) write(`      Command:     ${serverConfig.command} ${serverConfig.args.join(' ')} (local only)\n`);
    else write(`      URL:         ${url}\n`);
    write(`      Protocol:    ${serverConfig.protocol}\n`);
    for (const a of syncedAdapters) {
      write(`      Adapter:     ${a.client} -> ${a.configPath}\n`);
    }
    if (ping.ok) {
      write(`      Ping:        ${mcpPingLabel(ping, isStdio)} (${ping.latencyMs}ms${ping.transport ? `, ${ping.transport}` : ''})\n`);
    } else {
      write(`      Ping:        ⚠ Warning (${ping.error || 'unreachable'})\n`);
    }
    if (isStdio) write('      Pairing:     Compare the six-digit code in the Browser MCP extension and click Allow.\n');
    if (cfBundle) {
      write(`      CF packs:    ${(cfBundle.feature_packs || []).join(', ') || '(portal-hosted OAuth)'}\n`);
      write(`      Portal:      ${(cfBundle.portal_manage_scopes || []).join(', ')}\n`);
      write(`      Upgrade:     agentsam mcp scopes ${name}\n`);
      write(`                  (CF-connected users: ensure agentsam pack includes mcp-portals.*)\n`);
    }
    write('\n');
    return { ok: true, server: publicMcpServer(written), syncedAdapters, ping };
  }

  if (subcommand === 'status') {
    const name = target || 'inneranimalmedia';
    const server = readMcpServer(name, options);
    if (!server) {
      if (args.json) {
        write(JSON.stringify({ ok: false, error: 'server_not_configured', name }) + '\n');
        return null;
      }
      write(`  MCP server "${name}" is not configured. Run: agentsam mcp connection ${name === IAM_MCP_SERVER ? 'connect' : 'add'} ${name}\n`);
      return null;
    }

    const resource = await probeMcpServer(server, name, options);
    const ping = resource.error
      ? { ok:false, error:resource.error, next:resource.next }
      : await (options.pingMcpServerImpl || pingMcpServer)(resource.server, options);
    const clientStatuses = (server.clients || ['cursor']).map((c) =>
      safeClientStatus(c, name, options),
    );

    const report = {
      name,
      url: server.url || null,
      protocol: server.protocol,
      ...(server.protocol === 'stdio' ? { command: server.command, args: server.args, pairingStatus: 'unverified' } : {}),
      ping,
      clients: clientStatuses,
      hasAuth: Boolean(server.auth?.token),
      metadata: server.metadata || {},
    };

    if (args.json) {
      write(JSON.stringify(report, null, 2) + '\n');
      return report;
    }

    write(`\n  MCP Server Status: ${name}\n`);
    if (server.protocol === 'stdio') {
      write(`      Local:     ${server.command} ${(server.args || []).join(' ')}\n`);
      write(`      Server:    ${ping.ok ? 'Initialized (browser approval unverified)' : `Unavailable (${ping.error})`}\n`);
      write('      Pairing:   Confirm the code in the Browser MCP extension.\n');
    } else {
      write(`      URL:       ${server.url}\n`);
      write(`      Ping:      ${mcpPingLabel(ping, false)}${ping.latencyMs == null ? '' : ` (${ping.latencyMs}ms)`}\n`);
      write(`      Auth:      ${report.hasAuth ? '✓ Bearer token present' : '○ No auth token'}\n`);
    }
    for (const c of clientStatuses) {
      write(`      ${c.client}:    ${c.configured ? '✓ Configured' : '○ Not configured'} (${c.path})\n`);
    }
    write('\n');
    return report;
  }

  if (subcommand === 'doctor') {
    const name = target || 'inneranimalmedia';
    const server = readMcpServer(name, options);

    if (!server) {
      const errPayload = { ok: false, error: 'server_not_configured', name };
      if (args.json) write(JSON.stringify(errPayload, null, 2) + '\n');
      else write(`  MCP server "${name}" is not configured. Run: agentsam mcp connection ${name === IAM_MCP_SERVER ? 'connect' : 'add'} ${name}\n`);
      return errPayload;
    }

    const preset = resolveServerPreset(name, options);
    const resource = await probeMcpServer(server, name, options);
    const ping = resource.error
      ? { ok:false, error:resource.error, next:resource.next }
      : await (options.pingMcpServerImpl || pingMcpServer)(resource.server, options);
    const clientStatuses = (server.clients || ['cursor']).map((c) =>
      safeClientStatus(c, name, options),
    );
    const toolsProbe = ping.ok ? await (options.listMcpToolsImpl || listMcpTools)(resource.server, options) : { count: 0, tools: [] };

    const detectedClients = detectInstalledClients(options);
    const cfBundle = getCloudflareMcpBundle(name);
    const diagnostics = {
      name,
      authorityPath: `~/.agentsam/mcp/${name}.json`,
      url: server.url || null,
      connectivity: ping.ok ? (server.protocol === 'stdio' ? 'server_initialized_pairing_unverified' : ping.transport === 'http_jsonrpc_ping' ? 'endpoint_reachable_mcp_unverified' : 'pass') : 'fail',
      ...(server.protocol === 'stdio' ? { command: server.command, args: server.args, pairingStatus: 'unverified', pairingHint: 'Compare the six-digit code in the Browser MCP extension and click Allow.' } : {}),
      latencyMs: ping.latencyMs,
      transport: ping.transport || null,
      authConfigured: Boolean(server.auth?.token),
      discoveredTools: toolsProbe.count,
      toolDiscovery: !ping.ok ? 'not_attempted' : toolsProbe.error ? 'failed' : 'verified',
      clients: clientStatuses,
      detectedHostClients: detectedClients,
      catalog: preset
        ? {
            auth_type: preset.auth_type,
            protocol: preset.protocol,
            provider: preset.provider,
            feature_packs: preset.feature_packs || [],
            portal_manage_scopes: preset.portal_manage_scopes || [],
          }
        : null,
      cloudflare_oauth_hint: cfBundle
        ? {
            packs: cfBundle.feature_packs,
            scopes: scopesForCloudflareMcpBundle(name),
            note: 'Authorize packs via agentsam cloudflare permissions — not the full scope catalog.',
          }
        : null,
    };

    if (args.json) {
      write(JSON.stringify(diagnostics, null, 2) + '\n');
      return diagnostics;
    }

    write(`\n  AgentSam MCP Doctor · ${name}\n\n`);
    write(`  [1] Authority state:   ✓ Valid (~/.agentsam/mcp/${name}.json)\n`);
    write(`  [2] ${server.protocol === 'stdio' ? 'Local process' : 'Endpoint ping'}:     ${mcpPingLabel(ping, server.protocol === 'stdio')}${ping.latencyMs == null ? '' : ` (${ping.latencyMs}ms)`}\n`);
    write(`  [3] Catalog:           ${preset ? `${preset.auth_type} / ${preset.protocol}` : 'custom'}\n`);
    write(`  [4] Auth credential:   ${server.protocol === 'stdio' ? 'Extension pairing (user approves locally)' : diagnostics.authConfigured ? '✓ Token configured' : '○ Unauthenticated / public'}\n`);
    write(`  [5] Tool discovery:    ${diagnostics.toolDiscovery === 'not_attempted' ? '○ Not attempted' : diagnostics.toolDiscovery === 'failed' ? '✗ Discovery failed' : `✓ Found ${toolsProbe.count} tools`}\n`);
    write(`  [6] Client adapters:\n`);
    for (const c of clientStatuses) {
      write(`        • ${c.client}: ${c.configured ? '✓ Synced' : '✗ Desynced'} (${c.path})\n`);
    }
    if (cfBundle) {
      write(`  [7] CF portal packs:   ${(cfBundle.feature_packs || []).join(', ') || '—'}\n`);
      write(`      Portal manage:     ${(cfBundle.portal_manage_scopes || []).join(', ')}\n`);
    }
    write('\n');
    return diagnostics;
  }

  if (subcommand === 'tools' || subcommand === 'call') {
    if (!target) throw new McpResourceError('mcp_server_name_required', 'agentsam mcp list');
    const server = readMcpServer(target, options);
    if (!server) throw new McpResourceError(`mcp_server_not_configured:${target}`, `agentsam mcp add ${target}`);
    const resource = await probeMcpServer(server, target, options);
    if (resource.error) throw new McpResourceError(resource.error, `agentsam mcp doctor ${target}`);
    if (subcommand === 'tools') {
      const result = await (options.listMcpToolsImpl || listMcpTools)(resource.server, options);
      if (args.json) write(JSON.stringify(result, null, 2) + '\n');
      else {
        if (result.error) write(`  MCP tool discovery failed: ${result.error}\n`);
        else for (const tool of result.tools || []) write(`  ${tool.name}  ${tool.description || ''}\n`);
      }
      return result;
    }
    if (!args.toolName) throw new McpResourceError('mcp_tool_name_required: use --tool <name>', `agentsam mcp tools ${target}`);
    let payload;
    try { payload = JSON.parse(args.toolInput); }
    catch { throw new McpResourceError('mcp_tool_input_invalid_json', 'pass a JSON object to --input'); }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new McpResourceError('mcp_tool_input_object_required', 'pass a JSON object to --input');
    // An explicit CLI call is required. No browser automation runs on install
    // or from untrusted catalog metadata.
    const result = await (options.callMcpToolImpl || callMcpTool)(resource.server, args.toolName, payload, options);
    // Store bounded metadata only. Never persist page text, screenshots,
    // Browser MCP pairing secrets or raw browser commands in telemetry.
    recordToolReceipt({
      tool_key: `mcp:${target}:${args.toolName}`,
      source_client: 'agentsam',
      status: result.ok ? 'success' : 'failure',
      duration_ms: result.latencyMs || 0,
      error_code: result.ok ? null : 'mcp_tool_execution_failed',
      failure_origin: result.ok ? null : 'tool',
    }, options);
    if (args.json) write(JSON.stringify(result, null, 2) + '\n');
    else write(result.ok ? JSON.stringify(result.result, null, 2) + '\n' : `  MCP tool failed: ${result.error}\n`);
    return result;
  }

  if (subcommand === 'remove') {
    const name = target;
    if (!name) throw new Error('mcp_server_name_required');

    const server = readMcpServer(name, options);
    const targetClients = args.client
      ? (args.client === 'all' ? (server?.clients || ['cursor', 'claude']) : [args.client])
      : (server?.clients || ['cursor', 'claude']);

    const removedAdapters = [];
    for (const c of targetClients) {
      const res = removeServerFromClient(c, name, options);
      removedAdapters.push(res);
    }

    let deletedAuthority = false;
    if (!args.client || args.client === 'all') {
      deletedAuthority = deleteMcpServer(name, options);
    }

    const result = { name, removedAdapters, deletedAuthority };
    if (args.json) {
      write(JSON.stringify(result, null, 2) + '\n');
      return result;
    }

    write(`\n  ✓ Removed MCP server: ${name}\n`);
    for (const r of removedAdapters) {
      if (r.removed) write(`      Removed from client adapter: ${r.client} (${r.configPath})\n`);
    }
    if (deletedAuthority) {
      write(`      Deleted authority: ~/.agentsam/mcp/${name}.json\n`);
    }
    write('\n');
    return result;
  }

  write(`  Unknown mcp subcommand: "${subcommand}". Use "agentsam mcp --help" for guidance.\n`);
  return null;
}
