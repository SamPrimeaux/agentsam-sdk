/**
 * MCP command tree. Presentation and alias normalization only; execution still
 * belongs to commands/mcp.js and the existing MCP authority/client adapters.
 */
export const MCP_GROUPS = Object.freeze([
  { id: 'connection', aliases: ['connections'], label: 'Connections', summary: 'Configure, register, connect or remove servers', commands: [
    { id: 'list', legacy: 'list', usage: '[--json]', summary: 'List configured servers', immediate: true },
    { id: 'add', legacy: 'add', usage: '<name> [--client <client>|all] [--url <url>] [--token <token>] [--pack <pack>]', summary: 'Configure a local server and sync adapters' },
    { id: 'register', legacy: 'register', usage: '<name> --url <https-url> --trust-server [--oauth|--no-auth|--optional-auth] [--tunnel] [--display-name <text>] [--description <text>]', summary: 'Register a trusted remote server with Studio' },
    { id: 'connect', legacy: 'connect', usage: '[inneranimalmedia] [--write]', summary: 'Authorize the built-in IAM resource-scoped OAuth connection' },
    { id: 'remove', legacy: 'remove', usage: '<name> [--client <client>|all]', summary: 'Remove server authority and/or client adapters' },
    { id: 'status', legacy: 'status', usage: '[<name>] [--json]', summary: 'Inspect a server connection', serverPicker: true },
  ] },
  { id: 'discover', aliases: ['catalog', 'discovery'], label: 'Discover', summary: 'Browse available servers, Cloudflare bundles and templates', commands: [
    { id: 'catalog', legacy: 'list', flags: ['--catalog'], usage: '[--json]', summary: 'List known server presets', immediate: true },
    { id: 'bundles', legacy: 'list', flags: ['--bundles'], usage: '[--json]', summary: 'Show Cloudflare portal bundles and permission packs', immediate: true },
    { id: 'templates', legacy: 'templates', usage: '[--json]', summary: 'Show available server factory templates', immediate: true },
  ] },
  { id: 'tools', aliases: ['tool'], label: 'Tools', summary: 'Inspect and invoke a server tool', commands: [
    { id: 'list', legacy: 'tools', usage: '<name> [--json]', summary: 'Discover tools on a configured server', serverPicker: true },
    { id: 'call', legacy: 'call', usage: '<name> --tool <tool> [--input <json>] [--json]', summary: 'Invoke one explicitly selected tool' },
  ] },
  { id: 'factory', aliases: [], label: 'Factory', summary: 'Create, build, validate and deploy your own MCP servers', commands: [
    { id: 'create', legacy: 'create', usage: '<name> [--preset <preset>] [--runtime cloudflare-worker|node|python] [--python-sdk-source <dir>] [--transport streamable_http|stdio] [--output <dir>] [--issuer <url>] [--audience <url>] [--oauth|--public] [--force]', summary: 'Scaffold a runnable MCP server' },
    ...['validate', 'inspect', 'install', 'test', 'build', 'dev', 'deploy'].map(id => ({ id, legacy: id, usage: '[<project-dir>] [--json]', summary: id[0].toUpperCase() + id.slice(1) + ' an MCP project' })),
    { id: 'project-tools', legacy: 'project-tools', usage: '<dir> --trust-project', summary: 'Inspect a trusted local project’s tools' },
    { id: 'project-call', legacy: 'project-call', usage: '<dir> --trust-project --tool <name> [--input <json>] [--write]', summary: 'Invoke a tool from a trusted local project' },
    { id: 'serve-workspace', legacy: 'serve-workspace', usage: '<root> --workspace-id <id> --connection-id <id>', summary: 'Serve an authorized native workspace' },
  ] },
  { id: 'client', aliases: ['clients'], label: 'Clients', summary: 'Inspect host adapters and synchronize configured servers', commands: [
    { id: 'list', legacy: 'clients', usage: '[--json]', summary: 'Show recognized host adapters and local detection', immediate: true },
    { id: 'install', legacy: 'client-install', usage: '<name> --client <client>|all', summary: 'Sync an existing server to selected client adapters' },
    { id: 'remove', legacy: 'client-remove', usage: '<name> --client <client>|all', summary: 'Remove selected adapters, keeping the server authority' },
  ] },
  { id: 'permissions', aliases: ['permission'], label: 'Permissions', summary: 'Inspect provider permission scopes before authorization', commands: [
    { id: 'scopes', legacy: 'scopes', usage: '<cloudflare-bundle> [--json]', summary: 'Show Cloudflare permission packs and scopes' },
  ] },
  { id: 'diagnostics', aliases: ['diagnostic'], label: 'Diagnostics', summary: 'Inspect server connectivity and tool discovery', commands: [
    { id: 'doctor', legacy: 'doctor', usage: '[<name>] [--json]', summary: 'Probe a server and its client adapters', serverPicker: true },
    { id: 'status', legacy: 'status', usage: '[<name>] [--json]', summary: 'Inspect connection status', serverPicker: true },
  ] },
]);

