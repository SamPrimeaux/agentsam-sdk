/**
 * Provider-native runtime adapter.
 *
 * The selected AgentSam plugin owns provider credentials and tool execution.
 * This adapter only maps a runtime operation to an already-registered
 * agentsam_tools tool key supplied by the host's account-owned connection
 * resolver. It has no Docker, Cloudflare, AWS, GCP or vendor-specific logic.
 */
export const ADAPTER_ID = "provider_native";

function clean(value) {
  return value == null ? "" : String(value).trim();
}

function objectValue(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function toolMap(connection = {}) {
  const metadata = objectValue(connection.metadata_json || connection.metadata);
  const capabilities = objectValue(connection.capabilities_json || connection.capabilities);
  return objectValue(
    connection.runtime_tools
      || connection.runtime_tools_json
      || capabilities.runtime_tools
      || metadata.runtime_tools
      || metadata.runtime?.tools,
  );
}

function resolveToolKey(connection, operation) {
  const tools = toolMap(connection);
  const operationKey = operation === "terminal.execute" ? "runtime.exec" : operation;
  const direct = clean(tools[operationKey]);
  if (direct) return direct;
  const [domain, action] = operationKey.split(".", 2);
  const nested = objectValue(tools[domain]);
  return clean(nested[action] || tools[operationKey.replace(/\./g, "_")]);
}

function adapterError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function createProviderNativeAdapter(pluginToolExecutor) {
  if (typeof pluginToolExecutor !== "function") {
    throw adapterError("plugin_tool_executor_required", "provider_native requires the host AgentSam plugin tool executor");
  }

  async function invoke({ connection, operation, input = {} }) {
    const accountId = clean(connection.account_id);
    const pluginId = clean(connection.plugin_id || objectValue(connection.metadata_json).plugin_id);
    const installationId = clean(connection.plugin_installation_id || objectValue(connection.metadata_json).plugin_installation_id);
    const toolKey = resolveToolKey(connection, clean(operation));
    if (!accountId || !pluginId || !installationId || !toolKey) {
      throw adapterError(
        "provider_native_tool_unavailable",
        "The selected plugin installation does not expose this runtime operation.",
      );
    }
    const result = await pluginToolExecutor({
      accountId,
      pluginId,
      installationId,
      toolKey,
      operation: clean(operation),
      args: input && typeof input === "object" ? input : {},
      connection,
    });
    if (result?.ok === false) {
      const error = result.error && typeof result.error === "object" ? result.error : {};
      return {
        ok: false,
        retryable: false,
        error: {
          code: clean(error.code) || "provider_native_tool_failed",
          message: clean(error.message) || "The provider plugin could not complete the runtime operation.",
        },
      };
    }
    if (result === null || result === undefined) {
      throw adapterError(
        "provider_native_result_invalid",
        "The provider plugin returned no result for the runtime operation.",
      );
    }
    if (typeof result === "object" && !Array.isArray(result) && "result" in result && result.result == null) {
      throw adapterError(
        "provider_native_result_invalid",
        "The provider plugin returned no result for the runtime operation.",
      );
    }
    return { ok: true, result: result?.result ?? result };
  }

  return Object.freeze({
    ADAPTER_ID,
    supportsOperation(operation, connection) {
      return Boolean(resolveToolKey(connection, clean(operation)));
    },
    invoke,
    async execute({ connection, job }) {
      const result = await invoke({
        connection,
        operation: "terminal.execute",
        input: {
          command: job.command,
          cwd: job.cwd || null,
          timeout_ms: job.timeout_ms || null,
          env: job.env || {},
        },
      });
      if (!result.ok) return result;
      const payload = objectValue(result.result);
      const text = Array.isArray(payload.content) && payload.content.length === 1
        && payload.content[0]?.type === "text" ? payload.content[0].text : null;
      const output = objectValue(payload.structuredContent ?? text ?? payload);
      const exitCode = output.exit_code ?? output.exitCode;
      if (!Number.isInteger(exitCode)) {
        return { ok: false, retryable: false, error: {
          code: "provider_native_execution_result_invalid",
          message: "The provider did not return a terminal exit code.",
        } };
      }
      return {
        ok: true,
        exit_code: exitCode,
        stdout: output.stdout ?? "",
        stderr: output.stderr ?? "",
        timed_out: Boolean(output.timed_out || output.timedOut),
        duration_ms: output.duration_ms ?? output.durationMs ?? null,
        provider_result: result.result,
      };
    },
  });
}
