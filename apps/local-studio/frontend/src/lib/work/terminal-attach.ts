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
export type TerminalSurface = "desktop" | "web" | "cli" | "rc" | "sandbox";

export function hostedTerminalConnectBody(input: {
  lane: string;
  surface?: TerminalSurface;
  clientId: string;
  ptySlot: number;
  cols: number;
  rows: number;
  connectionId?: string;
  runtimeProviderId?: string;
  executionLocation?: string;
  isolationMode?: string;
  cwd?: string;
  shell?: string;
  runtimeSessionId?: string;
  terminalSessionRecordId?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    kind: input.lane,
    surface: input.surface || "web",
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
  if (input.shell) body.shell = input.shell;
  // Reconnect: ask ExecOS/daemon to re-attach the same PTY, and name the
  // durable terminal_sessions row so the backend touches that record.
  if (input.runtimeSessionId) body.session_id = input.runtimeSessionId;
  if (input.terminalSessionRecordId) body.terminal_session_id = input.terminalSessionRecordId;
  return body;
}

export type TerminalCloseRequest =
  | { kind: "hosted_record"; url: string; method: "DELETE" }
  | { kind: "hosted_daemon"; url: string; method: "DELETE" }
  | { kind: "native_daemon"; path: string; method: "DELETE"; recordUrl?: string }
  | { kind: "none" };

/**
 * Record body for a daemon-created PTY (desktop/in-app native websocket).
 * The daemon minted the id; the account backend writes/reattaches the same
 * terminal_sessions row web and CLI read. connection_id is omitted when
 * the UI only knows "runtime-auto" — the backend resolves the account's
 * agentsamd connection or refuses truthfully, never guesses.
 */
export function terminalRecordBody(input: {
  surface: TerminalSurface;
  daemonSessionId: string;
  clientId: string;
  ptySlot: number;
  cols: number;
  rows: number;
  connectionId?: string;
  cwd?: string;
  shell?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    surface: input.surface,
    daemon_session_id: input.daemonSessionId,
    client_id: input.clientId,
    pty_slot: `slot_${input.ptySlot}`,
    cols: input.cols,
    rows: input.rows,
  };
  if (input.connectionId && input.connectionId !== "runtime-auto") body.connection_id = input.connectionId;
  if (input.cwd) body.cwd = input.cwd;
  if (input.shell) body.shell = input.shell;
  return body;
}

export const TERMINAL_RECORD_URL = "/api/agent/terminal/sessions/record";

export function terminalRecordCloseUrl(recordId: string): string {
  return `/api/agent/terminal/sessions/${encodeURIComponent(recordId)}`;
}

/**
 * Explicit close = kill. Hosted sessions close through the account backend
 * (terminal_sessions row + ExecOS); native sessions kill the daemon PTY and
 * settle the same row. Detach never produces a close request.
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
    // Native close kills the daemon PTY, then settles its durable row so
    // web/CLI stop listing a dead session as active.
    return {
      kind: "native_daemon",
      path: `/v1/pty/sessions/${encodeURIComponent(session.runtimeSessionId)}`,
      method: "DELETE",
      recordUrl: session.terminalSessionRecordId
        ? terminalRecordCloseUrl(session.terminalSessionRecordId)
        : undefined,
    };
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

/**
 * Terminal wire-frame routing: control frames are consumed by the UI and
 * must never reach xterm as text. Producers (agentsamd/ExecOS, the Go PTY
 * worker, the Cloudflare sandbox worker) send `session_attached` and friends
 * as JSON, but a relay may deliver that JSON as a binary frame, glued to the
 * first shell output, preceded by whitespace, back-to-back with another
 * control frame, or split across frames. Every one of those shapes used to
 * fall through to `term.write(...)` and print raw JSON in the terminal.
 *
 * Only the known control types below are consumed. Any other JSON a shell
 * prints (including `{"type":"output",...}`) is ordinary output and is
 * preserved byte-for-byte.
 */
export const TERMINAL_CONTROL_TYPES = new Set([
  "session_attached",
  "session_id",
  "workspace_identity",
  "error",
  "exit",
  "closed",
  "ping",
  "pong",
  "heartbeat",
  "resize_ack",
]);

export type TerminalControlMessage = {
  type: string;
  session_id?: string;
  cwd?: string;
  shell?: string;
  code?: string;
  message?: string;
  exit_code?: number;
  pid?: number;
  started_at?: string;
  created_at?: string;
  [key: string]: unknown;
};

export type TerminalFrameResult = {
  controls: TerminalControlMessage[];
  /** Shell output to write to xterm, or null when the frame was all control. */
  output: string | Uint8Array | null;
};

const CONTROL_PREFIX = /^\s*\{\s*"type"\s*:\s*"([a-z_]+)"/;

/** End index (exclusive) of the first JSON object, or -1 when incomplete. */
function firstJsonObjectEnd(text: string): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/** True while `text` could still grow into a known control frame. */
function couldBeControlPrefix(text: string): boolean {
  const match = CONTROL_PREFIX.exec(text);
  if (match) return TERMINAL_CONTROL_TYPES.has(match[1]!);
  // Split inside the `{"type":"…` preamble itself.
  return /^\s*(\{\s*("t(y(p(e("(\s*:\s*("([a-z_]*)?)?)?)?)?)?)?)?)?$/.test(text)
    && [...TERMINAL_CONTROL_TYPES].some((type) => {
      const partial = /"([a-z_]*)$/.exec(text)?.[1] ?? "";
      return type.startsWith(partial);
    });
}

export class TerminalFrameDecoder {
  private buffered = "";

  push(data: string | ArrayBuffer | Uint8Array): TerminalFrameResult {
    const wasBinary = typeof data !== "string";
    const bytes = wasBinary
      ? (data instanceof Uint8Array ? data : new Uint8Array(data))
      : null;
    let text = this.buffered + (bytes ? new TextDecoder().decode(bytes) : (data as string));
    this.buffered = "";
    const controls: TerminalControlMessage[] = [];

    for (;;) {
      // Key order is not part of the protocol: agentsamd (Go) sorts keys, so
      // `type` arrives last. Recognize the object, not its first key.
      const lead = /^\s*\{/.exec(text);
      if (!lead) break;
      const jsonStart = lead[0].length - 1;
      const typeFirst = TERMINAL_CONTROL_TYPES.has(CONTROL_PREFIX.exec(text)?.[1] ?? "");
      const end = firstJsonObjectEnd(text.slice(jsonStart));
      if (end < 0) {
        // Known control frame split across socket frames: hold it instead
        // of printing half a JSON object; the next frame completes it.
        if (!typeFirst) break;
        this.buffered = text;
        return { controls, output: null };
      }
      let message: TerminalControlMessage;
      try {
        message = JSON.parse(text.slice(jsonStart, jsonStart + end)) as TerminalControlMessage;
      } catch {
        break; // Looked like control, is not valid JSON: preserve as output.
      }
      // Without `type` first, also require a control-frame field so JSON
      // printed by a shell command stays ordinary output.
      if (!TERMINAL_CONTROL_TYPES.has(message.type)
        || !(typeFirst || typeof message.session_id === "string" || typeof message.code === "string")) break;
      controls.push(message);
      text = text.slice(jsonStart + end);
      // One frame separator glued on by a relay is not shell output.
      text = text.replace(/^\r\n|^\n/, "");
      if (!text) break;
    }

    if (!controls.length && couldBeControlPrefix(text) && firstJsonObjectEnd(text) < 0) {
      this.buffered = text;
      return { controls, output: null };
    }
    if (!text) return { controls, output: null };
    // Untouched binary output keeps its exact bytes; only a frame we had to
    // decode to strip control JSON comes back as text.
    if (bytes && !controls.length) return { controls, output: bytes };
    return { controls, output: text };
  }

  /** Whatever partial control-looking text remains, as plain output. */
  flush(): string | null {
    const rest = this.buffered;
    this.buffered = "";
    return rest || null;
  }
}

/**
 * Which side of the local/remote line a terminal header must show. The
 * session `lane` is the target the user picked; the transport and execution
 * location are where the shell actually runs, and they win: a "local" lane
 * opened from hosted web runs remotely, and a sandbox on this computer
 * (Docker/Apple container) is local even though it uses the hosted path.
 */
export function terminalHeaderRoute(session: {
  lane?: string;
  runtimeTransport?: "native" | "hosted";
  executionLocation?: string;
  isolationMode?: string;
  runtimeProviderId?: string;
}): { kind: "local" | "remote"; label: "Local" | "Remote" } {
  const provider = String(session.runtimeProviderId || "").trim().toLowerCase();
  const local = { kind: "local", label: "Local" } as const;
  const remote = { kind: "remote", label: "Remote" } as const;
  if (session.runtimeTransport === "native") return local;
  if (session.executionLocation === "local") return local;
  if (session.executionLocation === "remote") return remote;
  if (provider === "docker_engine" || provider === "apple_container" || provider === "agentsamd") return local;
  if (provider.startsWith("cloudflare_") || provider === "google_cloud" || provider === "google") return remote;
  if (session.lane === "remote" || session.lane === "sandbox") return remote;
  // Hosted transport with no location evidence is not this computer.
  if (session.runtimeTransport === "hosted") return remote;
  return local;
}


/** Code and Chat maintain separate selections. A missing selection is not a
 * license to pick the first saved project, or to borrow the other surface's. */
export function selectTerminalProject<T extends { id: string }>(state: {
  projects: T[];
  activeApplication: string;
  activeCodeProjectId: string | null;
  activeProjectId: string | null;
}): T | null {
  const id = state.activeApplication === "code" ? state.activeCodeProjectId : state.activeProjectId;
  return state.projects.find(project => project.id === id) ?? null;
}

/** New shells start in the selected local folder or the machine's default cwd.
 * Existing daemon sessions retain their own cwd and identity. */
export function terminalWorkspaceStart(project: { kind?: string; workspaceRoot?: string | null } | null, explicitCwd?: string) {
  const cwd = explicitCwd || (project?.kind === "filesystem" ? project.workspaceRoot || undefined : undefined);
  return { cwd, cwdMode: cwd ? "project" as const : "machine" as const };
}

/** Informational only: never infer live shell cwd from text or change a PTY. */
export function terminalWorkspaceMismatch(
  session: Parameters<typeof terminalHeaderRoute>[0] & { cwd?: string },
  root: string,
): "environment" | "folder" | null {
  if (terminalHeaderRoute(session).kind !== "local"
    || (session.isolationMode && session.isolationMode !== "none")) return "environment";
  if (!session.cwd) return null;
  // Require a component boundary: /project-other is not inside /project.
  const normalize = (value: string) => value.replace(/\\/g, "/").replace(/\/+$/, "") || "/";
  const folder = normalize(root);
  const cwd = normalize(session.cwd);
  return cwd === folder || cwd.startsWith(folder === "/" ? "/" : folder + "/") ? null : "folder";
}


/** Only an explicit requested shell requires proof of its executable in the attach frame. */
export function terminalShellMatches(requested?: string, reported?: string): boolean {
  const expected = requested?.trim();
  if (!expected) return true;
  if (!reported) return false;
  if (expected.includes("/") || expected.includes("\\")) return expected === reported;
  return reported.split(/[\/\\]/).pop() === expected;
}
