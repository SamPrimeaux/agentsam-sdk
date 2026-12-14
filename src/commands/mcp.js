import {
  deleteMcpServer,
  detectInstalledClients,
  getCloudflareMcpBundle,
  inspectClientAdapter,
  listCloudflareMcpBundles,
  listKnownServers,
  listMcpServers,
  listMcpTools,
  callMcpTool,
  listOfferableMcpServerConnections,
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
import { createMcpServerProject } from '../lib/scaffold/mcp-server.js';
import { runMcpProject, runLocalMcpProject } from '../lib/scaffold/mcp-project.js';
import { requestCustomMcpRegistration, serveNativeWorkspace } from '../mcp/server/studio-host.js';
import { listMcpServerPresets } from '../lib/scaffold/templates/mcp-server/presets.js';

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

export function parseMcpArgs(argv = []) {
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
    else if (arg === '--json') json = true;
    else if (arg === '--catalog' || arg === '--all') catalog = true;
    else if (arg === '--bundles' || arg === '--cloudflare') bundles = true;
    else if (arg === '--help' || arg === '-h') help = true;
  }

  return {
    subcommand,
    target: target.startsWith('--') ? '' : target,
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
    json,
    catalog,
    bundles,
    help,
  };
}

function renderHelp(options = {}) {
  const clients = listRegisteredClients(options);
  const cfBundles = listCloudflareMcpBundles();
  const offerable = listOfferableMcpServerConnections();
  const templateRows = listMcpServerPresets().map((preset) =>
    `    ${preset.key.padEnd(18)} ${preset.display_name}`
  ).join('\n');

  const presetRows = offerable.map((s) => {
    const key = (s.connection_key || '').padEnd(28);
    return `    ${key} ${s.url}`;
  }).join('\n');

  const clientRows = clients.map((c) => {
    const key = c.client_key.padEnd(24);
    return `    ${key} ${c.display_name}`;
  }).join('\n');

  const bundleRows = cfBundles.map((b) => {
    const key = b.name.padEnd(28);
    const packs = (b.feature_packs || []).join(',') || '—';
    return `    ${key} packs=[${packs}]  manage=${(b.portal_manage_scopes || []).join(',')}`;
  }).join('\n');

  return `
  AgentSam · MCP Factory + Client Management

  Usage:
    agentsam mcp create <name> [--preset <preset>] [--runtime cloudflare-worker|node|python] [--python-sdk-source <dir>] [--transport streamable_http|stdio] [--output <dir>] [--issuer <url>] [--audience <url>] [--oauth|--public] [--force]
    agentsam mcp validate|inspect|install|test|build|dev|deploy [<project-dir>]
    agentsam mcp project-tools <dir> --trust-project
    agentsam mcp project-call <dir> --trust-project --tool <name> [--input <json>] [--write]
    agentsam mcp register <name> --url <https-url> --trust-server [--oauth|--no-auth|--optional-auth] [--tunnel] [--description <text>]
    agentsam mcp serve-workspace <root> --workspace-id <id> --connection-id <id>
    agentsam mcp add <name> [--client <client>|all] [--url <url>] [--token <token>]
    agentsam mcp add browsermcp --client agentsam  Local Chrome extension MCP (Node 20+)
    agentsam mcp connect inneranimalmedia [--write]     Built-in IAM compatibility connection (not required for other MCP integrations)
    agentsam mcp list [--catalog|--bundles] [--json]
    agentsam mcp status [<name>] [--json]
    agentsam mcp tools <name> [--json]
    agentsam mcp call <name> --tool <tool> --input '{\"commands\":\"tab list\"}' [--json]
    agentsam mcp doctor [<name>] [--json]
    agentsam mcp remove <name> [--client <client>|all]
    agentsam mcp scopes <cloudflare-bundle> [--json]

  Notes:
    • Client adapters = IDE hosts (cursor, claude, chatgpt, agentsam).
    • Offerable MCP server connections include every CF portal hostname (see below).
    • CF OAuth: pick packs (agentsam, developer_platform, zero_trust, …) or pack \`all\` (~315 scopes).
    • mcp-portals.read/write come with the agentsam pack for CF-connected portal management.

  MCP server templates:
${templateRows}

  Offerable MCP server connections:
${presetRows}

  Cloudflare MCP bundles (granular packs):
${bundleRows}

  Recognized client adapters:
${clientRows}
`;
}

