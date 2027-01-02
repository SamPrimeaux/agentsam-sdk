import { createCloudflarePluginOAuthStore } from './cloudflare-plugin-oauth.js';

const API_BASE = 'https://api.cloudflare.com/client/v4';
const OPENAPI_SPEC_URL = 'https://raw.githubusercontent.com/cloudflare/api-schemas/main/openapi.json';
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
let openApiPromise;

function clean(value) {
  return value == null ? '' : String(value).trim();
}

async function loadOpenApiSpec(fetchImpl = fetch) {
  if (!openApiPromise) {
    openApiPromise = fetchImpl(OPENAPI_SPEC_URL, {
      headers: { accept: 'application/json', 'user-agent': 'agentsam-local-studio' },
      cf: { cacheEverything: true, cacheTtl: 3600 },
    }).then(async (response) => {
      if (!response.ok) throw new Error(`cloudflare_openapi_http_${response.status}`);
      return response.json();
    }).catch((error) => {
      openApiPromise = undefined;
      throw error;
    });
  }
  return openApiPromise;
}

const WRITE_SCOPE = /\.(write|run|send|purge|index)$/i;

/**
 * Discovery over the Cloudflare OpenAPI catalog, bounded by the shared
 * provider grant. The spec carries no per-operation OAuth scope annotation,
 * so permission is enforced at the level the evidence supports: a grant with
 * no write-capable scopes exposes read operations only, and every result is
 * annotated with its access class. Scope-level denial still happens at
 * execution time in Cloudflare itself; discovery never claims a scope it
 * cannot prove. Without grantedScopes (no grant resolved) only read
 * operations are exposed.
 */
export async function searchCloudflareApi(query, options = {}) {
  const terms = clean(query).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  if (!terms.length) throw new Error('cloudflare_search_query_required');
  const grantedScopes = Array.isArray(options.grantedScopes)
    ? options.grantedScopes.map((scope) => clean(scope)).filter(Boolean) : null;
  const writePermitted = grantedScopes !== null && grantedScopes.some((scope) => WRITE_SCOPE.test(scope));
  const spec = await loadOpenApiSpec(options.fetchImpl || fetch);
  const results = [];
  for (const [path, pathItem] of Object.entries(spec?.paths || {})) {
    for (const [method, operation] of Object.entries(pathItem || {})) {
      if (!METHODS.has(method.toUpperCase()) || !operation || typeof operation !== 'object') continue;
      const haystack = [path, method, operation.operationId, operation.summary, operation.description, ...(operation.tags || [])]
        .filter(Boolean).join(' ').toLowerCase();
      const score = terms.reduce((total, term) => total + (haystack.includes(term) ? 1 : 0), 0);
      if (!score) continue;
      const access = method.toUpperCase() === 'GET' ? 'read' : 'write';
      if (access === 'write' && !writePermitted) continue;
      results.push({
        method: method.toUpperCase(),
        path,
        operation_id: operation.operationId || null,
        summary: operation.summary || null,
        tags: Array.isArray(operation.tags) ? operation.tags : [],
        access,
        // The OpenAPI document does not establish per-operation OAuth grants.
        // "permitted" is only the coarse access-class discovery filter.
        permitted: true,
        authorization_state: 'provider_check_required',
        score,
      });
    }
  }
  results.sort((left, right) => right.score - left.score || String(left.path).localeCompare(String(right.path)));
  return {
    query: clean(query), total: results.length, results: results.slice(0, 20), source: OPENAPI_SPEC_URL,
    grant: grantedScopes === null ? null : {
      granted_scope_count: grantedScopes.length,
      write_operations_permitted: writePermitted,
      account_id: clean(options.accountId) || null,
    },
  };
}

export async function callCloudflareMcpTool(toolName, args = {}, options = {}) {
  const endpoint = clean(options.endpoint || 'https://mcp.cloudflare.com/mcp');
  const response = await (options.fetchImpl || fetch)(endpoint, {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: `agentsam-${Date.now()}`,
      method: 'tools/call',
      params: { name: clean(toolName), arguments: args },
    }),
  });
  let payload = {};
  const contentType = response.headers.get('content-type') || '';
  if (contentType.includes('text/event-stream')) {
    const stream = await response.text().catch(() => '');
    const data = stream.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).filter(Boolean);
    for (const entry of data.reverse()) {
      try { payload = JSON.parse(entry); break; } catch { /* ignore SSE keepalives/non-JSON frames */ }
    }
  } else {
    payload = await response.json().catch(() => ({}));
  }
  if (!response.ok || payload?.error || payload?.result?.isError) {
    const message = payload?.error?.message || `cloudflare_mcp_http_${response.status}`;
    const error = new Error(message);
    error.code = payload?.error?.code ? `cloudflare_mcp_${payload.error.code}` : 'cloudflare_mcp_call_failed';
    throw error;
  }
  return payload?.result ?? payload;
}

