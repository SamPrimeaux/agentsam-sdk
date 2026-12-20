/**
 * `agentsam db` against the account's Cloudflare D1 databases, through the same
 * hosted Database Studio API (/api/database/*) the dashboard uses. Cloudflare
 * authorization is the account's OAuth connection; the CLI never holds a
 * Cloudflare token. Covers databases (list, create, delete) and tables/rows (SQL).
 */
import { accountContext, hostedRequest } from '../remote-control/hosted-account.js';
import { usageError, processError } from '../../packages/agentsam-errors/src/cli.js';

const clean = (value) => (value == null ? '' : String(value).trim());
const COMMAND = 'agentsam db';
const LOCATIONS = ['wnam', 'enam', 'weur', 'eeur', 'apac', 'oc'];
const JURISDICTIONS = ['eu', 'us', 'fedramp'];

export function parseHostedFlags(args = []) {
  const out = { positionals: [], account: '', location: '', jurisdiction: '', confirm: '', yes: false, destructive: false, origin: '', limit: '' };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') continue;
    else if (arg === '--account') out.account = clean(args[++i]);
    else if (arg === '--location') out.location = clean(args[++i]);
    else if (arg === '--jurisdiction') out.jurisdiction = clean(args[++i]);
    else if (arg === '--confirm') out.confirm = clean(args[++i]);
    else if (arg === '--origin') out.origin = clean(args[++i]);
    else if (arg === '--limit') out.limit = clean(args[++i]);
    else if (arg === '--yes') out.yes = true;
    else if (arg === '--confirm-destructive') out.destructive = true;
    else if (arg.startsWith('--')) throw usageError(`db_option_unknown:${arg}`, { command: COMMAND });
    else out.positionals.push(arg);
  }
  return out;
}

export async function listHostedSources(ctx, { fetchImpl } = {}) {
  const body = await hostedRequest(ctx, '/api/database/sources', { fetchImpl });
  return { sources: Array.isArray(body.sources) ? body.sources : [], accounts: Array.isArray(body.accounts) ? body.accounts : [], connection: body.connection || null };
}

export function pickSource(sources, selector) {
  const wanted = clean(selector);
  if (!wanted) throw usageError('database_selector_required: pass a database name, id, or source id (see `agentsam db databases`)', { command: COMMAND });
  const matches = sources.filter((row) => [row.id, row.label, row.database_name, row.database_id].some((value) => clean(value) === wanted));
  if (matches.length !== 1) {
    const names = sources.map((row) => row.label || row.id).join(', ') || '(none)';
    throw usageError(matches.length
      ? `More than one database matches ${wanted}; use its source id from \`agentsam db databases\`.`
      : `Database not found: ${wanted}. Available: ${names}.`, { command: COMMAND, reason: matches.length ? 'input_invalid' : 'target_not_found' });
  }
  return matches[0];
}

function approvalHint(error) {
  if (error?.payload?.requires_destructive_confirmation) return 'This statement is destructive (DROP/ALTER/TRUNCATE/…). Re-run with --yes --confirm-destructive.';
  if (error?.payload?.requires_approval) return 'This statement changes data. Re-run with --yes to approve it.';
  return null;
}

async function guarded(fn) {
  try { return await fn(); }
  catch (error) {
    const hint = approvalHint(error);
    if (hint) throw processError(`${error.code}: ${hint}`, { command: COMMAND, reason: 'approval_required' });
    if (error?.payload?.connect_url) throw processError(`${error.code || 'cloudflare_not_connected'}: connect Cloudflare with \`agentsam plugins connect cloudflare\` (${error.payload.connect_url})`, { command: COMMAND, reason: 'execution_failed' });
    throw error;
  }
}

