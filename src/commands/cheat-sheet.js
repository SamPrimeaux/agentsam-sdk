/**
 * Task-oriented quick guide projected from the canonical CLI catalog.
 * This is only an ordering of commands and selected usage examples; command
 * ids, aliases, and top-level summaries are owned by command-catalog.js.
 */

import { getCliCommand } from '../cli/command-catalog.js';

const GROUPS = Object.freeze([
  {
    id: 'work',
    label: 'Work and plans',
    commands: [
      ['open'],
      ['open .', 'Open the current project in AgentSam.app'],
      ['geaux'],
      ['exec --prompt <text>', 'Execute one noninteractive agent task'],
      ['create'],
      ['add'],
      ['design'],
      ['workflows'],
      ['plan'],
      ['goap'],
      ['run'],
      ['session'],
      ['resume'],
      ['receipts'],
      ['deploy-receipt'],
    ],
  },
  {
    id: 'repository',
    label: 'Repository and intelligence',
    commands: [
      ['inspect'],
      ['machine inspect', 'Native deterministic path inspection'],
      ['machine crawl', 'Normalize repository Machine evidence'],
      ['machine mine', 'Evidence-backed implementation reuse candidates'],
      ['brand scan', 'Extract observed brand tokens, colors, components and assets'],
      ['brand resolve', 'Resolve brand roles and confidence'],
      ['brand plan', 'Propose coherence and migration steps'],
      ['recon'],
      ['codebaseindex'],
      ['index status', 'Inspect knowledge generation freshness'],
      ['search'],
      ['merkle'],
      ['security'],
    ],
  },
  {
    id: 'capabilities',
    label: 'Capability registry',
    commands: [
      ['capabilities'],
      ['capabilities --inventory --json', 'Joined registry (commands, packages, capabilities)'],
      ['capabilities --inventory --commands --search machine', 'Find actual CLI commands'],
      ['capabilities --inventory --packages --search workbench', 'Find reusable packages'],
      ['explain capability workspace.write', 'Inspect effects and requirements (not readiness proof)'],
      ['explain command machine', 'Explain a CLI command'],
    ],
  },
  {
    id: 'runtime',
    label: 'Runtime and machines',
    commands: [
      ['setup runtime --list', 'Show the portable agentsamd runtime target'],
      ['setup runtime --dry-run', 'Plan account registration, pairing, service setup and health checks'],
      ['setup runtime --profile native_host --yes', 'Register/pair this machine, install or reuse agentsamd, and verify health'],
      ['runtime'],
      ['container'],
      ['runtime doctor --json', 'Check runtime health'],
      ['terminal'],
      ['remote'],
      ['rc'],
      ['shell'],
      ['connections'],
      ['tunnel'],
      ['compute'],
      ['google-cloud'],
      ['dockerize'],
    ],
  },
  {
    id: 'providers',
    label: 'Toolchain and providers',
    commands: [
      ['setup --list', 'List native package setup recipes'],
      ['setup --dry-run', 'Explain native provider mutations before approval'],
      ['setup google.cloud --inventory', 'Read-only gcloud project/IAM/billing inventory'],
      ['providers'],
      ['cloudflare'],
      ['credentials audit', 'Name-only credential inventory and drift'],
      ['plugins'],
      ['plugin'],
    ],
  },
  {
    id: 'data',
    label: 'Data and knowledge',
    commands: [
      ['db'],
      ['index'],
      ['autorag'],
    ],
  },
  {
    id: 'ai',
    label: 'Model and workflow machinery',
    commands: [
      ['models'],
      ['models --all', 'Print every available model in one-line rows'],
      ['hooks'],
      ['skills'],
      ['context'],
      ['eval'],
      ['ollama'],
    ],
  },
  {
    id: 'integrations',
    label: 'Agents and integrations',
    commands: [
      ['agent list', 'List available agent connections'],
      ['agent list --registry', 'Browse registered ACP agents'],
      ['acp registry', 'Inspect the ACP agent registry'],
      ['acp --help', 'Connect or launch an ACP agent'],
      ['a2a --help', 'Discover peer agents, send and track tasks'],
      ['mcp'],
      ['mcp connection list', 'List configured MCP connections'],
      ['mcp connection status <name>', 'Inspect one configured MCP connection'],
      ['mcp tools list <server>', 'Discover tools for a configured MCP server'],
      ['mcp factory create', 'Guided MCP project setup'],
      ['mcp discover templates', 'Browse MCP scaffolding presets'],
    ],
  },
  {
    id: 'identity',
    label: 'Identity and authorization',
    commands: [
      ['auth'],
      ['whoami'],
      ['login'],
      ['logout'],
      ['env'],
      ['api-key'],
      ['identity'],
    ],
  },
  {
    id: 'apps',
    label: 'Applications and packages',
    commands: [
      ['app list', 'Discover distributed APP manifests'],
      ['app inspect <id>', 'Inspect and validate an APP manifest'],
      ['app validate --all', 'Validate APP contract across the checkout'],
      ['app install <id>', 'Install and verify the declared npm app package'],
      ['app preview <id>', 'Launch APP-provided preview command'],
      ['cad'],
      ['merch'],
      ['brand'],
      ['robotics'],
      ['package'],
    ],
  },
  {
    id: 'system',
    label: 'System and verification',
    commands: [
      ['status'],
      ['doctor'],
      ['update'],
      ['billing'],
      ['cheat-sheet'],
      ['explain'],
    ],
  },
]);
/** Expand "a / b" rows into copy-pasteable `agentsam …` invocations. */
export function agentsamInvocations(cmd) {
  const raw = String(cmd || '').trim();
  if (!raw) return [];
  if (raw.includes(' / ')) {
    return raw.split(' / ').map((part) => `agentsam ${part.trim()}`);
  }
  return [`agentsam ${raw}`];
}

