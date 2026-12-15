/**
 * Column capability probe shared by identity adapters.
 *
 * Hosted and older scaffolded databases do not all carry the same optional
 * audit columns. Adapters ask the database instead of assuming, so a writer
 * can record richer evidence where the column exists and still work where it
 * does not. Only positive answers are cached: a migration applied later in
 * the same process is picked up on the next call.
 */
const columnInfo = new WeakMap();

export async function getColumnInfo(db, table, column) {
  let known = columnInfo.get(db);
  if (!known) {
    known = new Map();
    columnInfo.set(db, known);
  }
  const key = `${table}.${column}`;
  if (known.has(key)) return known.get(key);
  try {
    const row = await db
      .prepare('SELECT name, type, dflt_value FROM pragma_table_info(?) WHERE name = ? LIMIT 1')
      .bind(table, column)
      .first();
    if (row) {
      known.set(key, row);
      return row;
    }
  } catch {
    /* probe is advisory; absence just means the writer skips the optional column */
  }
  return null;
}

export async function hasColumn(db, table, column) {
  return Boolean(await getColumnInfo(db, table, column));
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
