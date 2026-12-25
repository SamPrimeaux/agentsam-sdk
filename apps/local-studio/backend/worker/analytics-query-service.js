import {
  handleAnalyticsQueryRequest as handlePackageAnalyticsQueryRequest,
  queryAgentSamAnalytics,
  queryAgentSamToolUsage,
  queryAgentSamAgentRuns,
} from "@inneranimalmedia/agentsam-analytics/server";
import { handleSecurityAnalytics } from "./security-analytics.js";
import { readBasinRuntimeProbeEvidence } from "./basin-runtime-probes.js";
import { buildFinancialAnalyticsReadModel } from "@inneranimalmedia/financial-analytics/server";

const PRIVATE_HEADERS = {
  "cache-control": "private, no-store, max-age=0",
  vary: "Cookie",
};
const asNumber = (value) => Number.isFinite(Number(value)) ? Number(value) : 0;
const asNullableNumber = (value) => value == null ? null : asNumber(value);

async function cloudflarePermissionCatalog(env) {
  try {
    const { createPluginOAuthPermissionRegistry } = await import("./cloudflare-plugin-permission-registry.js");
    return await createPluginOAuthPermissionRegistry(env).getOAuthPermissionCatalog("cloudflare");
  } catch {
    return null;
  }
}

function failureRow(row, domain = row.domain || "unknown", operation = row.operation || "unknown") {
  return {
    domain: String(domain),
    operation: String(operation),
    error_code: row.error_code == null ? null : String(row.error_code),
    status: String(row.status || "failed"),
    occurred_at: asNumber(row.created_at_unix),
  };
}


const CLOUDFLARE_CONNECT_HREF = "/admin/settings/integrations?capabilities=cloudflare.containers,cloudflare.analytics";

function cloudflareConnect(reason) {
  return {
    reason: String(reason || "cloudflare_authorization_required"),
    connect: {
      label: "Connect Cloudflare",
      href: CLOUDFLARE_CONNECT_HREF,
      detail: "Authorize Containers and Account Analytics so AgentSam can read your container and Durable Object metrics.",
    },
  };
}

async function cloudflareClientFor(env, accountId, capabilityId) {
  if (env?.__agentsamTestCfClient !== undefined) return env.__agentsamTestCfClient;
  const { createCloudflareApiClient } = await import("@inneranimalmedia/agentsam-connector-cloudflare/api-client");
  return createCloudflareApiClient({
    env,
    ownerId: accountId,
    authMode: "oauth",
    capabilityId,
    permissionCatalog: await cloudflarePermissionCatalog(env),
  });
}

function rangeWindowSeconds(rawRange, now) {
  const range = String(rawRange || "30d").toLowerCase();
  if (range === "24h") return 24 * 60 * 60;
  if (range === "7d") return 7 * 24 * 60 * 60;
  if (range === "30d") return 30 * 24 * 60 * 60;
  if (range === "90d") return 90 * 24 * 60 * 60;
  if (range === "ytd") {
    const date = new Date(now * 1000);
    return now - Math.floor(Date.UTC(date.getUTCFullYear(), 0, 1) / 1000);
  }
  return 365 * 24 * 60 * 60;
}

async function discoverBasinForAccount(env, accountId) {
  const unavailable = {
    enabled: false,
    status: "not_connected",
    source: "Cloudflare Basin API",
    checkedAt: null,
    warehouses: [],
    pipelines: [],
    catalogTables: [],
  };
  try {
    const { discoverBasinResources } = await import("@inneranimalmedia/agentsam-connector-cloudflare/families/basin");
    // Test injection only; production always resolves the grant from this account's OAuth row.
    const client = await cloudflareClientFor(env, accountId, "cloudflare.basin.read");
    if (!client?.accountId) {
      return { ...unavailable, enabled: true, status: "permission_required", checkedAt: new Date().toISOString() };
    }
    return { ...unavailable, ...(await discoverBasinResources(client)) };
  } catch (error) {
    const code = String(error?.code || "cloudflare_authorization_required");
    if ([
      "cloudflare_account_selection_required",
      "cloudflare_reconnect_required",
      "cloudflare_authorization_required",
      "cloudflare_permission_denied",
      "cloudflare_permission_required",
    ].includes(code)) {
      return { ...unavailable, enabled: true, status: "permission_required", reason: code };
    }
    return { ...unavailable, reason: code };
  }
}


