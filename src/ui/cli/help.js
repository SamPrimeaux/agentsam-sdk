import pc from 'picocolors';
import { isCancel, select } from '@clack/prompts';
import pkg from '../../../package.json' with { type: 'json' };
import {
  CLI_COMMAND_CATALOG,
  CLI_COMMAND_GROUPS,
  CLI_HELP_TOPICS,
  getCliCommand,
  listCliCommands,
} from '../../cli/command-catalog.js';
import { SLASH_COMMANDS } from '../../lib/slash-commands.js';

const TOPIC_ALIASES = new Map([
  ['models', 'start'], ['model', 'start'], ['provider', 'start'], ['providers', 'start'], ['resume', 'start'],
  ['repo', 'work'], ['repository', 'work'], ['inspect', 'work'], ['index', 'work'], ['security', 'work'],
  ['ingest', 'work'], ['codebaseindex', 'work'], ['codebase-index', 'work'],
  ['terminal', 'runtime'], ['connections', 'runtime'], ['remote', 'runtime'], ['sandbox', 'runtime'], ['deploy', 'runtime'],
  ['mcp', 'runtime'], ['eval', 'runtime'],
  ['slash', 'inside'], ['commands', 'inside'], ['session', 'inside'], ['usage', 'inside'], ['context', 'inside'],
  ['create', 'create'], ['scaffold', 'create'], ['capabilities', 'create'], ['skills', 'create'],
]);

function clean(value) {
  return value == null ? '' : String(value).trim().toLowerCase();
}

function commandsForTopic(topicId) {
  return listCliCommands({ topic: topicId }).map((entry) => {
    const aliases = (entry.aliases || []).filter((a) => !a.startsWith('-')).slice(0, 2);
    const name = aliases.length ? `agentsam ${entry.id}|${aliases.join('|')}` : `agentsam ${entry.id}`;
    const tip = entry.skill ? ` · skill ${entry.skill}` : '';
    return [name, `${entry.summary}${tip}`];
  });
}

function padRows(rows) {
  const width = Math.min(52, Math.max(...rows.map(([command]) => command.length), 0));
  return rows.map(([command, description]) => '    ' + pc.cyan(command.padEnd(width)) + '  ' + pc.dim(description));
}

export function resolveHelpTopic(value) {
  const query = clean(value);
  if (!query) return null;
  const direct = CLI_HELP_TOPICS.find((topic) => topic.id === query || clean(topic.label) === query);
  if (direct) {
    return { ...direct, rows: commandsForTopic(direct.id) };
  }
  const alias = TOPIC_ALIASES.get(query);
  if (alias) {
    const topic = CLI_HELP_TOPICS.find((t) => t.id === alias);
    return topic ? { ...topic, rows: commandsForTopic(topic.id) } : null;
  }
  const command = getCliCommand(query);
  if (command) {
    const topic = CLI_HELP_TOPICS.find((t) => t.id === command.topic);
    return topic ? { ...topic, rows: commandsForTopic(topic.id) } : null;
  }
  return CLI_HELP_TOPICS.map((topic) => ({ ...topic, rows: commandsForTopic(topic.id) }))
    .find((topic) => topic.rows.some(([cmd, description]) => clean(cmd).includes(query) || clean(description).includes(query))) || null;
}

export const CLI_TAGLINE = 'The AgentSam CLI — manage your account, zones, and developer platform.';

/** Gorilla + diamond mark; plain text when piped or NO_COLOR is set so scripts stay clean. */
export function cliMark(stream = process.stdout, env = process.env) {
  return stream?.isTTY && !env.NO_COLOR ? '🦍💎  ' : '';
}

function truncate(text, width) {
  const value = String(text || '');
  return value.length > width ? value.slice(0, Math.max(0, width - 1)) + '…' : value;
}

/** Global commands: every catalog entry, alphabetical, one aligned row each (cf-style). */
export function globalCommandRows() {
  return [...CLI_COMMAND_CATALOG]
    .filter((entry) => entry && entry.id)
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((entry) => [`agentsam ${entry.id}`, entry.summary || '']);
}

export const CLI_GLOBAL_FLAGS = Object.freeze([
  ['--json', 'Machine-readable output where the command supports it'],
  ['-h, --help', 'Show help (agentsam <command> --help for one command)'],
  ['-v, --version', 'Show version number'],
]);

