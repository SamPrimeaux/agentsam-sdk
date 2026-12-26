/** Shell-only shortcuts plus the canonical CLI catalog search surface. */
import { CLI_COMMAND_CATALOG } from '../cli/command-catalog.js';

export const SHELL_THEMES = ['NIGHT', 'DAY', 'LAVA', 'VOID'];

export const SLASH_COMMANDS = [
  { cmd: '/model', description: 'Choose a model and its reasoning and processing settings', lane: 'model' },
  { cmd: '/fast', description: 'Use fast processing when the selected model supports it', lane: 'model' },
  { cmd: '/providers', description: 'Add, verify, or remove provider credentials', lane: 'model' },
  { cmd: '/connections', description: 'Inspect connected provider accounts and integrations', lane: 'cloudflare' },
  { cmd: '/status', description: 'Account, models, machine, and deployment status', lane: 'local' },
  { cmd: '/context', description: 'Inspect context size, sources, and usage', lane: 'context' },
  { cmd: '/db', description: 'Discover and query account-connected databases and project data stores', lane: 'data' },
  { cmd: '/settings', description: 'Project, runtime, terminal, and model preferences' },
  { cmd: '/rc', description: 'Manage account-owned machines, connections, and remote pairing', lane: 'runtime' },
  { cmd: '/reasoning', description: 'Set reasoning effort for the selected model', lane: 'model' },
  { cmd: '/flex', description: 'Use provider Flex processing when the selected model supports it', lane: 'model' },
  { cmd: '/standard', description: 'Return to Standard provider processing', lane: 'model' },
  { cmd: '/compact', description: 'Compact the active provider context', lane: 'context' },
  { cmd: '/models', description: 'List available models and check provider access', lane: 'model' },
  { cmd: '/hooks', description: 'Inspect lifecycle hook sources, order, and execution receipts', lane: 'agent' },
  { cmd: '/credentials', description: 'Audit credentials, drift, and remediation (never prints secrets)', lane: 'identity' },
  { cmd: '/cheat-sheet', description: 'Show command groups at a glance', lane: 'local' },
  { cmd: '/login', description: 'Sign in to AgentSam and save the machine-local browser session', lane: 'identity' },
  { cmd: '/logout', description: 'Sign out locally without deleting provider credentials', lane: 'identity' },
  { cmd: '/whoami', description: 'Show authenticated account identity and safe credential status', lane: 'identity' },
  { cmd: '/session', description: 'Show current session usage, cost, and resume receipt', lane: 'observability' },
  { cmd: '/usage', description: 'Show token usage, spend breakdown, and resume command', lane: 'observability' },
  { cmd: '/cf', description: 'Cloudflare native reads, Wrangler status, and CPU profile analysis', lane: 'cloudflare' },
  { cmd: '/tunnel', description: 'Manage supported tunnel providers and machine endpoints', lane: 'runtime' },
  { cmd: '/pwd', description: 'Print working directory', lane: 'terminal' },
  { cmd: '/cd', description: 'Change working directory', lane: 'terminal' },
  { cmd: '/git', description: 'Run an explicit Git subcommand', lane: 'git' },
  { cmd: '/diff', description: 'Show the current Git diff', lane: 'git' },
  { cmd: '/agent', description: 'Send a goal to the local Agent Sam runtime', lane: 'agent' },
  { cmd: '/goap', description: 'Inspect the current mission and calculate its next route; /goap plan', lane: 'agent' },
  { cmd: '/brand', description: 'Brand intelligence: /brand [scan|resolve|plan|inspect]', lane: 'product' },
  { cmd: '/plan', description: 'View the current mission, instructions and acceptance; /plan next', lane: 'product' },
  { cmd: '/next', description: 'Suggested next actions from session progression', lane: 'product' },
  { cmd: '/logs', description: 'Show local Agent Sam execution events', lane: 'observability' },
  { cmd: '/deploy', description: 'Add a cloud adapter and deploy intentionally', lane: 'deploy' },
  { cmd: '/clear', description: 'Clear the terminal display', lane: 'terminal' },
  { cmd: '/skills', description: 'List skills and their slash triggers', lane: 'agent' },
  { cmd: '/help', description: 'Show the command catalog' },
  { cmd: '/exit', description: 'Exit Agent Sam shell and return to the host terminal' },
  ...['mcp', 'acp', 'a2a', 'terminal', 'runtime', 'run'].map((id) => {
    const entry = CLI_COMMAND_CATALOG.find((row) => row.id === id);
    return { cmd: '/' + entry.id, description: entry.summary, lane: entry.group === 'integrations' ? 'skills' : entry.group };
  }),
];

