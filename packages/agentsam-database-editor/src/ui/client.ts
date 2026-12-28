export type DatabaseCapabilityId =
  | "read_rows"
  | "query"
  | "schema"
  | "insert"
  | "update"
  | "delete"
  | "metrics"
  | "export"
  | "transactions";

export type DatabaseSourceCapabilities = Partial<
  Record<DatabaseCapabilityId, boolean>
>;

export type DatabaseSource = {
  id: string;
  provider:
    | "cloudflare-d1"
    | "supabase-postgres"
    | "postgres"
    | "local-sqlite"
    | string;
  engine: "sqlite" | "postgres" | string;
  label: string;
  database_name?: string;
  database_id?: string;
  /** Local runtime absolute file path; never present for remote sources. */
  path_hint?: string;
  account_id?: string;
  file_size?: number;
  created_at?: string;
  region?: string;
  management?: boolean;
  num_tables?: number;
  writable: boolean;
  metrics: boolean;
  capabilities?: DatabaseSourceCapabilities;
  accelerator?: string;
  connection?: string;
  status?: string;
  error?: string;
  /** oauth_resource | deployment_binding | saved_connection | local_runtime */
  source_kind?: string;
  /** user | account | deployment */
  owner_scope?: string;
};

const DATABASE_CAPABILITY_IDS = new Set<DatabaseCapabilityId>([
  "read_rows",
  "query",
  "schema",
  "insert",
  "update",
  "delete",
  "metrics",
  "export",
  "transactions",
]);

/** Normalize wire/provider capability vocab into the portable UI contract. */
export function normalizeDatabaseCapabilities(
  value: unknown,
): DatabaseSourceCapabilities {
  const out: DatabaseSourceCapabilities = {};
  if (Array.isArray(value)) {
    for (const raw of value) {
      const id =
        String(raw || "").trim() === "read"
          ? "read_rows"
          : String(raw || "").trim();
      if (DATABASE_CAPABILITY_IDS.has(id as DatabaseCapabilityId))
        out[id as DatabaseCapabilityId] = true;
    }
    return out;
  }
  if (value && typeof value === "object") {
    for (const [rawKey, rawValue] of Object.entries(
      value as Record<string, unknown>,
    )) {
      const key = rawKey === "read" ? "read_rows" : rawKey;
      if (
        DATABASE_CAPABILITY_IDS.has(key as DatabaseCapabilityId) &&
        typeof rawValue === "boolean"
      ) {
        out[key as DatabaseCapabilityId] = rawValue;
      }
    }
  }
  return out;
}

function normalizeDatabaseSource(
  source: DatabaseSource & { capabilities?: unknown },
): DatabaseSource {
  return {
    ...source,
    capabilities: normalizeDatabaseCapabilities(source.capabilities),
  };
}

export type DatabaseConnectionStatus = {
  provider?: string;
  status: string;
  connect_url?: string;
  reconnect_url?: string;
  account_id?: string;
  error?: string;
  message?: string;
  warning?: string;
  catalog_status?: string;
  source_kind?: string;
  owner_scope?: string;
  latency_ms?: number | null;
};

export type DatabaseSourcesResponse = {
  ok: boolean;
  sources: DatabaseSource[];
  accounts?: Array<{
    id: string;
    name: string;
    writable?: boolean;
    error?: string;
  }>;
  connections?: Record<string, DatabaseConnectionStatus>;
  error?: string;
};

export type DatabaseSeriesPoint = {
  t: string;
  queries?: number | null;
  readQueries?: number | null;
  writeQueries?: number | null;
  rowsRead?: number | null;
  rowsWritten?: number | null;
  sizeBytes?: number | null;
  latencyMs?: number | null;
  tables?: number | null;
  connections?: number | null;
  maxConnections?: number | null;
};

export type DatabaseMetricsResponse = {
  ok: boolean;
  insights?: Array<{
    count?: number;
    avg?: { queryDurationMs?: number };
    sum?: { rowsRead?: number; rowsWritten?: number; rowsReturned?: number };
    dimensions?: { query?: string };
  }>;
  insightsWarning?: string | null;
  start?: string;
  end?: string;
  source: DatabaseSource;
  range: string;
  kpis: {
    queries?: number | null;
    readQueries?: number | null;
    writeQueries?: number | null;
    rowsRead?: number | null;
    rowsWritten?: number | null;
    tables?: number | null;
    storage?: number | null;
    connections?: number | null;
  };
  capacity?: {
    usedBytes?: number | null;
    limitBytes?: number | null;
    pctUsed?: number | null;
    connectionsUsed?: number | null;
    connectionsMax?: number | null;
  };
  series: DatabaseSeriesPoint[];
  health?: {
    status?: string;
    detail?: string;
    latencyMs?: number | null;
    hyperdrive?: string;
  };
  wired?: boolean;
  warning?: string;
  permission_request?: {
    capability_id: string;
    required_permission?: string;
    label: string;
    url: string;
  };
  error?: string;
};