export function renderHelpOverview(version, options = {}) {
  const columns = Math.max(60, Math.min(options.columns || process.stdout.columns || 100, 140));
  const nameWidth = 31;
  const lines = [
    '',
    cliMark(options.stream) + pc.bold('Agent Sam') + pc.dim(' · v' + version),
    pc.dim('─'.repeat(17)),
    pc.bold('agentsam <command> [options]'),
    '',
    CLI_TAGLINE,
    pc.dim('SAM = Systematic Autonomous Machinery \u00b7 help is generated from the command catalog.'),
    '',
    pc.bold('Get started'),
    '  ' + pc.cyan('agentsam').padEnd(30) + pc.dim('Enter the interactive experience'),
    '  ' + pc.cyan('agentsam login').padEnd(30) + pc.dim('Authenticate with your AgentSam account'),
    '  ' + pc.cyan('agentsam settings').padEnd(30) + pc.dim('Notifications, runtime, terminal and model preferences'),
    '  ' + pc.cyan('agentsam help --group <group>').padEnd(30) + pc.dim('Browse commands by purpose'),
    '',
    pc.bold('Command groups'),
    ...CLI_COMMAND_GROUPS.flatMap((group) => {
      const commands = listCliCommands({ group: group.id }).map((r) => r.id);
      const wrapped = []; let current = '    ';
      for (const word of commands) {
        const next = current.trim() ? ' · ' + word : word;
        if (current.length + next.length > columns - 2) { wrapped.push(current); current = '    ' + word; }
        else current += next;
      }
      if (current.trim()) wrapped.push(current);
      return ['  ' + pc.bold(group.label) + '  ' + pc.dim('agentsam help --group ' + group.id), ...wrapped.map((row) => pc.dim(row))];
    }),
    '',
    '  ' + pc.cyan('agentsam help --search <query>') + '  ' + pc.dim('Find commands, aliases and capabilities'),
    '  ' + pc.cyan('agentsam help --all') + '  ' + pc.dim('Complete command reference'),
    '',
    pc.bold('Global flags'),
    ...CLI_GLOBAL_FLAGS.map(([flag, description]) => '  ' + flag.padEnd(nameWidth) + '  ' + pc.dim(description)),
    '',
    pc.dim('Skill guidance: agentsam skills'),
    pc.dim('Inside Agent Sam, press / for the command picker.'),
    '',
  ];
  return lines.join('\n');
}

export function renderCommandHelp(entryOrId, version = String(pkg.version || 'unknown')) {
  const entry = typeof entryOrId === 'string' ? getCliCommand(entryOrId) : entryOrId;
  if (!entry) return renderHelpOverview(version);

  const usage = entry.usage?.length ? entry.usage : [`agentsam ${entry.id}`];
  const lines = [
    '',
    '  ' + pc.bold('Agent Sam') + ' ' + pc.dim('v' + version) + ' ' + pc.dim('·') + ' ' + pc.bold(entry.id),
    '  ' + pc.dim(entry.summary),
    '',
    '  ' + pc.bold('Usage'),
    ...usage.map((row) => '    ' + pc.cyan(row)),
  ];

  if (entry.options?.length) {
    const width = Math.min(32, Math.max(...entry.options.map((row) => row.flag.length), 0));
    lines.push(
      '',
      '  ' + pc.bold('Options'),
      ...entry.options.map((row) => '    ' + pc.cyan(row.flag.padEnd(width)) + '  ' + pc.dim(row.description)),
    );
  }

  if (entry.aliases?.length) {
    lines.push('', '  ' + pc.bold('Aliases'), '    ' + entry.aliases.map((alias) => pc.cyan(`agentsam ${alias}`)).join(' · '));
  }
  if (entry.skill) {
    lines.push('', '  ' + pc.dim(`Skill: agentsam skills ${entry.skill}`));
  }
  if (entry.operation) {
    lines.push('  ' + pc.dim(`Operation: ${entry.operation}`));
  }
  lines.push('');
  return lines.join('\n');
}

export function renderHelpTopic(topic, version) {
  if (!topic) return renderHelpOverview(version);
  const skillHint = topic.rows?.[0]?.[1]?.includes('skill')
    ? ''
    : '';
  return [
    '',
    '  ' + pc.bold('Agent Sam') + ' ' + pc.dim('v' + version) + ' ' + pc.dim('·') + ' ' + pc.bold(topic.label),
    '  ' + pc.dim(topic.summary),
    '',
    ...padRows(topic.rows || []),
    '',
    '  ' + pc.dim('Tip: agentsam skills <id> loads how-to instructions for that command’s skill.'),
    skillHint,
    '',
  ].join('\n');
}

export function renderAllHelp(version) {
  const lines = [renderHelpOverview(version, { showTopics: false })];
  for (const topic of CLI_HELP_TOPICS) {
    lines.push(renderHelpTopic({ ...topic, rows: commandsForTopic(topic.id) }, version));
  }
  lines.push(
    '',
    '  ' + pc.bold('Inside shell (slash)'),
    ...padRows(SLASH_COMMANDS.slice(0, 16).map((row) => [row.cmd, row.description])),
    '    ' + pc.dim(`… ${SLASH_COMMANDS.length} slash commands total · /help inside the shell`),
    '',
    '  ' + pc.bold('Catalog'),
    '    ' + pc.dim(`${CLI_COMMAND_CATALOG.length} top-level commands · source: src/cli/command-catalog.js`),
    '',
  );
  return lines.join('');
}