const READ_ONLY_RISK_LEVELS = new Set(["low", "read", "none", ""]);
const MAX_MCP_CONNECTORS = 8;
const MAX_MCP_TOOLS = 80;

function isEnabled(value) {
  return value === true || Number(value) === 1;
}

function connectorSlug(value) {
  const slug = clean(value).toLowerCase().replace(/[^a-z0-9_$]+/g, "_").replace(/^_+|_+$/g, "");
  return slug || "plugin";
}

function stableNameHash(value) {
  let hash = 2166136261;
  for (const char of String(value)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return (hash >>> 0).toString(36).slice(0, 7);
}

/**
 * Adapt AgentSam's already-authorized, account-owned MCP tool registry to
 * Cloudflare Code Mode's McpConnector contract. Only connected, read-only MCP
 * tools are exposed. Mutations remain ordinary AgentSam tools and retain their
 * existing approval/receipt lifecycle.
 */
export async function createAgentSamMcpConnectors(options = {}) {
  const plugins = Array.isArray(options.plugins) ? options.plugins : [];
  const tools = Array.isArray(options.tools) ? options.tools : [];
  const dispatch = options.dispatch;
  if (typeof dispatch !== "function") return [];
  const availablePlugins = plugins.filter((plugin) =>
    plugin?.plugin_key && plugin?.installation_id && isEnabled(plugin.is_enabled)
    && String(plugin.setup_status || "").toLowerCase() === "connected"
    && !["auth_error", "unreachable"].includes(String(plugin.health_status || "").toLowerCase()),
  );
  const candidates = [];
  for (const plugin of availablePlugins) {
    const pluginTools = tools.filter((tool) => {
      const risk = String(tool.risk_level || "").toLowerCase();
      return tool.plugin_key === plugin.plugin_key
        && String(tool.dispatch_target || "").toLowerCase() === "mcp"
        && String(tool.connector_access_class || "").toLowerCase() === "read"
        && READ_ONLY_RISK_LEVELS.has(risk)
        && isEnabled(tool.is_active);
    });
    if (pluginTools.length) candidates.push({ plugin, tools: pluginTools });
  }
  if (!candidates.length) return [];

  const McpConnector = options.McpConnector || (await import("@cloudflare/codemode")).McpConnector;
  if (typeof McpConnector !== "function") throw new Error("cloudflare_codemode_mcp_connector_unavailable");
  const ctx = options.executionContext || {
    waitUntil(promise) { Promise.resolve(promise).catch(() => {}); },
    passThroughOnException() {},
  };
  const connectors = [];
  let totalTools = 0;

  class AgentSamPluginConnector extends McpConnector {
    constructor(name, instructions, connection, toolNames) {
      super(ctx, options.env);
      this.connectorName = name;
      this.connectorInstructions = instructions;
      this.connection = connection;
      this.toolNameMap = toolNames;
    }
    name() { return this.connectorName; }
    instructions() { return this.connectorInstructions; }
    toolName(tool) {
      const originalName = typeof tool === "string" ? tool : tool?.name;
      return this.toolNameMap.get(String(originalName || "")) || connectorSlug(originalName || "tool");
    }
    createConnection() { return this.connection; }
  }

  for (const { plugin, tools: pluginTools } of candidates) {
    if (connectors.length >= MAX_MCP_CONNECTORS || totalTools >= MAX_MCP_TOOLS) break;
    const selected = pluginTools.slice(0, Math.min(32, MAX_MCP_TOOLS - totalTools));
    if (!selected.length) continue;
    const toolMap = new Map(selected.map((tool) => [String(tool.tool_key), tool]));
    const baseNameCounts = new Map();
    for (const tool of selected) {
      const baseName = connectorSlug(tool.tool_key);
      baseNameCounts.set(baseName, (baseNameCounts.get(baseName) || 0) + 1);
    }
    const toolNameMap = new Map(selected.map((tool) => {
      const original = String(tool.tool_key);
      const baseName = connectorSlug(original);
      return [original, baseNameCounts.get(baseName) > 1 ? `${baseName}_${stableNameHash(original)}` : baseName];
    }));
    const connection = {
      name: String(plugin.display_name || plugin.plugin_key),
      instructions: `Connected AgentSam MCP tools for ${String(plugin.display_name || plugin.plugin_key)}. Only read-only tools are exposed in Code Mode. Use the ordinary AgentSam tool runtime for mutations and approval-gated actions.`,
      tools: selected.map((tool) => ({
        name: String(tool.tool_key),
        description: String(tool.description || tool.display_name || tool.tool_name || tool.tool_key).slice(0, 1200),
        inputSchema: tool.input_schema && typeof tool.input_schema === "object" ? tool.input_schema : { type: "object", properties: {} },
        ...(tool.output_schema && typeof tool.output_schema === "object" ? { outputSchema: tool.output_schema } : {}),
      })),
      async listTools() { return { tools: this.tools }; },
      async fetchTools() { return this.tools; },
      client: {
        listTools: async () => ({ tools: connection.tools }),
        callTool: async ({ name, arguments: args = {} }) => {
          const tool = toolMap.get(String(name));
          if (!tool) throw new Error("agentsam_mcp_tool_not_exposed");
          const startedAt = Date.now();
          try {
            const result = await dispatch({
              tool,
              args: args && typeof args === "object" && !Array.isArray(args) ? args : {},
              context: {
                ...(options.context || {}),
                pluginInstallationId: plugin.installation_id,
                sourceClient: "cloudflare-code-mode",
                cloudflareCodeMode: true,
              },
            });
            await options.recordCall?.({ tool, status: "success", durationMs: Date.now() - startedAt, context: options.context || {} });
            if (result && typeof result === "object" && Array.isArray(result.content)) return result;
            const serialized = typeof result === "string" ? result : JSON.stringify(result ?? null);
            return { structuredContent: result ?? null, content: [{ type: "text", text: serialized.slice(0, 120_000) }] };
          } catch (error) {
            await options.recordCall?.({ tool, status: "error", durationMs: Date.now() - startedAt, error, context: options.context || {} });
            throw error;
          }
        },
      },
    };
    const installationSlug = connectorSlug(plugin.installation_key || plugin.installation_id);
    const installationHash = stableNameHash(`${plugin.plugin_key}:${plugin.installation_id}`);
    const connectorPrefix = `mcp_${connectorSlug(plugin.plugin_key)}_${installationSlug}`;
    const connectorName = `${connectorPrefix.slice(0, 60)}_${installationHash}`;
    connectors.push(new AgentSamPluginConnector(connectorName, connection.instructions, connection, toolNameMap));
    totalTools += selected.length;
  }
  return connectors;
}

export function buildApiUrl(requestOptions, accountId) {
  let path = clean(requestOptions?.path);
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('://')) {
    throw new Error('cloudflare_api_relative_path_required');
  }
  path = path.replace(/^\/client\/v4(?=\/|$)/, '');
  if (accountId) path = path.replaceAll('{account_id}', accountId).replaceAll(':account_id', accountId);
  const url = new URL(`${API_BASE}${path}`);
  if (url.origin !== new URL(API_BASE).origin || !url.pathname.startsWith('/client/v4/')) {
    throw new Error('cloudflare_api_relative_path_required');
  }
  // An account-scoped runtime must not use the same token with an explicit
  // different account path. Zone and other provider resource IDs remain
  // subject to Cloudflare's own grant enforcement.
  const accountPath = url.pathname.match(/^\/client\/v4\/accounts\/([^/]+)/);
  if (accountPath && accountId && decodeURIComponent(accountPath[1]) !== accountId) {
    throw new Error('cloudflare_account_scope_mismatch');
  }
  for (const [key, value] of Object.entries(requestOptions?.query || {})) {
    if (value == null) continue;
    if (Array.isArray(value)) value.forEach((item) => url.searchParams.append(key, String(item)));
    else url.searchParams.set(key, String(value));
  }
  return url;
}

