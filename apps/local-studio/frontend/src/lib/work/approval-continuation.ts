import type { UiToolCall, UiToolResult } from "./ui-tools.ts";

const MAX_REVIEW_MS = 5 * 60 * 1000;
const POLL_MS = 2000;

function pause(ms: number, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", cancel);
      resolve();
    }, ms);
    signal.addEventListener("abort", cancel, { once: true });
  });
}

type Options = {
  signal: AbortSignal;
  accountId?: string;
  kind: "machine" | "connected";
  onWaiting?: () => void;
  fetchImpl?: typeof fetch;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
  now?: () => number;
};

/**
 * Keep the original tool call in the active turn only. The existing approval
 * queue is authoritative; the tool endpoint rechecks the exact request hash and
 * atomically claims the receipt. Never re-dispatch on an ambiguous network error
 * or store raw commands/connector arguments in a browser persistence layer.
 */
export async function runApprovalBoundTool(
  call: UiToolCall,
  execute: (call: UiToolCall) => Promise<UiToolResult>,
  { signal, accountId, kind, onWaiting, fetchImpl = fetch, wait = pause, now = Date.now }: Options,
): Promise<UiToolResult> {
  signal.throwIfAborted();
  const first = await execute(call);
  signal.throwIfAborted();
  if (first.ok || first.error !== "approval_required") return first;
  const id = first.approval_id;
  const stop = (error: string): UiToolResult => ({
    ...first, ok: false, error,
    instructions: "This operation did not resume. Do not submit a new or modified call automatically.",
  });
  if (!accountId || typeof id !== "string" || !id || id.length > 256) return stop("approval_context_unavailable");

  let args: Record<string, unknown>;
  try {
    const parsed = JSON.parse(call.arguments || "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return stop("arguments_invalid");
    args = parsed;
  } catch { return stop("arguments_invalid"); }
  if (args.approval_id !== undefined && args.approval_id !== id) return stop("approval_request_mismatch");
  // The initial machine selection may have used the default connection. Pin
  // the server-selected target so a later default change cannot move the call.
  if (kind === "machine") {
    const connectionId = first.connection_id;
    if (typeof connectionId !== "string" || !connectionId) return stop("approval_context_unavailable");
    if (typeof args.connection_id === "string" && args.connection_id.trim() && args.connection_id.trim() !== connectionId) return stop("approval_request_mismatch");
    args.connection_id = connectionId;
  }
  const resumed = { ...call, arguments: JSON.stringify({ ...args, approval_id: id }) };
  onWaiting?.();
  const deadline = now() + MAX_REVIEW_MS;
  for (;;) {
    signal.throwIfAborted();
    let approval: { id?: unknown; accountId?: unknown; status?: unknown; expiresAt?: unknown };
    try {
      const response = await fetchImpl("/api/agent-control/v1/approvals/" + encodeURIComponent(id), {
        method: "GET", credentials: "same-origin", cache: "no-store", signal,
        headers: { Accept: "application/json" },
      });
      if (!response.ok) return stop("approval_status_unavailable");
      approval = await response.json();
    } catch (error) {
      if (signal.aborted) throw error;
      return stop("approval_status_unavailable");
    }
    signal.throwIfAborted();
    if (!approval || approval.id !== id || approval.accountId !== accountId) return stop("approval_request_mismatch");
    if (approval.status === "denied" || approval.status === "cancelled" || approval.status === "expired") return stop("approval_" + approval.status);
    if (typeof approval.expiresAt !== "number" || !Number.isFinite(approval.expiresAt)) return stop("approval_status_unavailable");
    if (approval.expiresAt <= now()) return stop("approval_expired");
    if (now() >= deadline) return stop("approval_wait_interrupted");
    if (approval.status === "approved") {
      // One attempt only. A failed result or ambiguous delivery cannot safely
      // be retried; the server owns the actual execution receipt and claim.
      return execute(resumed);
    }
    if (approval.status !== "pending") return stop("approval_invalid_state");
    await wait(Math.min(POLL_MS, deadline - now(), approval.expiresAt - now()), signal);
  }
}