export function listCheatSheetGroups() {
  const seen = new Set();
  return GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    commands: group.commands.flatMap(([cmd, description]) => {
      const invocations = agentsamInvocations(cmd).filter((invocation) => {
        if (seen.has(invocation)) return false;
        const root = invocation.split(/\s+/)[1];
        const entry = getCliCommand(root);
        // Removed commands must disappear from discovery, not remain as
        // stale examples in a second command registry.
        if (!entry || entry.id !== root) return false;
        seen.add(invocation);
        return true;
      });
      if (!invocations.length) return [];
      const root = invocations[0].split(/\s+/)[1];
      return [{ cmd, summary: description || getCliCommand(root).summary, invocations }];
    }),
  })).filter(group => group.commands.length);
}

export function renderCheatSheet(version) {
  const lines = [
    '',
    `  AgentSam cheat-sheet${version ? ` · v${version}` : ''}`,
    '  agentsam         Start the interactive coding agent',
    '',
    '  Command examples · replace <placeholders> with actual values.',
    '  Use agentsam help <command> for complete usage.',
    '',
  ];
  for (const group of listCheatSheetGroups()) {
    lines.push(`  ${group.label}`);
    for (const command of group.commands) {
      const [primary, ...extra] = command.invocations;
      lines.push(`    ${primary.padEnd(52)}  ${command.summary}`);
      for (const invocation of extra) {
        lines.push(`    ${invocation.padEnd(52)}  (same group)`);
      }
    }
    lines.push('');
  }
  return lines.join('\n');
}

export function runCheatSheet(argv = [], options = {}) {
  const write = options.write || ((s) => process.stdout.write(s));
  const json = argv.includes('--json');
  const version = options.version || '';
  if (json) {
    write(JSON.stringify({ schema_version: 'agentsam-cheat-sheet-v1', version, groups: listCheatSheetGroups() }, null, 2) + '\n');
    return 0;
  }
  write(renderCheatSheet(version));
  return 0;
}