async function queryCloudflareHttpAnalytics(env, ownerAccountId, rawRange) {
  const unavailable = {
    available: false,
    source: "Cloudflare GraphQL Analytics",
    requests: null,
    errors: null,
    errorRate: null,
    rpm: null,
    byStatus: [],
  };
  const now = Math.floor(Date.now() / 1000);
  const windowSeconds = rangeWindowSeconds(rawRange, now);

  // Cloudflare guarantees at least 31 days of adaptive HTTP analytics. Do not
  // silently show a 31-day slice as though it represented a longer selection.
  if (windowSeconds > 31 * 24 * 60 * 60) {
    return { ...unavailable, reason: "cloudflare_analytics_retention_limit", maxDays: 31 };
  }

  try {
    const client = await cloudflareClientFor(env, ownerAccountId, "cloudflare.analytics");
    if (!client?.accountId) {
      return { ...unavailable, ...cloudflareConnect("cloudflare_account_selection_required") };
    }

    const start = now - windowSeconds;
    const startIso = new Date(start * 1000).toISOString();
    const endIso = new Date(now * 1000).toISOString();
    const query = [
      "query AgentSamHttpHealth($accountTag: string, $start: Time, $end: Time) {",
      "  viewer {",
      "    accounts(filter: { accountTag: $accountTag }) {",
      "      requests: httpRequestsAdaptiveGroups(limit: 10000, filter: { datetime_geq: $start, datetime_leq: $end, requestSource: \"eyeball\" }) { count }",
      "      byStatus: httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end, requestSource: \"eyeball\" }) { count dimensions { edgeResponseStatus } }",
      "    }",
      "  }",
      "}",
    ].join("\n");
    const response = await client.request("POST", "https://api.cloudflare.com/client/v4/graphql", {
      body: {
        query,
        variables: { accountTag: client.accountId, start: startIso, end: endIso },
      },
      capabilityId: "cloudflare.analytics",
    });
    const graph = response?.raw || response?.result || response;
    if (Array.isArray(graph?.errors) && graph.errors.length) {
      const message = String(graph.errors[0]?.message || "Cloudflare Analytics GraphQL query failed");
      const error = new Error(message);
      error.code = /permission|not authorized|unauthorized|authentication/i.test(message)
        ? "cloudflare_permission_denied"
        : "cloudflare_analytics_query_failed";
      throw error;
    }
    const account = graph?.data?.viewer?.accounts?.[0];
    if (!account) return { ...unavailable, ...cloudflareConnect("cloudflare_analytics_no_account_data") };

    const requestGroups = Array.isArray(account.requests) ? account.requests : [];
    const statusGroups = Array.isArray(account.byStatus) ? account.byStatus : [];
    const requests = requestGroups.reduce((sum, row) => sum + asNumber(row.count), 0);
    const byStatus = statusGroups.map((row) => ({
      status: String(row.dimensions?.edgeResponseStatus ?? "unknown"),
      requests: asNumber(row.count),
    })).sort((a, b) => String(a.status).localeCompare(String(b.status), undefined, { numeric: true }));
    const errors = byStatus
      .filter((row) => Number(row.status) >= 500 && Number(row.status) <= 599)
      .reduce((sum, row) => sum + row.requests, 0);
    const minutes = Math.max(1, windowSeconds / 60);

    return {
      available: true,
      source: "Cloudflare GraphQL Analytics",
      requests,
      errors,
      errorRate: requests > 0 ? (errors / requests) * 100 : 0,
      rpm: requests / minutes,
      byStatus,
      windowStart: startIso,
      windowEnd: endIso,
    };
  } catch (error) {
    const code = String(error?.code || "cloudflare_analytics_unavailable");
    return { ...unavailable, ...cloudflareConnect(code) };
  }
}


/**
 * Cloudflare platform health: container inventory + live usage (REST) and
 * Durable Object / Workers metrics (GraphQL Analytics), read through the
 * account's own Cloudflare OAuth grant. Every failure carries a connect
 * path the UI renders as a button — never a dead "unavailable" label.
 */
