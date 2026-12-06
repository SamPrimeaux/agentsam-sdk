/**
 * Read-only local device identity.
 *
 * Pair and connect the AgentSam daemon through `agentsam runtime connect`.
 * The legacy terminal enrollment path is retired.
 */
import { collectMachineIdentity } from '../lib/terminal/machine-identity.js';

function printIdentity(identity, write) {
  write(`hostname:  ${identity.hostname || 'unknown'}`);
  write(`platform:  ${identity.platform || 'unknown'}`);
  write(`arch:      ${identity.arch || 'unknown'}`);
  write(`hw_model:  ${identity.model || 'unknown'}`);
}

function terminalUsage() {
  return [
    'agentsam terminal — inspect local device identity',
    '',
    'Usage:',
    '  agentsam terminal identity [--json]',
    '  agentsam terminal --help',
    '',
    'Pair and connect the managed AgentSam daemon with:',
    '  agentsam runtime connect',
    '  agentsam runtime connect --server https://your-studio --code agsm-XXXX-XXXX-XXXX',
  ].join('\n');
}

export async function runTerminal(argv = [], options = {}) {
  const write = options.write || ((line) => console.log(line));
  if (argv.includes('--help') || argv.includes('-h') || argv.includes('help')) {
    write(terminalUsage());
    return { ok: true, help: true };
  }
  const sub = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'identity';
  const json = argv.includes('--json') || options.json === true;

  if (sub === 'enroll') {
    const result = {
      ok: false,
      error: 'terminal_enroll_retired',
      replacement: 'agentsam runtime connect',
    };
    if (json) write(JSON.stringify(result));
    else {
      write('The legacy terminal enrollment path is retired.');
      write('Use agentsam runtime connect to pair the managed agentsamd runtime.');
      write('Create the one-time pairing code in AgentSam → Settings → Machines & Runtimes → Add machine.');
    }
    return result;
  }

  if (sub !== 'identity') {
    write(terminalUsage());
    return { ok: false, error: 'terminal_usage' };
  }

  const identity = await (options.collectIdentity || collectMachineIdentity)();
  const payload = {
    hostname: identity.hostname || null,
    platform: identity.platform || null,
    arch: identity.arch || null,
    hw_model: identity.model || null,
  };
  if (json) write(JSON.stringify(payload));
  else printIdentity(identity, write);
  return { ok: true, ...payload };
}
