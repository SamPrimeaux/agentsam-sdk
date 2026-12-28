/**
 * Cloudflare runtime inventory client for Machines & Runtimes.
 * One provider, two modes: Sandbox (agent-facing environment) runs on
 * Containers (Linux microVMs). Every section is either ready with real
 * data or carries a repair action the panel renders as a modal — there
 * is no dead-end "unavailable" state.
 */

export type CloudflareRepair = {
  kind: "connect" | "add_permission" | "choose_account" | "retry";
  title: string;
  description: string;
  action_label: string;
  capabilities: string[];
  missing_scopes?: string[];
  accounts?: { id: string; label: string }[];
};

export type CloudflareSection<T> =
  | ({ state: "ready"; section: string } & T)
  | { state: "repair"; section: string; repair: CloudflareRepair };

export type CloudflareContainerInstance = {
  id: string;
  name: string | null;
  image: string | null;
  state: string;
  state_updated_at: string | null;
  exit_code: number | null;
  location: string | null;
  vcpu: number | null;
  memory: string | null;
};

export type CloudflareContainerApplication = {
  id: string;
  name: string;
  image: string | null;
  version: number | null;
  created_at: string | null;
  updated_at: string | null;
  max_instances: number | null;
  instances_reported: number | null;
  durable_object_namespace_id: string | null;
  sandbox: boolean;
  vcpu: number | null;
  memory: string | null;
  disk: string | null;
  logs_enabled: boolean | null;
  ssh_enabled: boolean;
  health: string | null;
  instances: CloudflareContainerInstance[];
  instances_repair: CloudflareRepair | null;
};

export type CloudflareNamespace = {
  id: string;
  name: string;
  class_name: string | null;
  script: string | null;
  sqlite: boolean;
  objects: { id: string; has_stored_data: boolean }[] | null;
  objects_repair: CloudflareRepair | null;
};

export type CloudflareNamespaceMetrics = {
  namespace_id: string;
  script: string | null;
  requests: number;
  errors: number;
  wall_time_us: number;
  response_body_bytes: number;
  by_type: Record<string, number>;
  by_status: Record<string, number>;
  instances: { name: string; requests: number; errors: number; wall_time_us: number }[];
  billable_duration_gb_s: number;
  active_time_us: number;
  cpu_time_us: number;
  storage_operations: number;
  rows_read: number;
  rows_written: number;
  storage_deletes: number;
  subrequests: number;
  exceeded_cpu_errors: number;
  exceeded_memory_errors: number;
  fatal_internal_errors: number;
  memory_p50_bytes: number | null;
  memory_p95_bytes: number | null;
  memory_max_bytes: number | null;
  stored_bytes: number | null;
};

export type CloudflareDeployment = {
  id: string;
  source: string | null;
  strategy: string | null;
  author_email: string | null;
  message: string | null;
  triggered_by: string | null;
  versions: { version_id: string; percentage: number | null }[];
  created_on: string | null;
};

export type CloudflareIssue = {
  id: string;
  service: string | null;
  title: string;
  type: string | null;
  status: string | null;
  count: number | null;
  first_observed: string | null;
  last_observed: string | null;
};

export type CloudflareRuntime = {
  ok: boolean;
  range: string;
  since: string;
  checked_at: number;
  account: { id: string; label: string } | null;
  connection: { state: "connected" } | { state: "repair"; repair: CloudflareRepair };
  sections: {
    containers: CloudflareSection<{ applications: CloudflareContainerApplication[]; truncated: boolean }>;
    usage: CloudflareSection<{
      usage: { vcpus?: number; memory_mib?: number; disk_mb?: number; instances?: number } | null;
      maximum: { vcpus?: number; memory_mib?: number; disk_mb?: number } | null;
      utilization: { vcpus?: number; memory_mib?: number; disk_mb?: number } | null;
    }>;
    durable_objects: CloudflareSection<{ namespaces: CloudflareNamespace[] }>;
    metrics: CloudflareSection<{
      namespaces: CloudflareNamespaceMetrics[];
      totals: {
        requests: number;
        errors: number;
        wall_time_us: number;
        billable_duration_gb_s: number;
        storage_operations: number;
        active_time_us: number;
        cpu_time_us: number;
      };
    }>;
    deployments: CloudflareSection<{
      scripts: { script: string; deployments: CloudflareDeployment[]; repair: CloudflareRepair | null }[];
    }>;
    observability: CloudflareSection<{ issues: CloudflareIssue[]; active: number }>;
  };
};

export type CloudflareRange = "24h" | "7d" | "30d";