async function queryCloudflarePlatformHealth(env, ownerAccountId, rawRange) {
  const unavailable = {
    available: false,
    source: "Cloudflare Containers API + GraphQL Analytics",
    containers: [],
    containerUsage: null,
    durableObjects: null,
    workers: [],
  };
  try {
    const client = await cloudflareClientFor(env, ownerAccountId, "cloudflare.containers");
    if (!client?.accountId) {
      return { ...unavailable, ...cloudflareConnect("cloudflare_account_selection_required") };
    }
    const accountPath = `/accounts/${encodeURIComponent(client.accountId)}`;
    const now = Math.floor(Date.now() / 1000);
    const windowSeconds = Math.min(rangeWindowSeconds(rawRange, now), 31 * 24 * 60 * 60);
    const startIso = new Date((now - windowSeconds) * 1000).toISOString();
    const endIso = new Date(now * 1000).toISOString();
    const query = [
      "query AgentSamPlatformHealth($accountTag: string, $start: Time, $end: Time) {",
      "  viewer { accounts(filter: { accountTag: $accountTag }) {",
      "    durableObjects: durableObjectsInvocationsAdaptiveGroups(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end }) { sum { requests errors } dimensions { scriptName } }",
      "    durableObjectStorage: durableObjectsPeriodicGroups(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end }) { sum { rowsRead rowsWritten activeTime } dimensions { scriptName } }",
      "    workers: workersInvocationsAdaptive(limit: 100, filter: { datetime_geq: $start, datetime_leq: $end }) { sum { requests errors subrequests wallTime } dimensions { scriptName } }",
      "  } }",
      "}",
    ].join("\n");

    const [appsResult, usageResult, graphResult] = await Promise.allSettled([
      client.request("GET", `${accountPath}/containers/applications?per_page=100`, { capabilityId: "cloudflare.containers" }),
      client.request("GET", `${accountPath}/containers/usage`, { capabilityId: "cloudflare.containers" }),
      client.request("POST", "https://api.cloudflare.com/client/v4/graphql", {
        body: { query, variables: { accountTag: client.accountId, start: startIso, end: endIso } },
        capabilityId: "cloudflare.analytics",
      }),
    ]);

    const failures = [];
    const noteFailure = (result) => {
      if (result.status === "rejected") failures.push(String(result.reason?.code || result.reason?.message || "cloudflare_request_failed"));
    };
    noteFailure(appsResult); noteFailure(usageResult); noteFailure(graphResult);

    const apps = appsResult.status === "fulfilled"
      ? (Array.isArray(appsResult.value?.result) ? appsResult.value.result : [])
      : [];
    const containers = apps.map((app) => ({
      id: String(app.id || ""),
      name: String(app.name || app.configuration?.name || app.id || "container"),
      image: app.configuration?.image ? String(app.configuration.image) : null,
      instancesActive: asNumber(typeof app.instances === "number" ? app.instances : app.instances?.active ?? app.health?.instances?.active),
      instancesAssigned: asNumber(app.max_instances ?? app.configuration?.max_instances ?? app.instances?.assigned),
      health: typeof app.health === "string" ? app.health : app.health?.status || null,
      observabilityLogs: Boolean(app.observability?.logs?.enabled ?? app.configuration?.observability?.logs?.enabled),
      updatedAt: app.updated_at ? String(app.updated_at) : null,
    })).sort((a, b) => a.name.localeCompare(b.name));

    const usage = usageResult.status === "fulfilled" ? usageResult.value?.result : null;
    const containerUsage = usage ? {
      instances: asNumber(usage.usage?.instances),
      vcpus: asNumber(usage.usage?.vcpus),
      memoryMib: asNumber(usage.usage?.memory_mib),
      diskMb: asNumber(usage.usage?.disk_mb),
      maximum: {
        vcpus: asNullableNumber(usage.maximum?.vcpus),
        memoryMib: asNullableNumber(usage.maximum?.memory_mib),
        diskMb: asNullableNumber(usage.maximum?.disk_mb),
      },
      utilization: {
        vcpus: asNullableNumber(usage.utilization?.vcpus),
        memoryMib: asNullableNumber(usage.utilization?.memory_mib),
        diskMb: asNullableNumber(usage.utilization?.disk_mb),
      },
    } : null;

    let durableObjects = null;
    let workers = [];
    if (graphResult.status === "fulfilled") {
      const graph = graphResult.value?.raw || graphResult.value?.result || graphResult.value;
      if (Array.isArray(graph?.errors) && graph.errors.length) {
        failures.push(/permission|not authorized|unauthorized|authentication/i.test(String(graph.errors[0]?.message || ""))
          ? "cloudflare_permission_denied" : "cloudflare_analytics_query_failed");
      } else {
        const account = graph?.data?.viewer?.accounts?.[0] || {};
        const storageByScript = new Map((Array.isArray(account.durableObjectStorage) ? account.durableObjectStorage : [])
          .map((row) => [String(row.dimensions?.scriptName || "unknown"), row.sum || {}]));
        const byScript = (Array.isArray(account.durableObjects) ? account.durableObjects : []).map((row) => {
          const script = String(row.dimensions?.scriptName || "unknown");
          const storage = storageByScript.get(script) || {};
          return {
            script,
            requests: asNumber(row.sum?.requests),
            errors: asNumber(row.sum?.errors),
            rowsRead: asNumber(storage.rowsRead),
            rowsWritten: asNumber(storage.rowsWritten),
            activeTimeSeconds: asNumber(storage.activeTime) / 1e6,
          };
        }).sort((a, b) => b.requests - a.requests);
        durableObjects = {
          requests: byScript.reduce((sum, row) => sum + row.requests, 0),
          errors: byScript.reduce((sum, row) => sum + row.errors, 0),
          rowsRead: byScript.reduce((sum, row) => sum + row.rowsRead, 0),
          rowsWritten: byScript.reduce((sum, row) => sum + row.rowsWritten, 0),
          byScript,
        };
        workers = (Array.isArray(account.workers) ? account.workers : []).map((row) => ({
          script: String(row.dimensions?.scriptName || "unknown"),
          requests: asNumber(row.sum?.requests),
          errors: asNumber(row.sum?.errors),
          subrequests: asNumber(row.sum?.subrequests),
          wallTimeMs: asNumber(row.sum?.wallTime) / 1000,
        })).sort((a, b) => b.requests - a.requests);
      }
    }

    const available = appsResult.status === "fulfilled" || durableObjects !== null;
    return {
      available,
      source: unavailable.source,
      containers,
      containerUsage,
      durableObjects,
      workers,
      windowStart: startIso,
      windowEnd: endIso,
      ...(available ? {} : cloudflareConnect(failures[0] || "cloudflare_authorization_required")),
      ...(failures.length && available ? { partialFailures: failures } : {}),
    };
  } catch (error) {
    return { ...unavailable, ...cloudflareConnect(String(error?.code || "cloudflare_authorization_required")) };
  }
}


