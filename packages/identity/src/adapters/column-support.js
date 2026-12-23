/**
 * Column capability probe shared by identity adapters.
 *
 * Hosted and older scaffolded databases do not all carry the same optional
 * audit columns. Adapters ask the database instead of assuming, so a writer
 * can record richer evidence where the column exists and still work where it
 * does not.
 *
 * Load budget (10k concurrent users): session resolution asks about 11
 * optional auth_sessions columns. Probing each column with its own query
 * made every authenticated request pay ~11 schema statements before the
 * session row itself. One pragma_table_info(table) read answers every
 * column of that table; the answer is cached per database object for a
 * short TTL so a migration applied mid-process is picked up within a
 * minute, while a fresh binding object still costs exactly one probe.
 */
const TABLE_PROBE_TTL_MS = 60_000;
const tableColumns = new WeakMap(); // db -> Map<table, { at, columns: Map<name, row> }>

async function probeTable(db, table) {
  let known = tableColumns.get(db);
  if (!known) {
    known = new Map();
    tableColumns.set(db, known);
  }
  const cached = known.get(table);
  if (cached && Date.now() - cached.at < TABLE_PROBE_TTL_MS) return cached.columns;
  try {
    const result = await db
      .prepare('SELECT name, type, dflt_value FROM pragma_table_info(?)')
      .bind(table)
      .all();
    const columns = new Map((result?.results || []).map(row => [row.name, row]));
    known.set(table, { at: Date.now(), columns });
    return columns;
  } catch {
    /* probe is advisory; absence just means the writer skips the optional column */
    return cached?.columns || new Map();
  }
}

export async function getColumnInfo(db, table, column) {
  const columns = await probeTable(db, table);
  return columns.get(column) || null;
}

/** Every column of a table in one probe, for hot paths asking about many. */
export async function getTableColumns(db, table) {
  return probeTable(db, table);
}

export async function hasColumn(db, table, column) {
  const columns = await probeTable(db, table);
  if (columns.has(column)) return true;
  // Negative answers are not trusted from cache: a migration applied
  // later in this process must be picked up on the next call. One
  // targeted probe re-checks, and a hit refreshes the table cache.
  try {
    const row = await db
      .prepare('SELECT name, type, dflt_value FROM pragma_table_info(?) WHERE name = ? LIMIT 1')
      .bind(table, column)
      .first();
    if (row) {
      columns.set(column, row);
      return true;
    }
  } catch {
    /* probe is advisory; absence just means the writer skips the optional column */
  }
  return false;
}

/** Preserve the declared timestamp affinity of legacy hosted tables. */
export function timestampForColumn(info, unixSeconds) {
  const type = String(info?.type || '').toUpperCase();
  if (/INT|REAL|NUMERIC/.test(type) || (!type && /unixepoch/i.test(String(info?.dflt_value || '')))) {
    return unixSeconds;
  }
  return new Date(unixSeconds * 1000).toISOString().replace('T', ' ').replace('Z', '');
}

/** Bounded, single-line audit reason so callers cannot write arbitrary blobs. */
export function normalizeRevokeReason(reason) {
  const text = String(reason ?? '').trim().replace(/\s+/g, '_').toLowerCase();
  return (text || 'logout').slice(0, 64);
}