/** Display order and labels for `lane`. A command without a lane is listed under General. */
export const COMMAND_GROUPS = Object.freeze([
  { lane: 'model', label: 'Model' },
  { lane: 'context', label: 'Context' },
  { lane: 'agent', label: 'Agent' },
  { lane: 'product', label: 'Plans & brand' },
  { lane: 'git', label: 'Git' },
  { lane: 'terminal', label: 'Terminal' },
  { lane: 'data', label: 'Data' },
  { lane: 'cloudflare', label: 'Cloudflare & provider connections' },
  { lane: 'runtime', label: 'Runtime & machines' },
  { lane: 'deploy', label: 'Deploy' },
  { lane: 'identity', label: 'Account' },
  { lane: 'observability', label: 'Usage & logs' },
  { lane: 'skills', label: 'Skills' },
  { lane: 'local', label: 'General' },
]);
const GENERAL = 'local';
const groupIndex = (row) => {
  const i = COMMAND_GROUPS.findIndex((g) => g.lane === (row.lane || GENERAL));
  return i === -1 ? COMMAND_GROUPS.length - 1 : i;
};
export const commandGroupLabel = (row) => COMMAND_GROUPS[groupIndex(row)].label;

/** Stable sort into group order; commands keep their relative order inside a group. */
export function orderByGroup(commands) {
  return commands.map((row, i) => ({ row, i })).sort((a, b) => groupIndex(a.row) - groupIndex(b.row) || a.i - b.i).map((x) => x.row);
}

/** [{ lane, label, commands }] for every group that has commands, in display order. */
export function groupSlashCommands(commands) {
  const groups = [];
  for (const row of orderByGroup(commands)) {
    const label = commandGroupLabel(row);
    const last = groups.at(-1);
    if (last && last.label === label) last.commands.push(row);
    else groups.push({ lane: COMMAND_GROUPS[groupIndex(row)].lane, label, commands: [row] });
  }
  return groups;
}

/** Skill triggers become slash commands. Built-in commands win name collisions. */
const catalogLanes = { agent: 'agent', workspace: 'context', runtime: 'runtime', integrations: 'skills', engineering: 'product', account: 'identity', products: 'data', system: 'local' };
export const CATALOG_SLASH_COMMANDS = Object.freeze(CLI_COMMAND_CATALOG.map((row) => ({
  cmd: '/' + row.id, description: row.summary, lane: catalogLanes[row.group] || GENERAL,
  aliases: (row.aliases || []).filter((alias) => !alias.startsWith('-')).map((alias) => '/' + alias),
})));

export function skillSlashCommands(skills, builtins = [...SLASH_COMMANDS, ...CATALOG_SLASH_COMMANDS]) {
  const taken = new Set(builtins.map((c) => c.cmd));
  const rows = [];
  for (const skill of skills || []) {
    const cmd = typeof skill?.trigger === 'string' ? skill.trigger : '';
    if (!cmd.startsWith('/') || taken.has(cmd)) continue;
    taken.add(cmd);
    rows.push({ cmd, description: String(skill.description || skill.name || 'Skill').split('\n')[0].slice(0, 120), lane: 'skills' });
  }
  return rows.sort((a, b) => a.cmd.localeCompare(b.cmd));
}

export const SHELL_PHASES = [
  { id: '0-prototype', label: 'Visual prototype + demo scenarios', status: 'complete' },
  { id: 'pty-connection', label: 'Native agentsamd terminal and filesystem', status: 'complete' },
  { id: 'model-context-controls', label: 'Model, reasoning, processing, and context economics', status: 'complete' },
  { id: 'run-telemetry', label: 'Provider usage, cost, resumable sessions, and permission receipts', status: 'current' },
  { id: 'dashboard-embed', label: 'Embeddable shell for IAM dashboard', status: 'planned' },
];

export function listSlashCommands(opts = {}) {
  const lane = opts.lane ? String(opts.lane).trim().toLowerCase() : '';
  if (!lane) return [...SLASH_COMMANDS];
  return SLASH_COMMANDS.filter((row) => !row.lane || row.lane === lane);
}
