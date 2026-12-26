import { requestAgentApproval } from "@inneranimalmedia/agentsam-sdk/acp/dependencies";
import {
  callGoogleWorkspaceMcpTool,
  listGoogleWorkspaceMcpTools,
} from "./plugin-mcp-client.js";
import { getGmailMcpAccessToken } from "./gmail-service.js";

const TOOL_PREFIX = "agentsam_gmail_mcp_";
const APPROVAL_KEY = "approval_choice";
const APPROVAL_TTL_SECONDS = 7 * 24 * 60 * 60;

function clean(value) {
  return String(value ?? "").trim();
}

function object(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function json(value) {
  return JSON.stringify(value ?? {});
}

function providerToolName(tool) {
  const configured = clean(tool?.handler_config?.remote_tool || tool?.handler_key);
  if (configured && !configured.startsWith(TOOL_PREFIX)) return configured;
  const name = clean(tool?.tool_name || tool?.tool_key);
  return name.startsWith(TOOL_PREFIX) ? name.slice(TOOL_PREFIX.length) : "";
}

function withAccountEmail(inputSchema) {
  const schema = structuredClone(object(inputSchema));
  schema.type = schema.type || "object";
  schema.properties = object(schema.properties);
  schema.properties.account_email = {
    type: "string",
    format: "email",
    description: "Optional. Choose which connected Gmail account to use. Omit when this plugin installation already selects the intended account.",
  };
  return schema;
}

function isReadTool(name, annotations = {}) {
  if (annotations.readOnlyHint === true) return true;
  if (annotations.readOnlyHint === false) return false;
  return /^(get|list|search|find|read|describe)_/.test(name);
}

function capabilityFor(name, accessClass, available) {
  const candidate = /_filters?$/.test(name)
    ? "email.settings"
    : accessClass === "read"
    ? "email.read"
    : /draft/i.test(name)
      ? "email.draft"
      : /^(send_message|reply|forward)$/.test(name)
        ? "email.send"
        : "email.modify";
  if (available.has(candidate)) return candidate;
  if (available.has("email.modify")) return "email.modify";
  if (available.has("email.read")) return "email.read";
  throw new Error("email_capability_registry_missing");
}

function riskFor(name, annotations = {}, accessClass = "read") {
  if (annotations.destructiveHint === true) return "high";
  if (/(send|reply|forward|trash|spam|apply_sensitive)/i.test(name)) return "high";
  return accessClass === "write" ? "medium" : "low";
}

function displayName(tool) {
  return clean(tool?.title || tool?.name)
    .replace(/[_-]+/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function displayArguments(args) {
  const source = object(args);
  const output = {};
  for (const key of ["to", "cc", "bcc", "subject", "threadId", "messageId", "draftId", "labelId", "labelName"]) {
    if (source[key] !== undefined && source[key] !== null) output[key] = source[key];
  }
  return output;
}

function approvalDetails(result) {
  const request = object(object(result?.inputRequests)[APPROVAL_KEY]);
  const params = object(request.params || request);
  const choiceSchema = object(object(params.requestedSchema).properties?.[APPROVAL_KEY]);
  const values = Array.isArray(choiceSchema.enum) ? choiceSchema.enum : [];
  const labels = Array.isArray(choiceSchema.enumNames) ? choiceSchema.enumNames : [];
  const choices = values.map((value, index) => ({
    value: String(value),
    label: String(labels[index] || value),
  }));
  return {
    request,
    message: clean(params.message || choiceSchema.title || "Google Gmail needs your approval to continue."),
    question: clean(choiceSchema.title),
    choices,
  };
}

function parsedConfig(value) {
  if (value && typeof value === "object") return value;
  try { return object(JSON.parse(value || "{}")); } catch { return {}; }
}

/**
 * Per-connection endpoint. The installation config names an endpoint ("mcp.endpoint"); the plugin
 * registry row owns the catalog ("mcp.endpoints"), so no host is hardcoded here. No selection means
 * the plugin's default endpoint. Google's /v1self variant exposes only tools that need no approval
 * form, so it is meant for unattended runs; the registry itself is always synced from the default.
 */
export function resolveGoogleGmailMcpEndpoint(owner, tool) {
  const fallback = clean(owner?.endpoint_url || tool?.mcp_service_url);
  const selected = clean(parsedConfig(owner?.install_config ?? owner?.install_config_json).mcp?.endpoint);
  if (!selected) return fallback;
  const catalog = object(parsedConfig(owner?.config ?? owner?.config_json).mcp?.endpoints);
  const endpoint = clean(catalog[selected]);
  if (!endpoint) throw new Error("google_gmail_mcp_endpoint_unknown:" + selected.slice(0, 40));
  return endpoint;
}

async function upsertProviderTool(db, plugin, endpoint, remoteTool, availableCapabilities) {
  const name = clean(remoteTool?.name);
  if (!/^[a-z][a-z0-9_]{0,100}$/.test(name)) throw new Error("google_gmail_mcp_tool_name_invalid");
  const toolName = TOOL_PREFIX + name;
  const annotations = object(remoteTool.annotations);
  const accessClass = isReadTool(name, annotations) ? "read" : "write";
  const capabilityKey = capabilityFor(name, accessClass, availableCapabilities);
  const riskLevel = riskFor(name, annotations, accessClass);
  const inputSchema = withAccountEmail(remoteTool.inputSchema || remoteTool.input_schema);
  const outputSchema = remoteTool.outputSchema || remoteTool.output_schema || null;
  const description = [
    clean(remoteTool.description),
    "Optional account_email selects one of the connected Gmail accounts; omit it when the current plugin installation selects the intended account.",
  ].filter(Boolean).join("\n\n");
  const existing = await db.prepare(
    "SELECT id, plugin_id, is_active FROM agentsam_tools WHERE tool_name = ? LIMIT 1"
  ).bind(toolName).first();
  if (existing?.plugin_id && existing.plugin_id !== plugin.id) {
    throw new Error("google_gmail_mcp_tool_name_conflict");
  }

  const saved = await db.prepare(`
    INSERT INTO agentsam_tools (
      tool_name, display_name, tool_category, handler_type, description,
      input_schema, output_schema, mcp_service_url, handler_config,
      intent_tags, intent_category_tags, is_global, tool_key, capability_key,
      handler_key, task_type, domain, capability_tier, oauth_visible,
      plugin_key, plugin_id, sort_priority
    ) VALUES (?, ?, 'email', 'mcp', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'tool_use', 'email', 'common', 1, ?, ?, 50)
    ON CONFLICT(tool_name) DO UPDATE SET
      display_name = excluded.display_name,
      tool_category = excluded.tool_category,
      handler_type = excluded.handler_type,
      description = excluded.description,
      input_schema = excluded.input_schema,
      output_schema = excluded.output_schema,
      mcp_service_url = excluded.mcp_service_url,
      handler_config = excluded.handler_config,
      intent_tags = excluded.intent_tags,
      intent_category_tags = excluded.intent_category_tags,
      tool_key = excluded.tool_key,
      capability_key = excluded.capability_key,
      handler_key = excluded.handler_key,
      task_type = excluded.task_type,
      domain = excluded.domain,
      capability_tier = excluded.capability_tier,
      oauth_visible = 1,
      plugin_key = excluded.plugin_key,
      plugin_id = excluded.plugin_id,
      updated_at = unixepoch()
    RETURNING id
  `).bind(
    toolName,
    displayName(remoteTool),
    description,
    json(inputSchema),
    outputSchema ? json(outputSchema) : null,
    endpoint,
    json({ provider: "google_gmail", remote_tool: name, annotations, dispatch_target_override: "mcp" }),
    json(["gmail", "email"]),
    json(["communications"]),
    toolName,
    capabilityKey,
    name,
    "google-gmail",
    plugin.id,
  ).first();
  const toolId = clean(saved?.id || existing?.id);
  if (!toolId) throw new Error("google_gmail_mcp_tool_upsert_failed");

  await db.prepare(`
    INSERT INTO agentsam_tool_policy (
      tool_id, risk_level, requires_approval, requires_confirmation,
      dispatch_target, oauth_visible, connector_visible, connector_priority,
      connector_access_class
    ) VALUES (?, ?, 0, 0, 'mcp', 1, 1, 20, ?)
    ON CONFLICT(tool_id) DO UPDATE SET
      risk_level = excluded.risk_level,
      requires_approval = 0,
      requires_confirmation = 0,
      dispatch_target = 'mcp',
      oauth_visible = 1,
      connector_visible = 1,
      connector_priority = 20,
      connector_access_class = excluded.connector_access_class,
      updated_at = unixepoch()
  `).bind(toolId, riskLevel, accessClass).run();

  await db.batch([
    db.prepare("DELETE FROM agentsam_tool_capabilities WHERE tool_id = ?").bind(toolId),
    db.prepare(`
      INSERT INTO agentsam_tool_capabilities (
        tool_id, capability_key, requirement_type, is_primary
      ) VALUES (?, ?, 'required', 1)
    `).bind(toolId, capabilityKey),
  ]);
  return { id: toolId, tool_name: toolName, remote_tool: name, access_class: accessClass, capability_key: capabilityKey };
}

/** Sync Google's live tools/list into the existing AgentSam tool registry. */
export async function syncGoogleGmailMcpTools(env, accountId, accountEmail, fetcher = fetch) {
  if (!env?.DB?.prepare) throw new Error("google_gmail_mcp_database_unavailable");
  const plugin = await env.DB.prepare(
    "SELECT id, endpoint_url FROM agentsam_plugins WHERE plugin_key = 'google-gmail' AND provider_key = 'google_gmail' LIMIT 1"
  ).first();
  let endpoint = clean(plugin?.endpoint_url);
  if (!endpoint && plugin?.id) {
    const existingTool = await env.DB.prepare(
      "SELECT mcp_service_url FROM agentsam_tools WHERE plugin_id = ? AND mcp_service_url IS NOT NULL LIMIT 1"
    ).bind(plugin.id).first();
    endpoint = clean(existingTool?.mcp_service_url);
  }
  if (!plugin?.id || !endpoint) throw new Error("google_gmail_mcp_endpoint_unconfigured");
  const token = await getGmailMcpAccessToken(env, accountId, accountEmail);
  const catalog = await listGoogleWorkspaceMcpTools(endpoint, token, fetcher);
  const providerTools = Array.isArray(catalog?.tools) ? catalog.tools : [];
  if (!providerTools.length) throw new Error("google_gmail_mcp_tool_catalog_empty");

  const capabilityRows = await env.DB.prepare(
    "SELECT capability_key FROM agentsam_capabilities WHERE domain = 'email' AND is_active = 1"
  ).all();
  const availableCapabilities = new Set((capabilityRows?.results || []).map((row) => clean(row.capability_key)));
  const synced = [];
  for (const providerTool of providerTools) {
    synced.push(await upsertProviderTool(env.DB, plugin, endpoint, providerTool, availableCapabilities));
  }

  const activeNames = synced.map((tool) => tool.tool_name);
  const existing = await env.DB.prepare(
    "SELECT id, tool_name FROM agentsam_tools WHERE plugin_id = ? AND tool_name LIKE ?"
  ).bind(plugin.id, TOOL_PREFIX + "%").all();
  for (const row of existing?.results || []) {
    if (!activeNames.includes(row.tool_name)) {
      await env.DB.prepare(
        "UPDATE agentsam_tools SET is_active = 0, updated_at = unixepoch() WHERE id = ?"
      ).bind(row.id).run();
    }
  }

  await env.DB.prepare(`
    UPDATE agentsam_plugins
    SET metadata_json = json_set(
      CASE WHEN json_valid(metadata_json) THEN metadata_json ELSE '{}' END,
      '$.toolset_sync_count', ?,
      '$.toolset_synced_at', unixepoch(),
      '$.toolset_server_name', ?
    ), updated_at = unixepoch()
    WHERE id = ?
  `).bind(synced.length, clean(catalog?.discovery?.serverInfo?.name || catalog?.discovery?.server?.name), plugin.id).run();

  await env.DB.prepare(`
    UPDATE agentsam_plugin_installations
    SET health_status = 'healthy',
        last_health_at = unixepoch(),
        last_healthy_at = unixepoch(),
        consecutive_failures = 0,
        last_error_code = NULL,
        last_error_message = NULL,
        updated_at = unixepoch()
    WHERE account_id = ? AND plugin_id = ? AND lower(instance_key) = lower(?)
  `).bind(accountId, plugin.id, clean(accountEmail)).run();

  return { count: synced.length, tools: synced, server: catalog.discovery || null };
}

async function createProviderApproval(env, accountId, tool, context, owner, remoteTool, providerArgs, result) {
  const details = approvalDetails(result);
  if (!clean(result?.requestState) || !details.choices.length) {
    throw new Error("google_gmail_mcp_approval_payload_invalid");
  }
  const now = Math.floor(Date.now() / 1000);
  const email = clean(owner?.installation_key || "").toLowerCase();
  const approval = await requestAgentApproval(env.DB, {
    account_id: accountId,
    session_id: context?.sessionId || context?.session_id,
    conversation_id: context?.conversationId || context?.conversation_id,
    agent_run_id: context?.agentRunId || context?.agent_run_id,
    execution_step_id: context?.executionStepId || context?.execution_step_id,
    tool_call_id: context?.toolCallId || context?.tool_call_id || "google-gmail-mcp:" + globalThis.crypto.randomUUID(),
    capability_key: tool.capability_key,
    tool_name: tool.tool_name,
    tool_id: tool.id,
    tool_key: tool.tool_key,
    handler_key: remoteTool,
    route_key: "google-gmail-mcp",
    action_summary: details.message,
    sanitized_input: {
      provider: "Google Gmail",
      account_email: email,
      tool: remoteTool,
      message: details.message,
      question: details.question,
      choices: details.choices,
      arguments: displayArguments(providerArgs),
    },
    metadata: {
      provider_action: "google_gmail_mcp",
      endpoint: resolveGoogleGmailMcpEndpoint(owner, tool),
      account_email: email,
      remote_tool: remoteTool,
      arguments: providerArgs,
      request_state: result.requestState,
      input_request: details.request,
      allowed_choices: details.choices.map((choice) => choice.value),
      approval_choice_key: APPROVAL_KEY,
    },
    risk_level: tool.policy_risk_level || tool.risk_level || "medium",
    approval_type: "tool",
    expires_at: now + APPROVAL_TTL_SECONDS,
  });
  return {
    status: "approval_required",
    approval_id: approval.id,
    provider: "Google Gmail",
    account_email: email,
    tool: remoteTool,
    message: details.message,
    question: details.question,
    choices: details.choices,
  };
}

/** Execute one of Google's provider-managed Gmail MCP tools. */
export async function executeGoogleGmailMcpTool(env, accountId, tool, args, context, owner, fetcher = fetch) {
  const endpoint = resolveGoogleGmailMcpEndpoint(owner, tool);
  if (!endpoint) throw new Error("google_gmail_mcp_endpoint_unconfigured");
  const accountEmail = clean(object(args).account_email || owner?.installation_key).toLowerCase();
  if (!accountEmail) throw new Error("gmail_account_selection_required");
  const remoteTool = providerToolName(tool);
  if (!remoteTool) throw new Error("google_gmail_mcp_remote_tool_unconfigured");
  const providerArgs = { ...object(args) };
  delete providerArgs.account_email;

  const token = await getGmailMcpAccessToken(env, accountId, accountEmail);
  const result = await callGoogleWorkspaceMcpTool(
    endpoint,
    token,
    remoteTool,
    providerArgs,
    {},
    fetcher,
  );
  if (result?.resultType === "input_required") {
    return createProviderApproval(env, accountId, tool, context, owner, remoteTool, providerArgs, result);
  }
  return {
    provider: "google_gmail",
    tool: remoteTool,
    resultType: result?.resultType || "complete",
    isError: Boolean(result?.isError),
    content: result?.content || [],
    structuredContent: result?.structuredContent ?? null,
    meta: result?._meta || null,
  };
}

/** Resume a Google approval after the user chooses one of the provider's exact enum values. */
export async function resumeGoogleGmailMcpApproval(env, accountId, metadata, decision, providerChoice, fetcher = fetch) {
  const meta = object(metadata);
  if (meta.provider_action !== "google_gmail_mcp") throw new Error("google_gmail_mcp_approval_not_found");
  const allowed = Array.isArray(meta.allowed_choices) ? meta.allowed_choices.map(clean) : [];
  const requested = clean(providerChoice);
  const fallback = String(decision).toLowerCase() === "approved" ? "ALLOW_ONCE" : "DENY_ONCE";
  const choice = requested && allowed.includes(requested) ? requested : fallback;
  if (!allowed.includes(choice)) throw new Error("google_gmail_mcp_approval_choice_invalid");

  const accountEmail = clean(meta.account_email).toLowerCase();
  const endpoint = clean(meta.endpoint);
  const remoteTool = clean(meta.remote_tool);
  const requestState = clean(meta.request_state);
  if (!accountEmail || !endpoint || !remoteTool || !requestState) {
    throw new Error("google_gmail_mcp_approval_context_invalid");
  }
  const token = await getGmailMcpAccessToken(env, accountId, accountEmail);
  const result = await callGoogleWorkspaceMcpTool(
    endpoint,
    token,
    remoteTool,
    object(meta.arguments),
    {
      requestState,
      inputResponses: {
        [clean(meta.approval_choice_key) || APPROVAL_KEY]: {
          action: "accept",
          content: { approval_choice: choice },
        },
      },
    },
    fetcher,
  );
  if (result?.resultType === "input_required") {
    throw new Error("google_gmail_mcp_additional_approval_required");
  }
  return {
    decision: choice.startsWith("DENY") ? "denied" : "approved",
    choice,
    result: {
      resultType: result?.resultType || "complete",
      isError: Boolean(result?.isError),
      content: result?.content || [],
      structuredContent: result?.structuredContent ?? null,
      meta: result?._meta || null,
    },
  };
}