export async function loadCloudflareRuntime(range: CloudflareRange, signal?: AbortSignal): Promise<CloudflareRuntime> {
  const response = await fetch(`/api/runtime/cloudflare?range=${encodeURIComponent(range)}`, {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  const payload = (await response.json().catch(() => ({}))) as Partial<CloudflareRuntime>;
  if (!response.ok || !payload.sections || !payload.connection) {
    throw new Error(
      response.status === 401
        ? "Sign in again to see your Cloudflare runtime."
        : "AgentSam could not load your Cloudflare runtime. Try again.",
    );
  }
  return payload as CloudflareRuntime;
}

/** Microseconds (Cloudflare wall/CPU/active time) as a short duration. */
export function formatMicroseconds(us: number | null | undefined): string {
  if (us == null || !Number.isFinite(us)) return "—";
  const seconds = us / 1_000_000;
  if (seconds < 1) return `${Math.round(us / 1000)} ms`;
  if (seconds < 60) return `${seconds.toFixed(seconds < 10 ? 1 : 0)} s`;
  const minutes = seconds / 60;
  if (minutes < 60) return `${minutes.toFixed(minutes < 10 ? 1 : 0)} min`;
  const hours = minutes / 60;
  return `${hours.toFixed(hours < 10 ? 1 : 0)} h`;
}

export function formatBytes(bytes: number | null | undefined): string {
  if (bytes == null || !Number.isFinite(bytes)) return "—";
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = units[0];
  for (let i = 1; i < units.length && value >= 1024; i += 1) {
    value /= 1024;
    unit = units[i];
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${unit}`;
}

export function formatCount(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return new Intl.NumberFormat("en-US").format(Math.round(value));
}

export function containerStateLabel(state: string): string {
  switch (state.toLowerCase()) {
    case "running": return "Running";
    case "provisioning": case "starting": case "created": return "Starting";
    case "stopping": return "Stopping";
    case "stopped": case "exited": return "Stopped";
    case "failed": case "error": return "Failed";
    default: return "Unknown";
  }
}

/** Plain-English invocation status, matching the Cloudflare dashboard words. */
export function invocationStatusLabel(status: string): string {
  switch (status) {
    case "success": return "Success";
    case "clientDisconnected": return "Client disconnected";
    case "scriptThrewException": return "Script threw exception";
    case "exceededCpu": return "Exceeded CPU";
    case "exceededMemory": return "Exceeded memory";
    case "canceled": return "Canceled";
    default: return status;
  }
}

export function invocationTypeLabel(type: string): string {
  switch (type) {
    case "http": return "HTTP";
    case "alarm": return "Alarm";
    case "websocket": return "WebSocket";
    case "rpc": return "RPC";
    default: return type;
  }
}

/** Account-scoped Worker metadata. Provider script/code/env/credential values are not returned. */
export type CloudflareWorker = {
  id: string;
  name: string;
  created_on: string | null;
  updated_on: string | null;
  deployed_on: string | null;
  logpush: boolean | null;
  observability_enabled: boolean | null;
  issues_enabled: boolean | null;
};

export type CloudflareWorkerInventory = CloudflareSection<{
  items: CloudflareWorker[];
  page: number;
  page_size: number;
  total: number | null;
  has_next: boolean;
  limit_reached: boolean;
}>;

export type CloudflareWorkerDetail =
  | {
    state: "ready";
    worker: CloudflareWorker;
    deployments: CloudflareSection<{
      items: Pick<CloudflareDeployment, "id" | "created_on" | "source" | "strategy" | "versions">[];
      truncated: boolean;
    }>;
    observability: CloudflareSection<{
      items: Pick<CloudflareIssue, "id" | "type" | "status" | "count" | "first_observed" | "last_observed">[];
      truncated: boolean;
    }>;
  }
  | { state: "repair"; repair: CloudflareRepair }
  | { state: "missing" };

export type CloudflareWorkers = {
  ok: boolean;
  checked_at: number;
  account: { id: string; label: string } | null;
  connection: CloudflareRuntime["connection"];
  inventory: CloudflareWorkerInventory | null;
  detail: CloudflareWorkerDetail | null;
};

/** Keep provider and account authority server-side. The only selectable identifier is the Worker. */
export async function loadCloudflareWorkers(
  query: { page: number } | { worker: string },
  signal?: AbortSignal,
): Promise<CloudflareWorkers> {
  const params = "worker" in query
    ? new URLSearchParams({ worker: query.worker })
    : new URLSearchParams({ page: String(query.page) });
  const response = await fetch("/api/runtime/cloudflare/workers?" + params.toString(), {
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  const payload = (await response.json().catch(() => ({}))) as Partial<CloudflareWorkers>;
  if (!response.ok || !payload.connection || payload.ok !== true) {
    throw new Error(response.status === 401
      ? "Sign in again to inspect your Cloudflare Workers."
      : "Could not load Workers from your Cloudflare account. Try again.");
  }
  if (payload.connection.state === "connected"
    && ("worker" in query ? !payload.detail : !payload.inventory)) {
    throw new Error("Cloudflare returned an incomplete resource response. Try again.");
  }
  return payload as CloudflareWorkers;
}
