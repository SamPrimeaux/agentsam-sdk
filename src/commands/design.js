import { parseArgs } from 'node:util';
import { createDesignClient } from '../design/client.js';
import { studioRequest } from '../remote-control/studio-client.js';
import { usageError } from '../errors/index.js';

export const DESIGN_HELP = `AgentSam · design

  agentsam design list [--source canvas|scene|all] [--kind <kind>] [--json]
  agentsam design get <canvas_id|sketch_id> [--revision <n>] [--expect-hash <sha256>] [--json]
  agentsam design history <canvas_id> [--json]

Reads saved Local Studio designs using agentsam login. Get --json includes the
native document. Historical reads are supported for Canvas, not SamSketch.
For local CAD use agentsam cad project get <request.json>.
`;

const COMMANDS = {
  list: { source: { type: 'string' }, kind: { type: 'string' } },
  get: { revision: { type: 'string' }, 'expect-hash': { type: 'string' } },
  history: {},
};
// Saved names are user data, not terminal control sequences.
const label = value => String(value ?? '').replace(/[\p{Cc}\p{Cf}]/gu, ' ');
const show = ({ resource, kind }) => `${label(resource.name)}  [${label(kind)}]  rev ${resource.revision}  ${resource.id}`;

export async function runDesign(argv = [], options = {}) {
  const write = options.write || (v => process.stdout.write(v));
  const error = options.error || (v => process.stderr.write(v));
  if (argv.includes('--help') || argv.includes('-h') || argv[0] === 'help') { write(DESIGN_HELP); return 0; }
  const [command = 'list', ...args] = argv;
  const client = createDesignClient({ request: options.request || (p => studioRequest(p, {
    env: options.env, home: options.home, fetchImpl: options.fetch,
  })) });
  try {
    if (!Object.hasOwn(COMMANDS, command)) throw usageError('Unknown design command. Run: agentsam design --help', { command: 'design', args: argv });
    const { values, positionals } = parseArgs({
      args, allowPositionals: true, options: { json: { type: 'boolean' }, ...COMMANDS[command] },
    });
    if (positionals.length !== (command === 'list' ? 0 : 1)) throw usageError('Run agentsam design --help for usage.', { command: 'design', args: argv });
    let result, lines;
    if (command === 'list') {
      result = await client.list({ source: values.source, kind: values.kind });
      lines = result.length ? result.map(show) : ['No saved designs match.'];
    } else if (command === 'get') {
      if (values.revision !== undefined && !/^[1-9][0-9]*$/.test(values.revision)) throw usageError('Revision must be a positive integer.', { command: 'design', args: argv });
      result = await client.get({ id: positionals[0],
        revision: values.revision === undefined ? undefined : Number(values.revision),
        expectedContentHash: values['expect-hash'] });
      lines = [show(result), `SHA-256: ${label(result.resource.contentHash)}`];
      const projectId = result.source === 'canvas' && result.document.provenance?.projectId;
      if (typeof projectId === 'string' && projectId) lines.push(`Linked Work project: ${label(projectId)}`);
      lines.push('Use --json for the saved source document.');
    } else {
      result = await client.history(positionals[0]);
      lines = [label(result.resource.name), ...result.revisions.map(r =>
        `rev ${r.revision}  ${label(r.updatedAt)}  ${label(r.contentHash)}  ${label(r.name)}`)];
    }
    write(values.json ? JSON.stringify(result, null, 2) + '\n' : lines.join('\n') + '\n');
    return 0;
  } catch (err) {
    error(`Design: ${label(err.message)}\n`);
    return Number.isInteger(err?.exitCode) ? err.exitCode : 1;
  }
}