export async function runMcp(argv = [], options = {}) {
  const args = parseMcpArgs(argv);
  const write = options.write || ((text) => process.stdout.write(text));

  if (args.help || !args.subcommand) {
    write(renderHelp(options));
    return null;
  }

  const { subcommand, target } = args;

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
    if (!target) throw new Error('mcp_project_name_required');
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

    write(`\n  ✓ Generated MCP server: ${result.display_name}\n`);
    write(`      preset:    ${result.preset}\n`);
    write(`      output:    ${result.output_dir}\n`);
    write(`      manifest:  ${result.manifest_path}\n`);
    write(`      runtime:   ${result.runtime}\n`);
    write(`      endpoint:  ${result.transport} ${result.endpoint_path || ""}\n`);
    write(`      tools:     ${result.tool_count} executable tools\n`);
    write(`      auth:      ${result.auth_mode}\n`);
    write(`      verify:    ${result.test_command}\n\n`);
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
        write(`      url:       ${s.url}\n`);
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
      write('  No MCP servers configured yet. Add one with: agentsam mcp add inneranimalmedia\n');
      write('  Cloudflare portals: agentsam mcp list --bundles\n');
      return servers;
    }
    write('\n  Configured MCP Servers (Authority: ~/.agentsam/mcp/)\n\n');
    for (const s of servers) {
      write(`  • ${s.name}\n`);
      write(`      url:     ${s.url}\n`);
      write(`      clients: ${(s.clients || []).join(', ') || 'none'}\n`);
      write(`      auth:    ${s.auth?.token ? 'bearer token configured' : 'none'}\n`);
      write(`      updated: ${s.updated_at || s.created_at || 'unknown'}\n\n`);
    }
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
      write(`      Ping:        ${isStdio ? '✓ MCP initialized; browser approval unverified' : '✓ Connected'} (${ping.latencyMs}ms${ping.transport ? `, ${ping.transport}` : ''})\n`);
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
      write(`  MCP server "${name}" is not configured. Run: agentsam mcp connect ${name}\n`);
      return null;
    }

    const resource = await probeMcpServer(server, name, options);
    const ping = resource.error
      ? { ok:false, error:resource.error, next:resource.next }
      : await (options.pingMcpServerImpl || pingMcpServer)(resource.server, options);
    const clientStatuses = (server.clients || ['cursor']).map((c) =>
      inspectClientAdapter(c, name, options),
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
      write(`      Ping:      ${ping.ok ? `✓ Active (${ping.latencyMs}ms)` : `✗ Error: ${ping.error}`}\n`);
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
      else write(`  MCP server "${name}" is not configured.\n`);
      return errPayload;
    }

    const preset = resolveServerPreset(name, options);
    const resource = await probeMcpServer(server, name, options);
    const ping = resource.error
      ? { ok:false, error:resource.error, next:resource.next }
      : await (options.pingMcpServerImpl || pingMcpServer)(resource.server, options);
    const clientStatuses = (server.clients || ['cursor']).map((c) =>
      inspectClientAdapter(c, name, options),
    );
    const toolsProbe = ping.ok ? await (options.listMcpToolsImpl || listMcpTools)(resource.server, options) : { count: 0, tools: [] };

    const detectedClients = detectInstalledClients(options);
    const cfBundle = getCloudflareMcpBundle(name);
    const diagnostics = {
      name,
      authorityPath: `~/.agentsam/mcp/${name}.json`,
      url: server.url || null,
      connectivity: ping.ok ? (server.protocol === 'stdio' ? 'server_initialized_pairing_unverified' : 'pass') : 'fail',
      ...(server.protocol === 'stdio' ? { command: server.command, args: server.args, pairingStatus: 'unverified', pairingHint: 'Compare the six-digit code in the Browser MCP extension and click Allow.' } : {}),
      latencyMs: ping.latencyMs,
      transport: ping.transport || null,
      authConfigured: Boolean(server.auth?.token),
      discoveredTools: toolsProbe.count,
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
    write(`  [2] ${server.protocol === 'stdio' ? 'Local process' : 'Endpoint ping'}:     ${ping.ok ? (server.protocol === 'stdio' ? '✓ MCP initialized; browser pairing not verified' : `✓ Reachable (${ping.latencyMs}ms)`) : `✗ Unavailable (${ping.error})`}\n`);
    write(`  [3] Catalog:           ${preset ? `${preset.auth_type} / ${preset.protocol}` : 'custom'}\n`);
    write(`  [4] Auth credential:   ${server.protocol === 'stdio' ? 'Extension pairing (user approves locally)' : diagnostics.authConfigured ? '✓ Token configured' : '○ Unauthenticated / public'}\n`);
    write(`  [5] Tool discovery:    ${toolsProbe.count > 0 ? `✓ Found ${toolsProbe.count} tools` : '○ 0 tools discovered'}\n`);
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