export type DatabaseTableInfo = {
  name: string;
  schema?: string;
  kind?: string;
};

export type DatabaseColumnInfo = {
  name: string;
  type: string;
  nullable?: boolean;
  primaryKey?: boolean;
  defaultValue?: string;
};

export type DatabaseSchemaInfo = {
  name: string;
  schema?: string;
  columns: DatabaseColumnInfo[];
  indexes?: Array<{ name: string; sql?: string | null; unique?: boolean }>;
  foreignKeys?: Array<{
    name?: string;
    columns?: string[];
    refTable?: string;
    refColumns?: string[];
    refSchema?: string;
  }>;
  createSql?: string | null;
};

export type DatabaseRowsResponse = {
  ok: boolean;
  source: DatabaseSource;
  rows: Record<string, unknown>[];
  columns: DatabaseColumnInfo[];
  page: number;
  limit: number;
  total: number;
  total_pages: number;
  error?: string;
};

export type DatabaseQueryResponse = {
  ok: boolean;
  source?: DatabaseSource;
  columns?: string[];
  objects?: Record<string, unknown>[];
  rows?: unknown[][];
  rowCount?: number;
  durationMs?: number;
  rowsRead?: number;
  rowsWritten?: number;
  changes?: number;
  /** Set by the UI after a write ran, so the result can say so. */
  applied?: boolean;
  error?: string;
  requires_approval?: boolean;
  requires_destructive_confirmation?: boolean;
};

export type DatabaseStudioClient = ReturnType<
  typeof createDatabaseStudioClient
>;

export type DatabaseHttpFetch = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>;

export type DatabaseStudioClientOptions = {
  fetch?: DatabaseHttpFetch;
};

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json().catch(() => ({}))) as T & {
    error?: string;
  };
  if (!response.ok) {
    const error = new Error(
      body?.error || `Database request failed (${response.status})`,
    );
    Object.assign(error, body, { status: response.status });
    throw error;
  }
  return body;
}

