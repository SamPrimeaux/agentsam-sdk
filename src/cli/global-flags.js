/**
 * Global CLI flags, defined once. Only flags before the command are global;
 * flags after the command belong to that command (existing parsers keep
 * working). Parsed globals are re-appended to the command args so commands
 * that already read --json/--yes/etc. see exactly what the user typed.
 */
export const GLOBAL_FLAGS = Object.freeze({
  '-h': { name: 'help', kind: 'boolean' },
  '--help': { name: 'help', kind: 'boolean' },
  '-v': { name: 'version', kind: 'boolean' },
  '--version': { name: 'version', kind: 'boolean' },
  '-q': { name: 'quiet', kind: 'boolean' },
  '--quiet': { name: 'quiet', kind: 'boolean' },
  '--verbose': { name: 'verbose', kind: 'boolean' },
  '--debug': { name: 'debug', kind: 'boolean' },
  '--json': { name: 'json', kind: 'boolean' },
  '--no-color': { name: 'noColor', kind: 'boolean' },
  '--profile': { name: 'profile', kind: 'value' },
  '--account': { name: 'account', kind: 'value' },
  '--connection': { name: 'connection', kind: 'value' },
  '--cwd': { name: 'cwd', kind: 'value' },
  '--non-interactive': { name: 'nonInteractive', kind: 'boolean' },
  '-y': { name: 'yes', kind: 'boolean' },
  '--yes': { name: 'yes', kind: 'boolean' },
  '--dry-run': { name: 'dryRun', kind: 'boolean' },
  '--timeout': { name: 'timeout', kind: 'value' },
});

const CONFLICTS = Object.freeze([
  ['quiet', 'verbose', '--quiet and --verbose cannot be combined'],
  ['quiet', 'debug', '--quiet and --debug cannot be combined'],
  ['yes', 'dryRun', '--yes and --dry-run cannot be combined: dry-run never applies changes'],
  ['json', 'nonInteractive', null], // compatible: machine output, no prompts
]);

export function parseGlobalFlags(argv = []) {
  const flags = {};
  const consumed = [];
  let i = 0;
  for (; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--') { i += 1; break; }
    const def = GLOBAL_FLAGS[arg];
    if (!def) break;
    consumed.push(arg);
    if (def.kind === 'value') {
      const value = argv[i + 1];
      if (value == null || value.startsWith('-')) {
        throw new Error(`global flag ${arg} requires a value`);
      }
      flags[def.name] = value;
      consumed.push(value);
      i += 1;
    } else {
      flags[def.name] = true;
    }
  }
  for (const [a, b, message] of CONFLICTS) {
    if (message && flags[a] && flags[b]) throw new Error(message);
  }
  if (flags.timeout != null && (!/^\d+$/.test(flags.timeout) || Number(flags.timeout) <= 0)) {
    throw new Error('--timeout requires a positive number of milliseconds');
  }
  const rest = argv.slice(i);
  return { flags, command: rest[0] || null, args: rest.slice(1), consumed };
}

/** Apply globals to the process environment (explicit, never silent). */
export function applyGlobalFlags(flags = {}, env = process.env) {
  if (flags.noColor || flags.json) env.NO_COLOR = env.NO_COLOR ?? '1';
  if (flags.profile) env.AGENTSAM_PROFILE = flags.profile;
  if (flags.account) env.AGENTSAM_ACCOUNT = flags.account;
  if (flags.connection) env.AGENTSAM_CONNECTION = flags.connection;
  if (flags.timeout) env.AGENTSAM_TIMEOUT_MS = flags.timeout;
  if (flags.nonInteractive) env.AGENTSAM_NON_INTERACTIVE = '1';
  if (flags.verbose) env.AGENTSAM_VERBOSE = '1';
  if (flags.debug) env.AGENTSAM_DEBUG = '1';
  if (flags.quiet) env.AGENTSAM_QUIET = '1';
  return flags;
}

/** Forward only applicable CLI globals before a passthrough delimiter. Child
 * argv after -- belongs byte-for-byte to the external program. */
export function forwardCommandArgs(parsed = {}) {
  const args = [...(parsed.args || [])];
  const separator = args.indexOf('--');
  const before = separator < 0 ? args : args.slice(0, separator);
  const after = separator < 0 ? [] : args.slice(separator);
  const forwarded = new Set(['--json','--yes','-y','--dry-run','--no-color','--quiet','-q','--verbose','--debug','--non-interactive']);
  for (const token of parsed.consumed || []) {
    if (forwarded.has(token) && !before.includes(token)) before.push(token);
  }
  if (parsed.flags?.help && parsed.command && !parsed.command.startsWith('-') && !before.includes('--help') && !before.includes('-h')) before.push('--help');
  return [...before, ...after];
}
