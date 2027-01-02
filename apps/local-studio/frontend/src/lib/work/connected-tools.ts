import type { UiToolCall, UiToolDef, UiToolResult } from "./ui-tools.ts";

export const CONNECTED_TOOLS: readonly UiToolDef[] = [
  {
    name: "connected_tools_search",
    description: "Discover this account's connected, registered provider tools by provider, capability, or action (e.g. cloudflare, github, gmail). Returns exact tool keys and argument schemas. A registered tool does not guarantee a provider request will succeed.",
    parameters: { type: "object", properties: { query: { type: "string" }, plugin_key:{type:"string",description:"Exact plugin key from a selected capability; omit for general search."} }, required: ["query"], additionalProperties: false },
  },
  {
    name: "connected_tool_execute",
    description: "Execute an exact tool returned by connected_tools_search with its argument schema. Uses the existing account authorization. Never invent tool keys, credentials, or account identifiers. Report the actual provider result.",
    parameters: { type: "object", properties: {
      tool_key: { type: "string" },
      arguments: { type: "object", additionalProperties: true },
      approval_id: { type: "string", description: "Only an existing action-specific approval ID returned by the host. Never invent it." },
    }, required: ["tool_key", "arguments"], additionalProperties: false },
  },
];
export const CONNECTED_TOOL_NAMES = new Set(CONNECTED_TOOLS.map(tool => tool.name));

export function connectedToolsForRunMode(runMode: string): readonly UiToolDef[] {
  return ["agent", "debug", "multitask"].includes(runMode) ? CONNECTED_TOOLS : [];
}

export async function runConnectedTool(call: UiToolCall, signal: AbortSignal, conversationId?: string, fetchImpl = fetch): Promise<UiToolResult> {
  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(call.arguments || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    args = parsed;
  } catch { return { ok: false, error: "arguments_invalid" }; }
  if (!CONNECTED_TOOL_NAMES.has(call.name)) return { ok: false, error: "unknown_tool" };
  if (call.name === "connected_tools_search" && (typeof args.query !== "string" || (args.plugin_key!==undefined && typeof args.plugin_key!=="string"))) return { ok: false, error: "query_required" };
  if (call.name === "connected_tool_execute" && (typeof args.tool_key !== "string" || !args.arguments || typeof args.arguments !== "object" || Array.isArray(args.arguments))) return { ok: false, error: "arguments_invalid" };
  // Whitelist the wire fields: model output cannot choose the account, approve
  // a tool, change the execution action, or override the authenticated session.
  const body = call.name === "connected_tools_search"
    ? { action: "discover", query: args.query, ...(typeof args.plugin_key==="string"&&args.plugin_key?{plugin_key:args.plugin_key}:{}) }
    : { action: "agent_execute", tool_key: args.tool_key, arguments: args.arguments, conversation_id: conversationId || null, ...(typeof args.approval_id==="string"?{approval_id:args.approval_id}:{}) };
  try {
    const response = await fetchImpl("/api/plugins/tools/execute", {
      method: "POST", credentials: "same-origin", signal,
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    const payload = await response.json().catch(() => null) as UiToolResult | null;
    if (!response.ok || !payload || payload.ok !== true) {
      return { ok: false, error: payload?.error || `connected_tool_http_${response.status}`, ...(typeof payload?.approval_id==="string"?{approval_id:payload.approval_id,instructions:payload.instructions}:{}) };
    }
    if (call.name === "connected_tool_execute") {
      // The registry transports provider results, not just HTTP status.
      // Code Mode can return an unsuccessful Cloudflare API response in
      // a successfully completed program. Preserve that evidence for the model.
      const provider = payload.result as Record<string, unknown> | null | undefined;
      const codeResult = args.tool_key === "cloudflare-api-runtime.execute"
        ? provider?.result as Record<string, unknown> | null | undefined : null;
      if (provider?.ok === false || provider?.isError === true || codeResult?.ok === false) {
        return { ...payload, ok: false, error: "connected_provider_operation_failed" };
      }
    }
    return payload;
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, error: "connected_tool_unreachable" };
  }
}
