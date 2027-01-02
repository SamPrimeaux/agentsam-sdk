import type { UiToolCall, UiToolResult } from "./ui-tools.ts";

async function post(body: unknown, signal: AbortSignal, accountId?: string): Promise<UiToolResult> {
  const response = await fetch("/api/machines/tool", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json", ...(accountId ? { "x-agentsam-account": accountId } : {}) },
    credentials: "same-origin",
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json().catch(() => null) as UiToolResult | null;
  return result ?? { ok: false, error: `machine_tool_http_${response.status}` };
}

export async function runMachineTool(call: UiToolCall, signal: AbortSignal, accountId?: string): Promise<UiToolResult> {
  let args: unknown;
  try { args = JSON.parse(call.arguments || "{}"); } catch { return { ok: false, error: "arguments_invalid" }; }
  try {
    return await post({ tool: call.name, args }, signal, accountId);
  } catch (error) {
    if (signal.aborted) throw error;
    return { ok: false, error: "machine_unreachable" };
  }
}

/** Accounts with no enrolled machine, or signed out, simply chat without machine tools. */
export async function hasEnrolledMachine(signal: AbortSignal, accountId?: string): Promise<boolean> {
  try {
    const result = await post({ tool: "machine_list" }, signal, accountId);
    return result.ok === true && Array.isArray(result.machines) && result.machines.length > 0;
  } catch (error) {
    if (signal.aborted) throw error;
    return false;
  }
}

/** A fenced shell block is a single script. Never execute terminal transcripts or split lines. */
export function shellBlockCommand(language: string, source: string): string | null {
  const name = language.split(/\s+/)[0]?.toLowerCase();
  const shell = name === "shell" ? "sh" : name;
  if (!shell || !["bash", "sh", "zsh"].includes(shell) || !source.trim() || source.includes("\0")) return null;
  // The registered machine runner accepts a shell command string. Quote the
  // entire script as one argument, preserving comments, newlines and heredocs.
  return shell + " -c '" + source.replaceAll("'", "'\"'\"'") + "'";
}