export function cloudflareProvider(connection, options = {}) {
  const fetchImpl = options.fetchImpl || fetch;
  let requestCount = 0;
  return {
    name: 'cloudflare',
    types: `declare namespace cloudflare {
  function context(): Promise<{ account_id: string | null }>;
  function request(input: {
    method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    path: string;
    query?: Record<string, string | number | boolean | Array<string | number>>;
    body?: unknown;
  }): Promise<{ ok: boolean; status: number; result: unknown; errors?: unknown; messages?: unknown; result_info?: unknown }>;
}`,
    tools: {
      context: {
        description: 'Return the externally supplied Cloudflare account context. No credential is exposed.',
        execute: async () => ({ account_id: connection.accountId || null }),
      },
      request: {
        description: 'Call one Cloudflare API v4 path. Authentication is injected by trusted host code.',
        execute: async (input) => {
          requestCount += 1;
          if (requestCount > 25) throw new Error('cloudflare_code_mode_request_limit');
          const method = clean(input?.method || 'GET').toUpperCase();
          if (!METHODS.has(method)) throw new Error(`cloudflare_api_method_not_allowed:${method}`);
          if(method!=='GET' && options.allowWrites!==true) throw new Error('cloudflare_write_requires_action_approval');
          const response = await fetchImpl(buildApiUrl(input, connection.accountId), {
            method,
            redirect: 'error',
            headers: {
              authorization: `Bearer ${connection.accessToken}`,
              accept: 'application/json',
              ...(input?.body == null ? {} : { 'content-type': 'application/json' }),
            },
            body: input?.body == null || method === 'GET' ? undefined : JSON.stringify(input.body),
            signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(20_000) : undefined,
          });
          const payload = await response.json().catch(async () => ({ result: await response.text().catch(() => '') }));
          return {
            ok: response.ok && payload?.success !== false,
            status: response.status,
            result: payload?.result ?? payload,
            errors: payload?.errors,
            messages: payload?.messages,
            result_info: payload?.result_info,
          };
        },
      },
    },
  };
}