/** Returns a result object, or null when `sub` is not a hosted-account subcommand. */
export async function runHostedDb(sub, argv, opts = {}) {
  const hostedSubs = ['databases', 'create', 'remove', 'tables', 'describe', 'sql'];
  if (!hostedSubs.includes(sub)) return null;
  const flags = parseHostedFlags(argv.slice(1));
  const ctx = opts.hostedContext || await accountContext({ origin: flags.origin }, COMMAND);
  const fetchImpl = opts.fetchImpl;
  const [first, second, ...rest] = flags.positionals;

  if (sub === 'databases') {
    return guarded(async () => ({ ...(await listHostedSources(ctx, { fetchImpl })), action: 'databases' }));
  }

  if (sub === 'create') {
    const name = clean(first);
    if (!/^[a-z][a-z0-9-]{0,62}$/i.test(name)) throw usageError('database_name_invalid: use letters, digits and dashes, starting with a letter', { command: COMMAND });
    if (flags.location && !LOCATIONS.includes(flags.location)) throw usageError(`location_invalid: one of ${LOCATIONS.join(', ')}`, { command: COMMAND });
    if (flags.jurisdiction && !JURISDICTIONS.includes(flags.jurisdiction)) throw usageError(`jurisdiction_invalid: one of ${JURISDICTIONS.join(', ')}`, { command: COMMAND });
    return guarded(async () => {
      const listed = await listHostedSources(ctx, { fetchImpl });
      const usable = listed.accounts.filter((row) => !row.error);
      let account = flags.account;
      if (!account) {
        if (usable.length !== 1) throw usageError(`cloudflare_account_required: pass --account <id>. Connected: ${usable.map((row) => `${row.name} (${row.id})`).join(', ') || '(none — run `agentsam plugins connect cloudflare`)'}`, { command: COMMAND });
        account = usable[0].id;
      }
      const result = await hostedRequest(ctx, '/api/database/resources', {
        method: 'POST', fetchImpl,
        body: { action: 'create', account_id: account, name, ...(flags.location ? { primary_location_hint: flags.location } : {}), ...(flags.jurisdiction ? { jurisdiction: flags.jurisdiction } : {}) },
      });
      return { action: 'create', account_id: account, database: result.result };
    });
  }

  if (sub === 'remove') {
    return guarded(async () => {
      const source = pickSource((await listHostedSources(ctx, { fetchImpl })).sources, first);
      if (flags.confirm !== source.label) {
        throw usageError(`exact_database_name_confirmation_required: re-run with --confirm ${source.label}`, { command: COMMAND });
      }
      const result = await hostedRequest(ctx, '/api/database/resources', {
        method: 'POST', fetchImpl,
        body: { action: 'delete', source_id: source.id, confirm_name: flags.confirm, destructive_confirmed: true },
      });
      return { action: 'remove', database: { id: source.id, name: source.label }, result: result.result ?? null };
    });
  }

  const source = await guarded(async () => pickSource((await listHostedSources(ctx, { fetchImpl })).sources, first));

  if (sub === 'tables') {
    return guarded(async () => {
      const body = await hostedRequest(ctx, `/api/database/tables?source_id=${encodeURIComponent(source.id)}`, { fetchImpl });
      return { action: 'tables', database: { id: source.id, name: source.label }, tables: body.tables };
    });
  }

  if (sub === 'describe') {
    if (!clean(second)) throw usageError('table_required: agentsam db describe <database> <table>', { command: COMMAND });
    return guarded(async () => {
      const body = await hostedRequest(ctx, `/api/database/schema?source_id=${encodeURIComponent(source.id)}&table=${encodeURIComponent(second)}`, { fetchImpl });
      return { action: 'describe', database: { id: source.id, name: source.label }, table: second, schema: body.schema };
    });
  }

  // sql: any statement the connection is authorized for — SELECT, INSERT/UPDATE/DELETE, CREATE/ALTER/DROP TABLE.
  const sql = [second, ...rest].filter((part) => part != null).join(' ').trim();
  if (!sql) throw usageError('sql_required: agentsam db sql <database> "<statement>" [--yes] [--confirm-destructive]', { command: COMMAND });
  return guarded(async () => {
    const body = await hostedRequest(ctx, '/api/database/query', {
      method: 'POST', fetchImpl,
      body: { source_id: source.id, sql, studio_approved: flags.yes, destructive_confirmed: flags.destructive },
    });
    const { ok, source: _source, ...rest2 } = body;
    return { action: 'sql', database: { id: source.id, name: source.label }, ...rest2 };
  });
}