export function createDatabaseStudioClient(
  baseUrl = "/api/database",
  options: DatabaseStudioClientOptions = {},
) {
  const base = baseUrl.replace(/\/$/, "");
  const requestFetch = options.fetch || fetch;
  const fetchJson = async <T>(path: string, init?: RequestInit) => {
    const response = await requestFetch(`${base}${path}`, {
      credentials: "same-origin",
      ...init,
      headers: {
        ...(init?.body ? { "content-type": "application/json" } : {}),
        ...(init?.headers || {}),
      },
    });
    return readJson<T>(response);
  };

  return {
    async listSources() {
      const response = await fetchJson<DatabaseSourcesResponse>("/sources");
      return {
        ...response,
        sources: (response.sources || []).map((source) =>
          normalizeDatabaseSource(source),
        ),
      };
    },

    management(action: string, input: Record<string, unknown>) {
      return fetchJson<{ ok: boolean; result: Record<string, any> }>(
        "/resources",
        { method: "POST", body: JSON.stringify({ action, ...input }) },
      );
    },

    accountMetrics(accountId: string, range: string) {
      return fetchJson<{
        ok: boolean;
        account_id: string;
        range: string;
        totals?: Record<string, number>;
        databases?: Array<{
          databaseId: string;
          queries: number;
          rowsRead: number;
          rowsWritten: number;
        }>;
        captured_at?: string;
        start?: string;
        end?: string;
        warning?: string;
        permission_request?: {
          capability_id: string;
          required_permission?: string;
          label: string;
          url: string;
        };
        billing?: {
          status: string;
          message?: string;
          info?: unknown;
          usage?: unknown;
        };
      }>(
        `/account-metrics?${new URLSearchParams({ account_id: accountId, range })}`,
      );
    },

    metrics(sourceId: string, range: string) {
      const query = new URLSearchParams({ source_id: sourceId, range });
      return fetchJson<DatabaseMetricsResponse>(`/metrics?${query}`);
    },

    listTables(sourceId: string) {
      const query = new URLSearchParams({ source_id: sourceId });
      return fetchJson<{
        ok: boolean;
        source: DatabaseSource;
        tables: DatabaseTableInfo[];
      }>(`/tables?${query}`);
    },

    schema(sourceId: string, table: DatabaseTableInfo) {
      const query = new URLSearchParams({
        source_id: sourceId,
        table: table.name,
      });
      if (table.schema) query.set("schema", table.schema);
      return fetchJson<{
        ok: boolean;
        source: DatabaseSource;
        schema: DatabaseSchemaInfo;
      }>(`/schema?${query}`);
    },

    rows(
      sourceId: string,
      table: DatabaseTableInfo,
      options: {
        page?: number;
        limit?: number;
        sort?: string;
        dir?: "asc" | "desc";
        filter?: string;
      } = {},
    ) {
      const query = new URLSearchParams({
        source_id: sourceId,
        table: table.name,
        page: String(options.page || 1),
        limit: String(options.limit || 50),
      });
      if (table.schema) query.set("schema", table.schema);
      if (options.sort) query.set("sort", options.sort);
      if (options.dir) query.set("dir", options.dir);
      if (options.filter) query.set("filter", options.filter);
      return fetchJson<DatabaseRowsResponse>(`/rows?${query}`);
    },

    query(
      sourceId: string,
      input: {
        sql: string;
        params?: unknown[];
        studio_approved?: boolean;
        destructive_confirmed?: boolean;
      },
    ) {
      return fetchJson<DatabaseQueryResponse>("/query", {
        method: "POST",
        body: JSON.stringify({ source_id: sourceId, ...input }),
      });
    },

    ddl(
      sourceId: string,
      input: {
        action:
          | "create_table"
          | "drop_table"
          | "alter_table_add_column"
          | "create_index"
          | "drop_index"
          | string;
        table_name?: string;
        schema?: string;
        columns?: Array<{
          name: string;
          type?: string;
          nullable?: boolean;
          primaryKey?: boolean;
          unique?: boolean;
          defaultValue?: string | null;
        }>;
        column?: {
          name: string;
          type?: string;
          nullable?: boolean;
          defaultValue?: string | null;
        };
        column_name?: string;
        new_name?: string;
        column_type?: string;
        nullable?: boolean;
        default_value?: string;
        constraint_name?: string;
        ref_table?: string;
        ref_column?: string;
        ref_schema?: string;
        index_name?: string;
        index_columns?: string[];
        unique?: boolean;
        if_exists?: boolean;
        if_not_exists?: boolean;
        preview_only?: boolean;
        studio_approved?: boolean;
        destructive_confirmed?: boolean;
      },
    ) {
      return fetchJson<{
        ok: boolean;
        preview?: boolean;
        sql?: string;
        action?: string;
        table_name?: string;
        schema?: string | null;
        source?: DatabaseSource;
        receipt?: Record<string, unknown>;
        error?: string;
        requires_approval?: boolean;
        requires_destructive_confirmation?: boolean;
      }>("/ddl", {
        method: "POST",
        body: JSON.stringify({
          source_id: sourceId,
          ...input,
        }),
      });
    },

    createTable(
      sourceId: string,
      input: {
        table_name: string;
        schema?: string;
        columns: Array<{
          name: string;
          type?: string;
          nullable?: boolean;
          primaryKey?: boolean;
          unique?: boolean;
          defaultValue?: string | null;
        }>;
        preview_only?: boolean;
        studio_approved?: boolean;
        destructive_confirmed?: boolean;
      },
    ) {
      return this.ddl(sourceId, { action: "create_table", ...input });
    },

    dropTable(
      sourceId: string,
      input: {
        table_name: string;
        schema?: string;
        if_exists?: boolean;
        confirm_name?: string;
        preview_only?: boolean;
        studio_approved?: boolean;
        destructive_confirmed?: boolean;
      },
    ) {
      return this.ddl(sourceId, { action: "drop_table", ...input });
    },

    insert(
      sourceId: string,
      table: DatabaseTableInfo,
      values: Record<string, unknown>,
    ) {
      return fetchJson<{
        ok: boolean;
        result: { changes?: number; row?: unknown };
      }>("/rows", {
        method: "POST",
        body: JSON.stringify({
          source_id: sourceId,
          table: table.name,
          schema: table.schema,
          values,
        }),
      });
    },

    update(
      sourceId: string,
      table: DatabaseTableInfo,
      values: Record<string, unknown>,
      where: Record<string, unknown>,
    ) {
      return fetchJson<{
        ok: boolean;
        result: { changes?: number; rows?: unknown[] };
      }>("/rows", {
        method: "PATCH",
        body: JSON.stringify({
          source_id: sourceId,
          table: table.name,
          schema: table.schema,
          values,
          where,
        }),
      });
    },

    delete(
      sourceId: string,
      table: DatabaseTableInfo,
      where: Record<string, unknown>,
    ) {
      return fetchJson<{
        ok: boolean;
        result: { changes?: number; rows?: unknown[] };
      }>("/rows", {
        method: "DELETE",
        body: JSON.stringify({
          source_id: sourceId,
          table: table.name,
          schema: table.schema,
          where,
        }),
      });
    },
  };
}