/**
 * AgentSam's provider runtime. The underlying sandbox package is an
 * implementation detail; policy, account scope, approval, and evidence stay
 * in AgentSam's plugin runtime before this function is called.
 */
// This is a customer operation, not a platform Worker-binding operation. Resolve
// the account-owned installation grant directly even when the caller passes the
// raw Worker env (workflows, agent tools, HTTP). Never fall back to the legacy
// OAuth table or a platform token, and never discard account-selection errors.
export async function resolveCloudflareCodeModeConnection(env, ownerId, options = {}) {
  const selected = clean(options.accountId);
  const grant = await createCloudflarePluginOAuthStore(env).resolveAccessToken(ownerId, {
    connectionId: selected || undefined,
    fetchImpl: options.fetchImpl || fetch,
  });
  if (!grant?.bearerToken) {
    const code=selected ? 'cloudflare_account_not_found' : 'cloudflare_connection_missing';
    throw Object.assign(new Error(code), { code });
  }
  return { accountId: grant.accountId, accessToken: grant.bearerToken };
}

/**
 * The executor takes `{ name, binding }` pairs, not connector instances:
 * an instance's `name` is a method, so passing it through fails every run.
 */
export function connectorBindings(connectors, RpcTarget) {
  class ConnectorTarget extends RpcTarget {
    #connector;
    constructor(connector) { super(); this.#connector = connector; }
    callTool(method, args) { return this.#connector.executeTool(method, args); }
  }
  return connectors.map(connector => ({ name: connector.name(), binding: new ConnectorTarget(connector) }));
}

export async function executeAgentSamCloudflareProgram(env, ownerId, code, options = {}) {
  const source = clean(code);
  if (!source) throw new Error('cloudflare_code_required');
  if (source.length > 24_000) throw new Error('cloudflare_code_too_large');
  if (!env?.LOADER) throw new Error('cloudflare_code_mode_loader_missing');
  const connection = await resolveCloudflareCodeModeConnection(env, ownerId, options);
  const { DynamicWorkerExecutor, resolveProvider, runCode, truncateResult } = await import('@cloudflare/codemode');
  const executor = new DynamicWorkerExecutor({ loader: env.LOADER, timeout: 45_000, globalOutbound: null });
  const outcome = await runCode({
    code: source,
    executor,
    providers: [resolveProvider(cloudflareProvider(connection, options))],
    connectors: options.connectors?.length
      ? connectorBindings(options.connectors, (await import('cloudflare:workers')).RpcTarget)
      : [],
  });
  return { ...outcome, result: truncateResult(outcome.result, { maxTokens: 8_000 }) };
}
