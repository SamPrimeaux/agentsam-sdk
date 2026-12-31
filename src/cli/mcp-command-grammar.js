import { MCP_RUNTIME_TARGETS } from '../lib/scaffold/templates/mcp-server/runtime-adapters.js';

/**
 * MCP command tree. Presentation and alias normalization only; execution still
 * belongs to commands/mcp.js and the existing MCP authority/client adapters.
 */
export const MCP_GROUPS = Object.freeze([
  { id: 'connection', aliases: ['connections'], label: 'Connections', summary: 'Configure, register, connect or remove servers', commands: [
    { id: 'list', legacy: 'list', usage: '[--json]', summary: 'List configured servers', immediate: true },
    { id: 'add', legacy: 'add', usage: '<name> [--client <client>|all] [--url <url>] [--token <token>] [--pack <pack>]', summary: 'Configure a local server and sync adapters' },
    { id: 'register', legacy: 'register', usage: '<name> --url <https-url> --trust-server [--oauth|--no-auth|--optional-auth] [--tunnel] [--display-name <text>] [--description <text>]', summary: 'Register a trusted remote server with AgentSam' },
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
    { id: 'create', legacy: 'create', usage: '[<name>] [options]', summary: 'Create a runnable MCP server (guided without a name)' },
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
    { id: 'status', legacy: 'status', usage: '[<name>] [--json]', summary: 'Inspect connection status', serverPicker: true, discoverable: false },
  ] },
]);

export const MCP_CREATE_EXAMPLES = Object.freeze(MCP_RUNTIME_TARGETS.map(target => ({
  label: target.label,
  hint: target.hint,
  command: 'agentsam mcp factory create my-mcp-server --runtime ' + target.runtime + ' --transport ' + target.transport + (target.transport === 'streamable_http' ? ' --oauth' : ''),
})));
const MCP_CREATE_OPTIONS = Object.freeze([
  { flag: '--preset heuristics', description: 'Built-in health, info, text and math tools' },
  { flag: '--output ./my-mcp-server', description: 'Choose a different output directory' },
  { flag: '--python-sdk-source <directory>', description: 'Use a local Python SDK checkout (Python target only)' },
  { flag: '--issuer <url>', description: 'OAuth issuer from your chosen identity provider (HTTP only)' },
  { flag: '--audience <url>', description: 'Resource URL (HTTP only)' },
  { flag: '--public', description: 'Unauthenticated HTTP loopback testing only' },
  { flag: '--force', description: 'Overwrite generated files in an existing directory' },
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
      commands: (route?.command && route.help ? [route.command] : group.commands.filter(command => command.discoverable !== false)).map(command => ({
        id: command.id, summary: command.summary,
        usage: ['agentsam mcp', group.id, command.id, command.usage].filter(Boolean).join(' '),
        ...(group.id === 'factory' && command.id === 'create' ? { examples: MCP_CREATE_EXAMPLES, options: MCP_CREATE_OPTIONS } : {}),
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
    lines.push('', '  Examples:', '    agentsam mcp factory create',
      '    agentsam mcp discover templates',
      '    agentsam mcp client list   (agentsam, cursor, claude, chatgpt)', '',
      '  Choose a group with: agentsam mcp <group> --help',
      '  Legacy flat commands remain supported. Catalogs and scopes are opt-in.', '');
  } else {
    lines.push('  ' + route.group.summary + '.', '');
    for (const command of data.groups[0].commands) {
      lines.push('    ' + command.usage, '      ' + command.summary);
      if (command.legacy && route.command) lines.push('      Legacy: ' + command.legacy);
      if (command.examples && route.command) {
        lines.push('', '  Guided setup:', '    agentsam mcp factory create',
          '', '  Quick local default:', '    agentsam mcp factory create my-mcp-server',
          '', '  Choose a runtime (run one):');
        for (const example of command.examples) lines.push('    ' + example.label + ' — ' + example.hint, '      ' + example.command);
        lines.push('', '  Local HTTP testing without OAuth:',
          '    agentsam mcp factory create my-mcp-server --runtime node --transport streamable_http --public',
          '', '  Optional flags (add to a create command):');
        for (const option of command.options) lines.push('    ' + option.flag, '      ' + option.description);
        lines.push('', '  HTTP OAuth requires issuer, resource audience and a token verifier before authenticated use.');
      }
    }
    if (route.group.id === 'factory' && route.command && ['validate','inspect','install','test','build','dev','deploy'].includes(route.command.id)) {
      const verb = route.command.id;
      lines.push('', '  Run from your MCP project:', '    agentsam mcp factory ' + verb + ' .',
        '', '  Or run from its parent directory:', '    agentsam mcp factory ' + verb + ' ./my-mcp-server');
      if (verb === 'deploy') lines.push('  Deployment is supported only for the explicitly selected Cloudflare Worker target.');
    }
    if (route.group.id === 'connection') lines.push('', '  add configures a local adapter; register requires trusted AgentSam registration; connect is IAM OAuth.');
    lines.push('', '  Back: agentsam mcp --help', '');
  }
  return lines.join('\n');
}

/** Canonical, discoverable routes for the general command catalog. */
export const MCP_CATALOG_USAGE = Object.freeze(mcpHelpData().groups.flatMap(group => group.commands.map(command => command.usage)));
