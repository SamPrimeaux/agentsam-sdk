/**
 * PTY attach truthfulness.
 *
 * A socket opening is not a connected terminal. "Connected" requires a
 * session_attached frame whose session_id matches the session we asked for
 * (or, on first create, the id the daemon/ExecOS just issued). ExecOS is a
 * separate Worker and may never send that frame; after a documented
 * fallback timeout the session is shown as degraded / attach-unconfirmed,
 * never as connected. Detach (socket close, pane unmount) keeps the daemon
 * process and its id for reattach; only an explicit close kills it.
 */

export const ATTACH_CONFIRM_TIMEOUT_MS = 5000;

export type AttachDecision =
  | { kind: "connected"; sessionId: string; pid?: number; startedAt?: string }
  | { kind: "mismatch"; expected: string; received: string }
  | { kind: "daemon_restarted"; sessionId?: string; message: string }
  | { kind: "error"; code: string; message: string }
  | { kind: "ignore" };

export function decideAttachMessage(
  expectedSessionId: string | null | undefined,
  message: {
    type?: string;
    session_id?: string;
    code?: string;
    message?: string;
    pid?: number;
    started_at?: string;
    created_at?: string;
  },
): AttachDecision {
  if (message.type === "session_attached" || message.type === "session_id" || message.type === "workspace_identity") {
    const received = String(message.session_id || "").trim();
    if (!received) return { kind: "ignore" };
    const expected = String(expectedSessionId || "").trim();
    if (expected && received !== expected) {
      return { kind: "mismatch", expected, received };
    }
    return {
      kind: "connected",
      sessionId: received,
      pid: typeof message.pid === "number" && message.pid > 0 ? message.pid : undefined,
      startedAt: message.started_at || message.created_at || undefined,
    };
  }
  if (message.type === "error") {
    const code = String(message.code || "pty_error");
    if (code === "pty_session_not_found" || code === "pty_session_closed") {
      return {
        kind: "daemon_restarted",
        sessionId: message.session_id,
        message: message.message
          || "Terminal session is gone (the daemon restarted or the session was closed). Start a new shell to continue.",
      };
    }
    return { kind: "error", code, message: message.message || code };
  }
  return { kind: "ignore" };
}

/** Hosted connect body: reconnect identity travels with the request. */
export function hostedTerminalConnectBody(input: {
  lane: string;
  clientId: string;
  ptySlot: number;
  cols: number;
  rows: number;
  connectionId?: string;
  runtimeProviderId?: string;
  executionLocation?: string;
  isolationMode?: string;
  cwd?: string;
  runtimeSessionId?: string;
  terminalSessionRecordId?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    kind: input.lane,
    client_id: input.clientId,
    pty_slot: `slot_${input.ptySlot}`,
    cols: input.cols,
    rows: input.rows,
  };
  if (input.connectionId && input.connectionId !== "runtime-auto") body.connection_id = input.connectionId;
  if (input.runtimeProviderId) body.runtime_provider_id = input.runtimeProviderId;
  if (input.executionLocation) body.execution_location = input.executionLocation;
  if (input.isolationMode) body.isolation_mode = input.isolationMode;
  if (input.cwd) body.cwd = input.cwd;
  // Reconnect: ask ExecOS/daemon to re-attach the same PTY, and name the
  // durable terminal_sessions row so the backend touches that record.
  if (input.runtimeSessionId) body.session_id = input.runtimeSessionId;
  if (input.terminalSessionRecordId) body.terminal_session_id = input.terminalSessionRecordId;
  return body;
}

export type TerminalCloseRequest =
  | { kind: "hosted_record"; url: string; method: "DELETE" }
  | { kind: "hosted_daemon"; url: string; method: "DELETE" }
  | { kind: "native_daemon"; path: string; method: "DELETE" }
  | { kind: "none" };

/**
 * Explicit close = kill. Hosted sessions close through the account backend
 * (terminal_sessions row + ExecOS), native sessions through the daemon.
 * Detach never produces a close request.
 */
export function terminalCloseRequest(session: {
  lane: string;
  runtimeTransport?: "native" | "hosted";
  runtimeSessionId?: string;
  terminalSessionRecordId?: string;
  hostedWeb: boolean;
  usesHostedTransport: boolean;
}): TerminalCloseRequest {
  const hosted = session.runtimeTransport === "hosted"
    || (!session.runtimeTransport && session.usesHostedTransport);
  if (hosted) {
    if (session.terminalSessionRecordId) {
      return { kind: "hosted_record", url: `/api/agent/terminal/sessions/${encodeURIComponent(session.terminalSessionRecordId)}`, method: "DELETE" };
    }
    if (session.runtimeSessionId) {
      return { kind: "hosted_daemon", url: `/api/agent/terminal/sessions/${encodeURIComponent(session.runtimeSessionId)}`, method: "DELETE" };
    }
    return { kind: "none" };
  }
  if (session.lane === "local" && session.runtimeSessionId) {
    return { kind: "native_daemon", path: `/v1/pty/sessions/${encodeURIComponent(session.runtimeSessionId)}`, method: "DELETE" };
  }
  return { kind: "none" };
}

export function attachFallbackPatch(runtimeLabel: string): {
  state: "degraded";
  runtimeLabel: string;
  error: string;
} {
  return {
    state: "degraded",
    runtimeLabel: `${runtimeLabel} · attach unconfirmed`,
    error: `attach_unconfirmed: no session_attached frame within ${ATTACH_CONFIRM_TIMEOUT_MS / 1000}s (ExecOS may not send one); socket is open but the PTY attach is not proven.`,
  };
}
