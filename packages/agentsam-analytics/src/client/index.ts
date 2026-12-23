import type {
  AgentSamAnalyticsRange,
  AgentSamAnalyticsReadModels,
  AgentSamAnalyticsSection,
} from "../contracts";

const REQUIRED_KEYS: Record<AgentSamAnalyticsSection, string> = {
  overview: "summary",
  usage: "totals",
  performance: "operations",
  health: "summary",
  scores: "families",
  "tool-usage": "totals",
};

/**
 * A response that answers the right path with the wrong shape (for example a
 * different service owning the same route) must fail here, with a named
 * section, instead of crashing a renderer later.
 */
export function assertAnalyticsShape(section: AgentSamAnalyticsSection, body: unknown): void {
  const key = REQUIRED_KEYS[section];
  const value = body && typeof body === "object" ? (body as Record<string, unknown>)[key] : undefined;
  if (value === undefined || value === null || typeof value !== "object") {
    throw new Error(`analytics_shape_mismatch:${section}`);
  }
}

export async function fetchAgentSamAnalytics<T extends AgentSamAnalyticsSection>(
  section: T,
  range: AgentSamAnalyticsRange,
  options: {
    baseUrl?: string;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
    /** Server-side filter for the Tools dashboard (`tool_key`). */
    tool?: string;
  } = {},
): Promise<AgentSamAnalyticsReadModels[T]> {
  const {
    baseUrl = "",
    signal,
    fetchImpl = fetch,
    tool,
  } = options;

  let relative = `/api/analytics/${section}?range=${encodeURIComponent(range)}`;
  if (tool) relative += `&tool=${encodeURIComponent(tool)}`;
  const url = baseUrl ? `${baseUrl.replace(/\/$/, "")}${relative}` : relative;

  const response = await fetchImpl(url, {
    credentials: "include",
    headers: { accept: "application/json" },
    signal,
  });

  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      typeof body?.error === "string"
        ? body.error
        : `analytics ${section} failed (${response.status})`,
    );
  }

  assertAnalyticsShape(section, body);
  return body as AgentSamAnalyticsReadModels[T];
}

export type AgentSamFinancialReadModel = {
  range: string;
  currency: string;
  generatedAt: string;
  capabilities: string[];
  sources: Array<{
    id: string;
    label: string;
    state: "available" | "empty" | "unavailable";
    recordCount: number | null;
    latestAt?: string | null;
    reason?: string;
  }>;
  metrics: Array<{
    id: string;
    value: number | null;
    unit: "currency" | "count";
    state: "available" | "empty" | "unavailable";
    source: string;
    sampleCount: number;
    note?: string;
  }>;
};

export type AgentSamSecurityReadModel = {
  ok: boolean;
  range: string;
  scans: Array<{
    id: string;
    repository: string;
    git_sha?: string | null;
    status: string;
    source: string;
    checked_at: string;
    dimensions: Record<string, unknown>;
    metrics: Record<string, number>;
  }>;
  limit: number;
  source: string;
};

async function fetchAnalyticsPath(
  relative: string,
  options: { baseUrl?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<unknown> {
  const { baseUrl = "", signal, fetchImpl = fetch } = options;
  const url = baseUrl ? `${baseUrl.replace(/\/$/, "")}${relative}` : relative;
  const response = await fetchImpl(url, {
    credentials: "include",
    headers: { accept: "application/json" },
    signal,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      typeof (body as { error?: unknown })?.error === "string"
        ? (body as { error: string }).error
        : `analytics ${relative} failed (${response.status})`,
    );
  }
  return body;
}

/**
 * Finance reads the host-owned `/api/analytics/financial` endpoint, which
 * answers from account-owned D1 rows. A foreign service answering this path
 * with the wrong shape fails here by name instead of rendering sample data.
 */
export async function fetchAgentSamFinancial(
  range: AgentSamAnalyticsRange,
  options: { baseUrl?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<AgentSamFinancialReadModel> {
  const body = (await fetchAnalyticsPath(
    `/api/analytics/financial?range=${encodeURIComponent(range)}`,
    options,
  )) as Partial<AgentSamFinancialReadModel>;
  if (!Array.isArray(body?.metrics) || !Array.isArray(body?.sources)) {
    throw new Error("analytics_shape_mismatch:finance");
  }
  return body as AgentSamFinancialReadModel;
}

/**
 * Security reads the host-owned `/api/analytics/security` endpoint, which
 * answers from the account-scoped `security.scan` receipts.
 */
export async function fetchAgentSamSecurity(
  range: AgentSamAnalyticsRange,
  options: { baseUrl?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<AgentSamSecurityReadModel> {
  const body = (await fetchAnalyticsPath(
    `/api/analytics/security?range=${encodeURIComponent(range)}`,
    options,
  )) as Partial<AgentSamSecurityReadModel>;
  if (!Array.isArray(body?.scans)) {
    throw new Error("analytics_shape_mismatch:security");
  }
  return body as AgentSamSecurityReadModel;
}

export type AgentSamCloudflareConnect = { label: string; href: string; detail: string };

export type AgentSamHealthDashboard = {
  ok: boolean;
  range: string;
  generatedAt: string;
  edge: {
    available: boolean;
    requests: number | null;
    errors: number | null;
    errorRate: number | null;
    byStatus: Array<{ status: string; requests: number }>;
    reason?: string;
    connect?: AgentSamCloudflareConnect;
  };
  app: {
    available: boolean;
    totals: { events: number; failures: number; successes: number; costUsd: number | null; avgDurationMs: number | null };
    operations: Array<{ domain: string; operation: string; samples: number; failures: number; duration_ms: number | null }>;
    failures: Array<{ domain: string; operation: string; error_code: string | null; status: string; occurred_at: number }>;
  };
  cloudflare?: {
    available: boolean;
    containers: Array<{ id: string; name: string; image: string | null; instancesActive: number; instancesAssigned: number; observabilityLogs: boolean }>;
    containerUsage: { instances: number; vcpus: number; memoryMib: number; diskMb: number } | null;
    durableObjects: {
      requests: number; errors: number; rowsRead: number; rowsWritten: number;
      byScript: Array<{ script: string; requests: number; errors: number; rowsRead: number; rowsWritten: number; activeTimeSeconds: number }>;
    } | null;
    workers: Array<{ script: string; requests: number; errors: number; subrequests: number; wallTimeMs: number }>;
    reason?: string;
    connect?: AgentSamCloudflareConnect;
    packs?: Array<{
      key: string; label: string; description: string; connected: boolean; enabled: boolean;
      health: string; grantedScopes: number; capabilities: string[]; connectHref: string | null;
    }>;
  };
  basin?: { enabled: boolean; status: string };
};

/**
 * Aggregated health: app ledgers + Cloudflare edge, containers, Durable
 * Objects and Workers, read server-side through the account's own grant.
 */
export async function fetchAgentSamHealthDashboard(
  range: AgentSamAnalyticsRange,
  options: { baseUrl?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<AgentSamHealthDashboard> {
  const body = (await fetchAnalyticsPath(
    `/api/analytics/health-dashboard?range=${encodeURIComponent(range)}`,
    options,
  )) as Partial<AgentSamHealthDashboard>;
  if (!body?.app || typeof body.app !== "object" || !body?.edge || typeof body.edge !== "object") {
    throw new Error("analytics_shape_mismatch:health-dashboard");
  }
  return body as AgentSamHealthDashboard;
}
