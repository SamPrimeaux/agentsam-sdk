/**
 * Basin SQL is read-only. This module constructs fixed, tenant-scoped queries;
 * the Cloudflare connector supplies an executor using the CALLER'S grant.
 * No platform API token, account fallback or arbitrary browser SQL is accepted.
 */
export type BasinQueryExecutor = (sql: string) => Promise<unknown>;
export interface ScopedBasinActivityOptions {
  accountId: string;
  namespace: string;
  table: string;
  sinceUnixMs: number;
  execute: BasinQueryExecutor;
}
function assertInternalAccountId(accountId: string): void {
  if (typeof accountId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(accountId)) {
    throw new TypeError("authenticated_account_required");
  }
}
function sqlIdentifier(value: string): string {
  if (typeof value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
    throw new TypeError("invalid_basin_table_identifier");
  }
  return value;
}
function timestampLiteral(unixMs: number): string {
  // Basin's live stream stores occurred_at as timestamp, not an integer.
  // Basin SQL compares RFC3339 literals; never inject a caller-supplied string.
  if (!Number.isSafeInteger(unixMs) || unixMs < 0 || unixMs > 253402300799999) {
    throw new TypeError("invalid_analytics_range");
  }
  return "'" + new Date(unixMs).toISOString() + "'";
}
/**
 * Execute a fixed read model, not user-submitted SQL. Caller-authenticated
 * Cloudflare credentials and catalog selection are resolved outside this module
 * by the connector, never inferred from a global Workers environment variable.
 */
export async function queryScopedBasinActivity(options: ScopedBasinActivityOptions): Promise<unknown> {
  assertInternalAccountId(options?.accountId);
  const qualified = sqlIdentifier(options.namespace) + "." + sqlIdentifier(options.table);
  const since = timestampLiteral(options.sinceUnixMs);
  if (typeof options.execute !== "function") {
    throw new TypeError("basin_account_credential_required");
  }
  const sql = `SELECT domain, operation, outcome,
    COUNT(*) AS events, MAX(occurred_at) AS last_seen
    FROM ${qualified}
    WHERE account_id = '${options.accountId}' AND occurred_at >= ${since}
    GROUP BY domain, operation, outcome
    LIMIT 200`;
  return options.execute(sql);
}

/** Read the existing Basin event table without granting arbitrary SQL access. */
export async function queryScopedBasinRuntimeProbes(options: ScopedBasinActivityOptions & { connectionId: string }): Promise<unknown> {
  assertInternalAccountId(options?.accountId);
  if (!/^conn_[A-Za-z0-9_-]{1,80}$/.test(options.connectionId)) throw new TypeError("invalid_runtime_connection");
  const qualified = sqlIdentifier(options.namespace) + "." + sqlIdentifier(options.table);
  const since = timestampLiteral(options.sinceUnixMs);
  if (typeof options.execute !== "function") throw new TypeError("basin_account_credential_required");
  return options.execute(`SELECT event_id, account_id, source_id, occurred_at, outcome, duration_ms, error_code, dimensions, metrics
    FROM ${qualified}
    WHERE account_id = '${options.accountId}' AND occurred_at >= ${since}
      AND domain = 'runtime' AND operation = 'runtime.verify'
      AND source_table = 'terminal_connections' AND source_id = '${options.connectionId}'
    ORDER BY occurred_at DESC LIMIT 100`);
}
