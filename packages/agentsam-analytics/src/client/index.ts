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
  } = {},
): Promise<AgentSamAnalyticsReadModels[T]> {
  const {
    baseUrl = "",
    signal,
    fetchImpl = fetch,
  } = options;

  const relative = `/api/analytics/${section}?range=${encodeURIComponent(range)}`;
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