export const MCP_ROOT_USAGE = Object.freeze(MCP_GROUPS.map(group => 'agentsam mcp ' + group.id + ' --help'));
const FLAG = value => typeof value === 'string' && value.startsWith('-');

export function resolveMcpRoute(argv = []) {
  const args = [...argv];
  if (args[0] === 'help') return resolveMcpRoute([...args.slice(1), '--help']);
  const first = args[0] || '';
  const second = args[1] || '';
  const help = args.includes('--help') || args.includes('-h');
  const group = MCP_GROUPS.find(row => row.id === first || row.aliases.includes(first));
  const command = group?.commands.find(row => row.id === second);

  // Keep the established flat grammar "mcp tools <server>". In particular
  // a server named list/call is still selectable without a second positional.
  if (first === 'tools' && second && !FLAG(second) && (!command || (!help && !args[2]?.match(/^[^-]/)))) {
    const legacy = group.commands[0];
    return { kind: 'command', group, command: legacy, argv: args, help };
  }
  if (group) {
    if (!second || FLAG(second)) return { kind: 'group', group, argv: args, help };
    if (!command) return { kind: 'unknown', group, argv: args, help };
    return { kind: 'command', group, command, argv: [command.legacy, ...args.slice(2), ...(command.flags || [])], help };
  }
  if (!first || FLAG(first)) return { kind: 'root', argv: args, help };
  for (const candidate of MCP_GROUPS) {
    const command = candidate.commands.find(row => row.legacy === first && !row.flags);
    if (command) return { kind: 'command', group: candidate, command, argv: args, help };
  }
  return { kind: 'unknown', argv: args, help };
}

export function mcpHelpData(route) {
  const groups = route?.group ? [route.group] : MCP_GROUPS;
  return {
    groups: groups.map(group => ({
      id: group.id, label: group.label, summary: group.summary,
      commands: (route?.command && route.help ? [route.command] : group.commands).map(command => ({
        id: command.id, summary: command.summary,
        usage: ['agentsam mcp', group.id, command.id, command.usage].filter(Boolean).join(' '),
        ...(command.legacy !== 'client-install' && command.legacy !== 'client-remove' && command.legacy !== 'clients' && command.legacy !== 'templates'
          ? { legacy: ['agentsam mcp', command.legacy, ...(command.flags || [])].join(' ') } : {}),
      })),
    })),
  };
}

export function renderMcpHelp(route = {}) {
  const data = mcpHelpData(route);
  const lines = ['', '  AgentSam · MCP' + (route.group ? ' / ' + route.group.label : ''), ''];
  if (!route.group) {
    lines.push('  Manage tool servers, connections, clients and integrations.', '', '  Usage: agentsam mcp <group> <command> [options]', '');
    for (const group of MCP_GROUPS) lines.push('    ' + group.id.padEnd(14) + group.summary);
    lines.push('', '  Examples:', '    agentsam mcp connection add cloudflare-api --client cursor',
      '    agentsam mcp permissions scopes cloudflare-bindings',
      '    agentsam mcp client list   (agentsam, cursor, claude, chatgpt)', '',
      '  Choose a group with: agentsam mcp <group> --help',
      '  Legacy flat commands remain supported. Catalogs and scopes are opt-in.', '');
  } else {
    lines.push('  ' + route.group.summary + '.', '');
    for (const command of data.groups[0].commands) {
      lines.push('    ' + command.usage, '      ' + command.summary);
      if (command.legacy) lines.push('      Legacy: ' + command.legacy);
    }
    if (route.group.id === 'connection') lines.push('', '  add configures a local adapter; register requires trusted Studio registration; connect is IAM OAuth.');
    lines.push('', '  Back: agentsam mcp --help', '');
  }
  return lines.join('\n');
}