/**
 * Every Cloudflare permission pack as a monitorable surface: connected state,
 * granted scope count, capabilities it unlocks, and a one-click connect path
 * for packs not yet authorized. Single authorization: connecting a pack
 * approves its tools; there is no second approval layer.
 */
async function cloudflarePackInventory(env, accountId) {
  try {
    const { loadPluginRegistry } = await import("./plugin-registry.js");
    const { plugins } = await loadPluginRegistry(env, accountId, { includeDisabled: true });
    return (plugins || [])
      .filter((plugin) => plugin.provider_key === "cloudflare" && plugin.plugin_kind === "oauth" && plugin.plugin_key !== "cloudflare")
      .map((plugin) => {
        const packs = Array.isArray(plugin.config?.oauth_permissions?.packs) ? plugin.config.oauth_permissions.packs : [];
        const pack = packs.find((item) => item && item.id === plugin.plugin_key) || {};
        const install = plugin.install_config && typeof plugin.install_config === "object" ? plugin.install_config : {};
        const connected = ["connected", "configured"].includes(String(plugin.setup_status || ""));
        return {
          key: String(plugin.plugin_key),
          label: String(pack.label || plugin.display_name || plugin.plugin_key),
          description: String(pack.description || plugin.description || ""),
          connected,
          enabled: plugin.is_enabled === 1 || plugin.is_enabled === true,
          health: String(plugin.health_status || "unknown"),
          grantedScopes: Array.isArray(install.granted_scopes) ? install.granted_scopes.length : Math.max(0, Number(install.granted_scope_count || 0)),
          capabilities: Array.isArray(pack.capabilities) ? pack.capabilities.map(String) : [],
          connectHref: connected ? null : (plugin.oauth_connect_url || `/api/connections/cloudflare/start?packs=${encodeURIComponent(plugin.plugin_key)}`),
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label));
  } catch {
    return [];
  }
}

async function buildHealthDashboard(ctx, env, range) {
  const settled = await Promise.allSettled([
    queryAgentSamAnalytics(ctx, "overview", range),
    queryAgentSamAnalytics(ctx, "performance", range),
    queryAgentSamAnalytics(ctx, "health", range),
    queryAgentSamToolUsage(ctx, range),
    queryAgentSamAnalytics(ctx, "usage", range),
    queryAgentSamAgentRuns(ctx, range),
    discoverBasinForAccount(env, ctx.accountId),
    queryCloudflareHttpAnalytics(env, ctx.accountId, range),
    queryCloudflarePlatformHealth(env, ctx.accountId, range),
    cloudflarePackInventory(env, ctx.accountId),
  ]);
  const value = (index, fallback) => settled[index].status === "fulfilled" ? settled[index].value : fallback;
  const overview = value(0, { range, timeline: [] });
  const performance = value(1, { operations: [] });
  const health = value(2, { summary: {}, recent_failures: [], generated_at: new Date().toISOString() });
  const toolUsage = value(3, { totals: {}, by_tool: [], by_day: [], recent_failures: [] });
  const modelUsage = value(4, { totals: {}, by_provider_model: [] });
  const agentRuns = value(5, { totals: {}, by_day: [], recent_failures: [] });
  const basin = value(6, { enabled: false, status: "not_connected" });
  const edge = value(7, { available: false, requests: null, errors: null, errorRate: null, byStatus: [], ...cloudflareConnect("cloudflare_analytics_unavailable") });
  const cloudflare = value(8, { available: false, containers: [], containerUsage: null, durableObjects: null, workers: [], ...cloudflareConnect("cloudflare_authorization_required") });
  const cloudflarePacks = value(9, []);

  const eventTotals = health.summary || {};
  const toolTotals = toolUsage.totals || {};
  const runTotals = agentRuns.totals || {};
  const eventCount = asNumber(eventTotals.total_events);
  const toolCallCount = asNumber(toolTotals.calls);
  const runCount = asNumber(runTotals.runs);
  const totalEvents = eventCount + toolCallCount + runCount;
  const totalFailures = asNumber(eventTotals.failed_events)
    + asNumber(toolTotals.failures)
    + asNumber(runTotals.failures);
  const totalSuccesses = asNumber(eventTotals.successful_events)
    + asNumber(toolTotals.successes)
    + asNumber(runTotals.successes);
  const eventDuration = asNullableNumber(eventTotals.average_duration_ms);
  const toolDuration = asNullableNumber(toolTotals.average_duration_ms);
  const runDuration = asNullableNumber(runTotals.average_latency_ms);
  const weightedDuration = totalEvents > 0
    ? (
      (eventDuration || 0) * eventCount
      + (toolDuration || 0) * toolCallCount
      + (runDuration || 0) * runCount
    ) / totalEvents
    : null;

  const timeline = new Map();
  for (const point of overview.timeline || []) {
    timeline.set(String(point.bucket), {
      bucket: String(point.bucket),
      events: asNumber(point.events),
      failures: asNumber(point.failures),
    });
  }
  for (const point of toolUsage.by_day || []) {
    const key = String(point.bucket);
    const current = timeline.get(key) || { bucket: key, events: 0, failures: 0 };
    current.events += asNumber(point.calls);
    current.failures += asNumber(point.failures);
    timeline.set(key, current);
  }
  for (const point of agentRuns.by_day || []) {
    const key = String(point.bucket);
    const current = timeline.get(key) || { bucket: key, events: 0, failures: 0 };
    current.events += asNumber(point.runs);
    current.failures += asNumber(point.failures);
    timeline.set(key, current);
  }

  const eventOperations = (performance.operations || []).map((row) => ({
    domain: String(row.domain || "unknown"),
    operation: String(row.operation || "unknown"),
    samples: asNumber(row.samples),
    failures: asNumber(row.failures),
    duration_ms: asNullableNumber(row.average_duration_ms),
  }));
  const toolOperations = (toolUsage.by_tool || []).map((row) => ({
    domain: "tools",
    operation: String(row.tool_key || "unknown"),
    samples: asNumber(row.calls),
    failures: asNumber(row.failures),
    duration_ms: asNullableNumber(row.average_duration_ms),
  }));
  const runOperations = runCount > 0 ? [{
    domain: "agents",
    operation: "agent.run",
    samples: runCount,
    failures: asNumber(runTotals.failures),
    duration_ms: runDuration,
  }] : [];

  const eventFailures = (health.recent_failures || []).map((row) => failureRow(row));
  const toolFailures = (toolUsage.recent_failures || []).map((row) => failureRow(row, "tools", row.tool_key));
  const runFailures = (agentRuns.recent_failures || []).map((row) =>
    failureRow(row, "agents", row.mode || "agent.run"),
  );
  const failures = [...eventFailures, ...toolFailures, ...runFailures]
    .sort((a, b) => b.occurred_at - a.occurred_at)
    .slice(0, 50);
  const repository = [...eventFailures, ...toolFailures].filter((row) =>
    /repository|github|deployment|release|ci/i.test(String(row.domain) + " " + String(row.operation)),
  );

  const usageHasSamples = (modelUsage.by_provider_model || []).length > 0;
  const modelCost = usageHasSamples
    ? asNumber(modelUsage.totals?.total_cost_usd)
    : eventCount > 0 ? asNumber(eventTotals.total_cost_usd) : null;

  return {
    ok: true,
    range: String(overview.range || range),
    generatedAt: String(health.generated_at || new Date().toISOString()),
    probeIntervalMinutes: null,
    edge,
    app: {
      available: true,
      source: "Account-scoped D1 operation, tool-call, agent-run and model-usage ledgers",
      totals: {
        events: totalEvents,
        failures: totalFailures,
        successes: totalSuccesses,
        costUsd: totalEvents > 0 ? modelCost : null,
        avgDurationMs: weightedDuration,
      },
      timeline: [...timeline.values()].sort((a, b) => a.bucket.localeCompare(b.bucket)),
      operations: [...eventOperations, ...toolOperations, ...runOperations]
        .sort((a, b) => b.samples - a.samples)
        .slice(0, 50),
      failures,
      repository,
      probes: null,
    },
    basin,
    cloudflare: { ...cloudflare, packs: cloudflarePacks },
    dataAvailability: {
      cloudflare: edge.available || cloudflare.available,
      operations: true,
      basin: basin.enabled && basin.status === "connected",
    },
  };
}

/**
 * Local Studio host adapter. Account identity is always injected from the
 * authenticated session; request parameters and bridge keys cannot choose it.
 */
export async function handleAnalyticsQueryRequest(request, env, accountId) {
  if (!accountId || typeof accountId !== "string" || !accountId.trim()) {
    return { status: 401, headers: PRIVATE_HEADERS, body: { ok: false, error: "authenticated_account_required" } };
  }
  if (!env?.DB || typeof env.DB.prepare !== "function") {
    return { status: 503, headers: PRIVATE_HEADERS, body: { ok: false, error: "analytics_db_unavailable" } };
  }
  if (new URL(request.url).pathname === "/api/analytics/security") {
    return handleSecurityAnalytics(request, env, accountId);
  }
  if (request.method !== "GET") {
    return { status: 405, headers: { ...PRIVATE_HEADERS, allow: "GET" }, body: { ok: false, error: "method_not_allowed" } };
  }

  const url = new URL(request.url);
  const ctx = { db: env.DB, accountId };
  const range = url.searchParams.get("range") || "30d";

  try {
    if (url.pathname === "/api/analytics/runtime-probes") {
      const connection = url.searchParams.get("connection") || "";
      if (!/^conn_[A-Za-z0-9_-]{1,80}$/.test(connection)) return {status:400,headers:PRIVATE_HEADERS,body:{ok:false,error:"invalid_runtime_connection"}};
      const owned = await env.DB.prepare("SELECT id FROM terminal_connections WHERE account_id=? AND id=?").bind(accountId,connection).first();
      if (!owned) return {status:404,headers:PRIVATE_HEADERS,body:{ok:false,error:"runtime_connection_not_found"}};
      const result = await env.DB.prepare("SELECT id,created_at_unix,outcome,duration_ms,error_code,dimensions_json,metrics_json FROM agentsam_analytics WHERE account_id=? AND source_table='terminal_connections' AND source_id=? AND domain='runtime' AND operation='runtime.verify' ORDER BY created_at_unix DESC,id DESC LIMIT 20").bind(accountId,connection).all();
      const safeJson = (value) => { try { return JSON.parse(value); } catch { return {}; } };
      const basin = await readBasinRuntimeProbeEvidence(env, accountId, connection);
      return {status:200,headers:PRIVATE_HEADERS,body:{ok:true,source:"d1_analytics_mirror",basin_read_verified:basin.status==="queried",basin,events:(result.results||[]).map(row=>({id:row.id,createdAt:row.created_at_unix,outcome:row.outcome,durationMs:row.duration_ms,errorCode:row.error_code,dimensions:safeJson(row.dimensions_json),metrics:safeJson(row.metrics_json)}))}};
    }
    if (url.pathname === "/api/analytics/financial") {
      return {
        status: 200,
        headers: PRIVATE_HEADERS,
        body: await buildFinancialAnalyticsReadModel(ctx, range),
      };
    }
    // The aggregated Health dashboard has its own path: "/api/analytics/health" belongs to
    // the portable agentsam-analytics "health" section and must keep that package shape.
    if (url.pathname === "/api/analytics/health-dashboard") {
      return {
        status: 200,
        headers: PRIVATE_HEADERS,
        body: await buildHealthDashboard(ctx, env, range),
      };
    }
    if (url.pathname === "/api/analytics/logs/recent") {
      const requestedWindow = Number.parseInt(url.searchParams.get("window") || "180", 10);
      const windowMinutes = Number.isFinite(requestedWindow)
        ? Math.max(1, Math.min(1440, requestedWindow))
        : 180;
      const since = Math.floor(Date.now() / 1000) - windowMinutes * 60;
      const result = await env.DB.prepare(
        "SELECT id, tool_key, status, error_code, failure_origin, duration_ms, created_at_unix " +
        "FROM agentsam_tool_call_log WHERE account_id = ? AND created_at_unix >= ? " +
        "ORDER BY created_at_unix DESC LIMIT 240",
      ).bind(accountId, since).all();
      const logs = (result?.results || []).map((row) => {
        const status = String(row.status || "failed");
        const toolKey = String(row.tool_key || "unknown");
        const ok = status === "success";
        return {
          id: String(row.id),
          source: "agentsam",
          service: "AgentSam Tool Runtime",
          timestamp: new Date(asNumber(row.created_at_unix) * 1000).toISOString(),
          severity: ok ? "info" : "error",
          message: toolKey + " " + status,
          requestId: String(row.id),
          rayId: "",
          route: "tool:" + toolKey,
          status: null,
          durationMs: asNullableNumber(row.duration_ms),
          errorCode: row.error_code == null ? "" : String(row.error_code),
          provider: "",
          model: "",
          metadata: {
            status,
            failure_origin: row.failure_origin == null ? "" : String(row.failure_origin),
          },
        };
      });
      return {
        status: 200,
        headers: PRIVATE_HEADERS,
        body: {
          ok: true,
          source: "AgentSam D1 tool-call ledger",
          generatedAt: new Date().toISOString(),
          logs,
        },
      };
    }
    if (url.pathname === "/api/analytics/tool-usage") {
      return {
        status: 200,
        headers: PRIVATE_HEADERS,
        body: await queryAgentSamToolUsage(ctx, range, url.searchParams.get("tool")),
      };
    }

    const result = await handlePackageAnalyticsQueryRequest(request, ctx);
    return {
      ...result,
      headers: { ...PRIVATE_HEADERS, ...(result.headers || {}) },
    };
  } catch (error) {
    const status = Number(error?.status || 500);
    return {
      status: status >= 400 && status <= 599 ? status : 500,
      headers: PRIVATE_HEADERS,
      body: { ok: false, error: String(error?.message || error).slice(0, 200) },
    };
  }
}
