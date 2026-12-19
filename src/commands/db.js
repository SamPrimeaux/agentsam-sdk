import { discoverProjectStores, selectKnowledgeStore } from '../knowledge/store-discovery.js';
import { inspectRemoteD1Schema } from '../knowledge/d1-schema.js';
import { processError, usageError } from '../../packages/agentsam-errors/src/cli.js';
import fs from 'node:fs';
import path from 'node:path';
import { createLocalSqliteDatabase, initializeLocalSqlite, inspectLocalSqlite } from '../local/sqlite.js';
import { applyRuntimeMigrations } from '../local/migrations.js';
import { getLocalDatabasePath, getLocalSchemaPath, readProjectConfig } from '../lib/project-config.js';
import { createMcpD1Bridge } from '../capabilities/mcp-d1-bridge.js';
import { runHostedDb } from './db-hosted.js';

const D1_SCHEMA_SQL = "SELECT name, type FROM sqlite_schema WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY name";

function clean(value) {
  return value == null ? '' : String(value).trim();
}

function findProjectRoot(startDir) {
  let dir = path.resolve(startDir);
  for (let i = 0; i < 12; i += 1) {
    if (fs.existsSync(path.join(dir, '.agentsam', 'config.json'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('Not an Agent Sam project — run agentsam init first.');
}

function resolveDb(root, config) {
  return {
    dbPath: path.resolve(root, getLocalDatabasePath(config)),
    schemaPath: path.resolve(root, getLocalSchemaPath(config)),
  };
}

function resolveD1Bridge(opts = {}) {
  return opts.mcpD1Bridge || createMcpD1Bridge({ home: opts.home });
}

function normalizeD1Databases(response) {
  const rows = Array.isArray(response?.result)
    ? response.result
    : Array.isArray(response?.databases)
      ? response.databases
      : Array.isArray(response)
        ? response
        : [];
  return rows.map((row) => ({
    name: clean(row?.name || row?.database_name),
    database_id: clean(row?.uuid || row?.database_id || row?.id),
    created_at: row?.created_on || row?.created_at || null,
    version: row?.version || null,
    num_tables: Number.isFinite(Number(row?.num_tables)) ? Number(row.num_tables) : null,
  })).filter((row) => row.name && row.database_id);
}

function normalizeD1QueryResult(response) {
  let payload = response?.result ?? response?.results ?? response;
  if (Array.isArray(payload)) payload = payload[0];
  if (payload && typeof payload === 'object' && !Array.isArray(payload)) {
    const numericKeys = Object.keys(payload).filter((key) => /^\d+$/.test(key));
    if (numericKeys.length === 1) payload = payload[numericKeys[0]];
  }
  if (Array.isArray(payload?.results)) {
    return {
      rows: payload.results,
      success: payload.success !== false,
      meta: payload.meta || null,
    };
  }
  if (Array.isArray(payload)) return { rows: payload, success: true, meta: null };
  return payload;
}

function safeFailureReason(error) {
  return clean(error?.code || error?.message || 'cloudflare_d1_unavailable')
    .replace(/[\r\n\0]/g, ' ')
    .slice(0, 180);
}

function normalizeSingleStatement(sql, code = 'db_query_single_statement_only') {
  const source = clean(sql);
  if (!source) throw usageError('db_query_arguments_required', { command: 'agentsam db' });
  let statement = '';
  let quote = '';
  let lineComment = false;
  let blockComment = false;
  let ended = false;

  for (let i = 0; i < source.length; i += 1) {
    const char = source[i];
    const next = source[i + 1];

    if (lineComment) {
      if (char === '\n' || char === '\r') {
        lineComment = false;
        statement += ' ';
      }
      continue;
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      statement += char;
      if (char === quote) {
        if (next === quote) {
          statement += next;
          i += 1;
        } else {
          quote = '';
        }
      } else if (quote === ']' && char === ']') {
        quote = '';
      }
      continue;
    }
    if (char === '-' && next === '-') {
      lineComment = true;
      statement += ' ';
      i += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      blockComment = true;
      statement += ' ';
      i += 1;
      continue;
    }
    if (char === ';') {
      if (ended) {
        throw usageError(code, { command: 'agentsam db', hints: { note: 'Run one SQL statement per invocation.' } });
      }
      ended = true;
      continue;
    }
    if (ended && !/\s/.test(char)) {
      throw usageError(code, { command: 'agentsam db', hints: { note: 'Run one SQL statement per invocation.' } });
    }
    if (char === "'" || char === '"' || char === '`') quote = char;
    else if (char === '[') quote = ']';
    statement += char;
  }

  if (blockComment || quote) {
    throw usageError('db_query_invalid_sql_quoting', {
      command: 'agentsam db',
      hints: { note: 'Close every SQL string, quoted identifier and block comment before running the command.' },
    });
  }
  const normalized = statement.trim();
  if (!normalized) throw usageError('db_query_arguments_required', { command: 'agentsam db' });
  return normalized;
}

function assertReadOnlyStatement(statement) {
  if (!/^(SELECT|EXPLAIN)\b/i.test(statement)) {
    throw usageError('db_query_read_only_only', {
      command: 'agentsam db query',
      hints: { note: 'Query remains read-only. Use agentsam db write for CREATE/INSERT/UPDATE/ALTER when your selected connection and provider authorize the operation.' },
    });
  }
}

function assertWriteStatement(statement) {
  if (!/^(CREATE|INSERT|UPDATE|REPLACE|ALTER)\b/i.test(statement)) {
    throw usageError('db_write_statement_not_supported', {
      command: 'agentsam db write',
      hints: { note: 'db write accepts CREATE, INSERT, UPDATE, REPLACE and ALTER. DELETE and DROP are deliberately excluded.' },
    });
  }
  if (/^UPDATE\b/i.test(statement) && !/\bWHERE\b/i.test(statement)) {
    throw usageError('db_write_update_where_required', {
      command: 'agentsam db write',
      hints: { note: 'UPDATE requires a WHERE clause to prevent accidental full-table changes.' },
    });
  }
}

function assertDeleteStatement(statement) {
  if (!/^DELETE\s+FROM\b/i.test(statement)) {
    throw usageError('db_delete_statement_not_supported', {
      command: 'agentsam db delete',
      hints: { note: 'db delete accepts one DELETE FROM statement. DROP/TRUNCATE are not exposed through this command.' },
    });
  }
  if (!/\bWHERE\b/i.test(statement)) {
    throw usageError('db_delete_where_required', {
      command: 'agentsam db delete',
      hints: { note: 'A WHERE clause is required to prevent accidental full-table deletion.' },
    });
  }
}

/**
 * One selector space for every SQL source. A selector names a project SQLite
 * store (`local`, a discovered store id/role/name) or an explicit existing
 * .sqlite/.db file; anything else is a connected Cloudflare D1 database.
 * Both lanes share the same statement guards.
 */
export async function resolveLocalSqliteTarget(selector, cwd) {
  const wanted = clean(selector);
  if (!wanted) return null;
  const explicit = path.resolve(cwd, wanted);
  if (/\.(sqlite3?|db)$/i.test(wanted) && fs.existsSync(explicit)) return { name: path.basename(explicit), path: explicit };
  let project = null;
  try { project = await discoverProjectStores(cwd); } catch { project = null; }
  const stores = (project?.candidates || []).filter((row) => row.driver === 'sqlite' && row.path);
  if (wanted === 'local' || wanted === 'sqlite') {
    const runtime = stores.find((row) => row.role === 'runtime') || stores[0];
    if (runtime) return { name: runtime.id || 'runtime:sqlite', path: path.resolve(cwd, runtime.path) };
    try {
      const root = findProjectRoot(cwd);
      return { name: 'runtime:sqlite', path: resolveDb(root, readProjectConfig(root)).dbPath };
    } catch { return null; }
  }
  const match = stores.find((row) => row.id === wanted || row.name === wanted || `${row.role}:sqlite` === wanted);
  return match ? { name: match.id || wanted, path: path.resolve(cwd, match.path) } : null;
}

async function runLocalSql(kind, target, sql) {
  const statement = normalizeSingleStatement(sql, kind === 'delete' ? 'db_delete_single_statement_only' : kind === 'write' ? 'db_write_single_statement_only' : undefined);
  if (kind === 'query') assertReadOnlyStatement(statement);
  else if (kind === 'write') assertWriteStatement(statement);
  else assertDeleteStatement(statement);
  if (!fs.existsSync(target.path)) {
    throw processError('Local SQLite database not found: ' + target.path, {
      command: 'agentsam db ' + kind, reason: 'target_not_found',
      hints: { next: 'Run agentsam db init, or pass an existing .sqlite file.' },
    });
  }
  const db = await createLocalSqliteDatabase(target.path);
  try {
    const prepared = db.prepare(statement);
    const result = kind === 'query'
      ? { rows: (await prepared.all()).results }
      : (({ changes, lastInsertRowid }) => ({ changes: Number(changes ?? 0), last_insert_rowid: lastInsertRowid == null ? null : Number(lastInsertRowid) }))(await prepared.run());
    return { database: { name: target.name, driver: 'sqlite', path: target.path }, sql: statement, result };
  } finally {
    db.close();
  }
}

async function resolveConnectedDatabase(selector, opts, bridge) {
  const databaseSelector = clean(selector);
  if (!databaseSelector) throw usageError('connected_d1_database_required', { command: 'agentsam db' });
  const connected = await listConnectedD1(opts, bridge);
  if (!connected.available) {
    throw processError('The connected Cloudflare D1 source is unavailable: ' + (connected.reason || 'authorize the AgentSam MCP Cloudflare connection'), {
      command: 'agentsam db',
      reason: 'execution_failed',
      hints: { next: 'Check the configured connection with agentsam mcp doctor <name> --json; reconnect the selected resource if needed.' },
    });
  }
  const matches = connected.databases.filter((row) => row.name === databaseSelector || row.database_id === databaseSelector);
  if (matches.length !== 1) {
    const available = connected.databases.map((row) => row.name).join(', ') || '(none)';
    throw usageError(matches.length
      ? 'More than one connected D1 source matches ' + databaseSelector + '.'
      : 'Connected D1 database not found: ' + databaseSelector + '. Available: ' + available + '. Run agentsam db sources.',
    {
      command: 'agentsam db',
      reason: matches.length ? 'input_invalid' : 'target_not_found',
      hints: { next: 'Choose one exact database name or UUID from agentsam db sources.' },
    });
  }
  return matches[0];
}

async function listConnectedD1(opts = {}, bridge = resolveD1Bridge(opts)) {
  if (!bridge?.available || typeof bridge.invoke !== 'function') {
    return {
      available: false,
      source: 'authorized_mcp_connection',
      reason: bridge?.reason || 'mcp_d1_connection_unavailable',
      databases: [],
    };
  }
  try {
    const response = await bridge.invoke('agentsam_cf_d1_list', {});
    if (response?.ok === false) throw processError('Cloudflare D1 listing failed: ' + clean(response.error || response.code || 'unknown error'), { command: 'agentsam db sources', reason: 'execution_failed' });
    return {
      available: true,
      source: bridge.source || 'authorized_mcp_connection',
      databases: normalizeD1Databases(response),
    };
  } catch (error) {
    return {
      available: false,
      source: bridge.source || 'authorized_mcp_connection',
      reason: safeFailureReason(error),
      databases: [],
    };
  }
}

async function runConnectedD1Query(selector, sql, opts = {}) {
  const databaseSelector = clean(selector);
  const singleStatement = normalizeSingleStatement(sql);
  if (!databaseSelector) {
    throw usageError('db_query_arguments_required', {
      command: 'agentsam db query',
      hints: {
        example: 'agentsam db query example-db \"SELECT name FROM sqlite_schema\"',
        note: 'Use query for SELECT/EXPLAIN; use db write or db delete for mutations with the matching OAuth grant.',
      },
    });
  }
  assertReadOnlyStatement(singleStatement);

  const bridge = resolveD1Bridge(opts);
  const database = await resolveConnectedDatabase(databaseSelector, opts, bridge);
  const response = await bridge.invoke('agentsam_d1_query', {
    database_id: database.database_id,
    sql: singleStatement,
  });
  if (response?.ok === false) throw processError('Cloudflare D1 query failed: ' + clean(response.error || response.code || 'unknown error'), { command: 'agentsam db query', reason: 'execution_failed' });
  return {
    database: { name: database.name, database_id: database.database_id },
    sql: singleStatement,
    result: normalizeD1QueryResult(response),
  };
}

async function runConnectedD1Write(selector, sql, opts = {}) {
  const statement = normalizeSingleStatement(sql, 'db_write_single_statement_only');
  assertWriteStatement(statement);
  const bridge = resolveD1Bridge(opts);
  if (!bridge?.available || typeof bridge.invoke !== 'function') {
    throw processError('The connected Cloudflare D1 source is unavailable: ' + (bridge?.reason || 'authorize the AgentSam MCP Cloudflare connection'), {
      command: 'agentsam db write',
      reason: 'execution_failed',
      hints: { next: 'Check the configured connection with agentsam mcp doctor <name> --json; reconnect the selected resource if needed.' },
    });
  }
  if (!Array.isArray(bridge.allowedTools) || !bridge.allowedTools.includes('agentsam_d1_write')) {
    throw processError('This connection does not include the required D1 write grant for the selected operation.', {
      command: 'agentsam db write',
      reason: 'execution_failed',
      hints: { next: 'Authorize the required write operation on the selected connection; the built-in IAM compatibility connection uses iam:agent.' },
    });
  }
  const database = await resolveConnectedDatabase(selector, opts, bridge);
  const response = await bridge.invoke('agentsam_d1_write', { database_id: database.database_id, sql: statement });
  if (response?.ok === false || response?.success === false) {
    throw processError('Cloudflare D1 write failed: ' + clean(response.error || response.code || 'unknown error'), {
      command: 'agentsam db write',
      reason: 'execution_failed',
      hints: { next: 'Inspect the MCP tool response and the D1 write contract before retrying.' },
    });
  }
  return { database: { name: database.name, database_id: database.database_id }, sql: statement, result: response?.result ?? response };
}

async function runConnectedD1Delete(selector, sql, opts = {}) {
  const statement = normalizeSingleStatement(sql, 'db_delete_single_statement_only');
  assertDeleteStatement(statement);
  const bridge = resolveD1Bridge(opts);
  if (!bridge?.available || typeof bridge.invoke !== 'function') {
    throw processError('The connected Cloudflare D1 source is unavailable: ' + (bridge?.reason || 'authorize the AgentSam MCP Cloudflare connection'), {
      command: 'agentsam db delete',
      reason: 'execution_failed',
      hints: { next: 'Check the configured connection with agentsam mcp doctor <name> --json; reconnect the selected resource if needed.' },
    });
  }
  if (!Array.isArray(bridge.allowedTools) || !bridge.allowedTools.includes('agentsam_d1_delete')) {
    throw processError('This connection does not include the required D1 write grant for the selected operation.', {
      command: 'agentsam db delete',
      reason: 'execution_failed',
      hints: { next: 'Authorize the required write operation on the selected connection; the built-in IAM compatibility connection uses iam:agent.' },
    });
  }
  const database = await resolveConnectedDatabase(selector, opts, bridge);
  const response = await bridge.invoke('agentsam_d1_delete', { database_id: database.database_id, sql: statement });
  if (response?.ok === false || response?.success === false) {
    throw processError('Cloudflare D1 delete failed: ' + clean(response.error || response.code || 'unknown error'), {
      command: 'agentsam db delete',
      reason: 'execution_failed',
      hints: { next: 'Inspect the MCP tool response and the D1 delete contract before retrying.' },
    });
  }
  return { database: { name: database.name, database_id: database.database_id }, sql: statement, result: response?.result ?? response };
}

export function mergeConnectedSources(project, connected) {
  const byName = new Map(connected.databases.map((row) => [row.name, row]));
  const grouped = new Map();
  for (const candidate of project.candidates || []) {
    const key = candidate.driver === 'd1'
      ? 'd1:' + clean(candidate.name)
      : clean(candidate.id) || [candidate.driver, candidate.name, candidate.path].map(clean).join(':');
    const previous = grouped.get(key);
    if (previous) {
      const binding = clean(candidate.binding || candidate.bindingName || candidate.binding_name);
      if (binding && !previous.binding_names.includes(binding)) previous.binding_names.push(binding);
      const declaredIn = clean(candidate.config || candidate.configPath || candidate.wranglerConfig || candidate.source);
      if (declaredIn && !previous.declared_in.includes(declaredIn)) previous.declared_in.push(declaredIn);
      continue;
    }
    grouped.set(key, {
      ...candidate,
      binding_names: [clean(candidate.binding || candidate.bindingName || candidate.binding_name)].filter(Boolean),
      declared_in: [clean(candidate.config || candidate.configPath || candidate.wranglerConfig || candidate.source)].filter(Boolean),
    });
  }
  const candidates = [...grouped.values()].map((candidate) => {
    if (candidate.driver !== 'd1') return candidate;
    const database = byName.get(clean(candidate.name));
    if (!database) return candidate;
    return {
      ...candidate,
      selectable: true,
      connected: true,
      database_id: database.database_id,
      status: 'authorized Cloudflare account connection verified',
    };
  });
  const projectD1Names = new Set(candidates.filter((row) => row.driver === 'd1').map((row) => clean(row.name)));
  for (const database of connected.databases) {
    if (projectD1Names.has(database.name)) continue;
    candidates.push({
      id: 'account:d1:' + database.database_id,
      driver: 'd1',
      role: 'account',
      name: database.name,
      database_id: database.database_id,
      connected: true,
      selectable: true,
      status: 'authorized Cloudflare account connection verified',
    });
  }
  return {
    ...project,
    candidates,
    connected: {
      cloudflare_d1: {
        available: connected.available,
        source: connected.source,
        ...(connected.reason ? { reason: connected.reason } : {}),
        database_count: connected.databases.length,
        databases: connected.databases,
      },
    },
  };
}

export async function runDb(argv = [], opts = {}) {
  const sub = argv[0] || 'status';
  const cwd = opts.cwd || process.cwd();
  const write = opts.write || console.log;

  // Account-level D1 management and full table CRUD through the signed-in
  // account's Cloudflare connection (same API the dashboard uses).
  const hosted = await runHostedDb(sub, argv, opts);
  if (hosted) {
    write(JSON.stringify(hosted, null, 2) + '\n');
    return hosted;
  }

  if (sub === 'sources' || sub === 'list') {
    const project = await discoverProjectStores(cwd);
    const connected = await listConnectedD1(opts);
    const result = mergeConnectedSources(project, connected);
    write(JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  if (sub === 'query') {
    const args = argv.slice(1).filter((value) => value !== '--json');
    const selector = args.shift();
    const localTarget = await resolveLocalSqliteTarget(selector, cwd);
    const result = localTarget
      ? await runLocalSql('query', localTarget, args.join(' '))
      : await runConnectedD1Query(selector, args.join(' '), opts);
    write(JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  if (sub === 'inspect') {
    const localTarget = await resolveLocalSqliteTarget(argv[1], cwd);
    const result = localTarget
      ? await runLocalSql('query', localTarget, D1_SCHEMA_SQL)
      : await runConnectedD1Query(argv[1], D1_SCHEMA_SQL, opts);
    write(JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  if (sub === 'write' || sub === 'delete') {
    const args = argv.slice(1).filter((value) => value !== '--json');
    const selector = args.shift();
    const sql = args.join(' ');
    const localTarget = await resolveLocalSqliteTarget(selector, cwd);
    const result = localTarget
      ? await runLocalSql(sub, localTarget, sql)
      : sub === 'write'
        ? await runConnectedD1Write(selector, sql, opts)
        : await runConnectedD1Delete(selector, sql, opts);
    write(JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  if (sub === 'select') {
    if (argv[1] !== 'knowledge' || !argv[2] || argv.length > 4) {
      throw new Error('Usage: agentsam db select knowledge sqlite|d1 [BINDING]|postgres CONNECTION_ENV');
    }
    const result = await selectKnowledgeStore(cwd, argv[2], argv[3], { bridge: resolveD1Bridge(opts), home: opts.home });
    write(JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  if (sub === 'schema') {
    const options = { remote: false, binding: 'DB', config: 'wrangler.toml' };
    for (let i = 1; i < argv.length; i += 1) {
      const flag = argv[i];
      if (flag === '--remote') options.remote = true;
      else if (['--binding', '--config', '--env', '--limit', '--offset'].includes(flag)) {
        const value = argv[++i];
        if (!value || value.startsWith('--')) {
          throw usageError('db_schema_option_value_required:' + flag, {
            command: 'agentsam db',
            hints: { example: 'agentsam db schema --remote --binding DB --config wrangler.toml' },
          });
        }
        options[{
          '--binding': 'binding',
          '--config': 'config',
          '--env': 'environment',
          '--limit': 'limit',
          '--offset': 'offset',
        }[flag]] = value;
      } else if (flag !== '--json') {
        throw usageError('db_schema_option_unknown:' + flag, {
          command: 'agentsam db',
          hints: { example: 'agentsam db sources' },
        });
      }
    }
    const result = await inspectRemoteD1Schema(cwd, options, opts.dbSchemaDeps);
    write(JSON.stringify(result, null, 2) + '\n');
    return result;
  }

  if (!['init', 'migrate', 'status'].includes(sub)) {
    throw usageError('db_command_unknown:' + sub, {
      command: 'agentsam db',
      hints: {
        example: 'agentsam db sources | agentsam db inspect example-db | agentsam db query example-db "SELECT name FROM sqlite_schema" | agentsam db write example-db "INSERT INTO example_table (id) VALUES (1)"',
        note: 'query, inspect, write and delete take one selector: `local` (or a project store id / .sqlite path) or a connected D1 database. Connected D1 writes/deletes require effective write authorization on the selected connection.',
      },
    });
  }

  const root = findProjectRoot(cwd);
  const config = readProjectConfig(root);
  const paths = resolveDb(root, config);

  if (sub === 'init') {
    const result = await initializeLocalSqlite(paths);
    write('\n  AgentSam local SQLite\n');
    write('  ✓ Database    ' + result.dbPath + '\n');
    write('  ✓ Tables      ' + result.tables.length + '\n');
    write('  ✓ Schema      ' + paths.schemaPath + '\n');
    write('  ✓ Migrations  current\n\n');
    return result;
  }

  if (sub === 'migrate') {
    if (!fs.existsSync(paths.dbPath)) throw new Error('Local DB is not initialized — run agentsam db init first.');
    const db = await createLocalSqliteDatabase(paths.dbPath);
    try {
      const result = await applyRuntimeMigrations(db);
      write('\n  AgentSam local SQLite migrations\n');
      write('  applied       ' + result.applied + '\n');
      write('  known         ' + result.total + '\n');
      write('  path          ' + paths.dbPath + '\n\n');
      return result;
    } finally {
      db.close();
    }
  }

  const local = await inspectLocalSqlite(paths.dbPath);
  const connected = await listConnectedD1(opts);
  const result = {
    ...local,
    connected_d1: {
      available: connected.available,
      database_count: connected.databases.length,
      databases: connected.databases,
      ...(connected.reason ? { reason: connected.reason } : {}),
    },
  };
  write('\n  AgentSam database sources\n');
  write('  Local SQLite  ' + (local.exists ? 'ready' : 'not initialized') + ' · ' + local.dbPath + '\n');
  if (connected.available) {
    write('  Cloudflare D1 ' + connected.databases.length + ' authorized database(s)\n');
    for (const database of connected.databases) write('    • ' + database.name + '\n');
  } else {
    write('  Cloudflare D1 unavailable · ' + (connected.reason || 'connection not configured') + '\n');
  }
  write('\n');
  return result;
}