export function renderCommandSelection(commands, version, title) {
  const rows = [...commands].sort((a, b) => a.id.localeCompare(b.id))
    .map((entry) => ['agentsam ' + entry.id, entry.summary]);
  return ['', '  Agent Sam · v' + version + ' · ' + title, '',
    ...(rows.length ? padRows(rows) : ['    No matching commands.']),
    '', '  agentsam <command> --help for usage', ''].join('\n');
}

export async function runHelp(argv = [], options = {}) {
  const version = String(options.version || pkg.version || 'unknown');
  const write = options.write || ((value) => process.stdout.write(value));
  const args = argv.filter((arg) => arg !== '--interactive');

  const searchIndex = args.indexOf('--search');
  const groupIndex = args.indexOf('--group');
  if (searchIndex !== -1 && groupIndex !== -1) throw new Error('Choose --search or --group, not both.');
  const group = groupIndex === -1 ? null : CLI_COMMAND_GROUPS.find((item) => item.id === args[groupIndex + 1]);
  if (groupIndex !== -1 && !group) throw new Error('Unknown command group. Run agentsam help for available groups.');
  const search = searchIndex === -1 ? null : args.slice(searchIndex + 1).filter((arg) => arg !== '--json').join(' ').trim();
  if (searchIndex !== -1 && !search) throw new Error('--search requires a query.');
  if (group || search || args.includes('--json')) {
    const commands = listCliCommands({ group: group?.id, search });
    if (args.includes('--json')) write(JSON.stringify({ version, groups: CLI_COMMAND_GROUPS, commands }, null, 2) + '\n');
    else write(renderCommandSelection(commands, version, group?.label || ('Search: ' + search)));
    return;
  }

  if (args.includes('--all') || args.some((arg) => clean(arg) === 'all')) {
    write(renderAllHelp(version));
    return;
  }

  if (args.some((arg) => clean(arg) === 'skills' || clean(arg) === 'skill')) {
    write([
      '',
      '  ' + pc.bold('Skills') + ' ' + pc.dim('· how-to instructions per surface'),
      '    ' + pc.cyan('agentsam skills') + '                      ' + pc.dim('list portable skills'),
      '    ' + pc.cyan('agentsam skills <id>') + '               ' + pc.dim('print skill instructions'),
      '    ' + pc.cyan('agentsam skills <id> --references') + '  ' + pc.dim('include reference docs'),
      '',
      '  ' + pc.dim('Command-specific help lists how-to skills where available.'),
      '',
    ].join('\n'));
    return;
  }

  const topicArg = args.find((arg) => !arg.startsWith('-'));
  if (topicArg) {
    // A named help topic wins over an identically named CLI command (runtime).
    const requestedTopic = CLI_HELP_TOPICS.find((item) => item.id === clean(topicArg));
    if (requestedTopic) {
      write(renderHelpTopic(resolveHelpTopic(topicArg), version));
      return;
    }
    const command = getCliCommand(topicArg);
    if (command) {
      write(renderCommandHelp(command, version));
      return;
    }
    const topic = resolveHelpTopic(topicArg);
    if (!topic) {
      write(renderHelpOverview(version));
      write('  ' + pc.yellow('No exact help topic matched') + ' ' + topicArg + '\n\n');
      return;
    }
    write(renderHelpTopic(topic, version));
    return;
  }

  const interactive = options.interactive ?? Boolean(process.stdin.isTTY && process.stdout.isTTY);
  if (!interactive) {
    write(renderHelpOverview(version));
    return;
  }

  const choice = await select({
    message: 'Agent Sam help (catalog-driven)',
    options: [
      ...CLI_COMMAND_GROUPS.map((group) => ({ value: group.id, label: group.label, hint: group.summary })),
      { value: 'skills', label: 'Skills', hint: 'How-to instructions loaded via agentsam skills' },
      { value: 'all', label: 'All commands', hint: 'Print the complete catalog map' },
      { value: 'exit', label: 'Back', hint: 'Return without printing more help' },
    ],
  });
  if (isCancel(choice) || choice === 'exit') return;
  if (choice === 'all') write(renderAllHelp(version));
  else if (choice === 'skills') {
    write([
      '',
      '  Run ' + pc.cyan('agentsam skills') + ' to list, or ' + pc.cyan('agentsam skills agentsam-codebaseindex') + ' for ingest how-to.',
      '',
    ].join('\n'));
  } else write(renderHelpTopic(resolveHelpTopic(choice), version));
}

export function listHelpTopics() {
  return CLI_HELP_TOPICS.map((topic) => ({ id: topic.id, label: topic.label, summary: topic.summary }));
}
