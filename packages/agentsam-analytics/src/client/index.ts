import type {
  AgentSamAnalyticsRange,
  AgentSamAnalyticsReadModels,
  AgentSamAnalyticsSection,
} from "../contracts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const shapes: Record<AgentSamAnalyticsSection, { objects: string[]; arrays: string[] }> = {
  overview: { objects: ["summary"], arrays: ["timeline", "top_operations"] },
  usage: { objects: ["totals", "workers_ai"], arrays: ["by_provider_model"] },
  performance: { objects: [], arrays: ["operations"] },
  health: { objects: ["summary"], arrays: ["failure_clusters", "recent_failures"] },
  scores: { objects: [], arrays: ["families"] },
  "tool-usage": { objects: ["totals", "coverage"], arrays: ["by_tool", "by_day"] },
};

function hasReadModel(section: AgentSamAnalyticsSection, value: unknown, range: AgentSamAnalyticsRange): boolean {
  if (!isRecord(value) || value.range !== range || typeof value.generated_at !== "string"
      || !Number.isFinite(Date.parse(value.generated_at))) return false;
  const shape = shapes[section];
  if (!shape.objects.every(key => isRecord(value[key])) ||
      !shape.arrays.every(key => Array.isArray(value[key]) && (value[key] as unknown[]).every(isRecord))) return false;
  if (section === "usage") {
    return isRecord(value.workers_ai) && Array.isArray(value.workers_ai.daily) && value.workers_ai.daily.every(isRecord);
  }
  if (section === "tool-usage") return value.schema === "agentsam.tool-usage.v2";
  return true;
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

  if (!hasReadModel(section, body, range)) {
    throw new Error("analytics_payload_invalid");
  }

  return body as AgentSamAnalyticsReadModels[T];
}
