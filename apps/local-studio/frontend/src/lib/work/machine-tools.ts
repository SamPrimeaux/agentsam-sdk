import type { UiToolCall, UiToolResult } from "./ui-tools.ts";

async function post(body: unknown, signal: AbortSignal): Promise<UiToolResult> {
  const response = await fetch("/api/machines/tool", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json().catch(() => null) as UiToolResult | null;
  return result ?? { ok: false, error: `machine_tool_http_${response.status}` };
}

export async function runMachineTool(call: UiToolCall, signal: AbortSignal): Promise<UiToolResult> {
  let args: unknown;
  try { args = JSON.parse(call.arguments || "{}"); } catch { return { ok: false, error: "arguments_invalid" }; }
  try {
    return await post({ tool: call.name, args }, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, error: "machine_unreachable" };
  }
}

/** Accounts with no enrolled machine, or signed out, simply chat without machine tools. */
export async function hasEnrolledMachine(signal: AbortSignal): Promise<boolean> {
  try {
    const result = await post({ tool: "machine_list" }, signal);
    return result.ok === true && Array.isArray(result.machines) && result.machines.length > 0;
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  }
}
