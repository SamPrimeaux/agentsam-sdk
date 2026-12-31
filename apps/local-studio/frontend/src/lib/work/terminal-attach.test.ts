import test from "node:test";
import assert from "node:assert/strict";
import {
  attachFallbackPatch,
  decideAttachMessage,
  terminalShellMatches,
  hostedTerminalConnectBody,
  terminalCloseRequest,
  terminalRecordBody,
  TerminalFrameDecoder,
  terminalHeaderRoute,
  selectTerminalProject,
  terminalWorkspaceStart,
  terminalWorkspaceMismatch,
} from "./terminal-attach.ts";

test("connected only on a matching session_attached frame", () => {
  assert.deepEqual(
    decideAttachMessage("pty_1", { type: "session_attached", session_id: "pty_1", pid: 4242, started_at: "2026-12-22T00:00:00Z" }),
    { kind: "connected", sessionId: "pty_1", pid: 4242, startedAt: "2026-12-22T00:00:00Z" },
  );
  // First create: no expected id, the issued id becomes the identity.
  assert.equal(decideAttachMessage(null, { type: "session_attached", session_id: "pty_new" }).kind, "connected");
  // A different id is a mismatch, never a silent substitution.
  assert.deepEqual(
    decideAttachMessage("pty_1", { type: "session_attached", session_id: "pty_other" }),
    { kind: "mismatch", expected: "pty_1", received: "pty_other" },
  );
  assert.equal(decideAttachMessage("pty_1", { type: "output" }).kind, "ignore");
});

test("daemon restart is a closed session with a new-shell offer, not a reconnect", () => {
  const decision = decideAttachMessage("pty_gone", {
    type: "error", code: "pty_session_not_found", session_id: "pty_gone",
    message: "Terminal session is gone. Start a new shell to continue.",
  });
  assert.equal(decision.kind, "daemon_restarted");
});

test("hosted reconnect body carries session and record identity", () => {
  const body = hostedTerminalConnectBody({
    lane: "remote", clientId: "term_ui_1", ptySlot: 2, cols: 120, rows: 40,
    connectionId: "conn_vm", shell: "/bin/bash", runtimeSessionId: "pty_abc", terminalSessionRecordId: "term_row1",
  });
  assert.equal(body.session_id, "pty_abc");
  assert.equal(body.terminal_session_id, "term_row1");
  assert.equal(body.connection_id, "conn_vm");
  assert.equal(body.shell, "/bin/bash");
  const fresh = hostedTerminalConnectBody({ lane: "local", clientId: "x", ptySlot: 0, cols: 80, rows: 24, connectionId: "runtime-auto" });
  assert.equal("session_id" in fresh, false);
  assert.equal("connection_id" in fresh, false);
});

test("close kills through the owning backend; detach produces no close", () => {
  assert.deepEqual(
    terminalCloseRequest({ lane: "remote", runtimeTransport: "hosted", runtimeSessionId: "pty_1", terminalSessionRecordId: "term_1", hostedWeb: true, usesHostedTransport: true }),
    { kind: "hosted_record", url: "/api/agent/terminal/sessions/term_1", method: "DELETE" },
  );
  assert.deepEqual(
    terminalCloseRequest({ lane: "remote", runtimeTransport: "hosted", runtimeSessionId: "pty_1", hostedWeb: true, usesHostedTransport: true }),
    { kind: "hosted_daemon", url: "/api/agent/terminal/sessions/pty_1", method: "DELETE" },
  );
  assert.deepEqual(
    terminalCloseRequest({ lane: "local", runtimeTransport: "native", runtimeSessionId: "pty_2", hostedWeb: false, usesHostedTransport: false }),
    { kind: "native_daemon", path: "/v1/pty/sessions/pty_2", method: "DELETE", recordUrl: undefined },
  );
  // Native close also settles the durable row when one was recorded.
  assert.deepEqual(
    terminalCloseRequest({ lane: "local", runtimeTransport: "native", runtimeSessionId: "pty_2", terminalSessionRecordId: "term_9", hostedWeb: false, usesHostedTransport: false }),
    { kind: "native_daemon", path: "/v1/pty/sessions/pty_2", method: "DELETE", recordUrl: "/api/agent/terminal/sessions/term_9" },
  );
  assert.deepEqual(
    terminalCloseRequest({ lane: "local", hostedWeb: false, usesHostedTransport: false }),
    { kind: "none" },
  );
});

test("ExecOS fallback timeout is degraded and truthful, never connected", () => {
  const patch = attachFallbackPatch("Remote runtime");
  assert.equal(patch.state, "degraded");
  assert.match(patch.runtimeLabel, /attach unconfirmed/);
  assert.match(patch.error, /attach_unconfirmed/);
});

test("session_attached is consumed in every delivery shape, never printed", () => {
  const frame = JSON.stringify({ type: "session_attached", session_id: "pty_1", cwd: "/home/sam", pid: 42 });
  // Plain text frame (the shape that already worked).
  assert.deepEqual(new TerminalFrameDecoder().push(frame),
    { controls: [JSON.parse(frame)], output: null });
  // Binary frame: a relay re-encoding JSON as bytes must not leak either.
  const binary = new TerminalFrameDecoder().push(new TextEncoder().encode(frame));
  assert.equal(binary.controls[0]?.session_id, "pty_1");
  assert.equal(binary.output, null);
  // Glued to the first shell output, with and without a separator.
  assert.equal(new TerminalFrameDecoder().push(`${frame}\r\nsam@host $ `).output, "sam@host $ ");
  assert.equal(new TerminalFrameDecoder().push(`${frame}sam@host $ `).output, "sam@host $ ");
  // Leading whitespace and back-to-back control frames.
  const pair = new TerminalFrameDecoder().push(`  ${frame}\n${JSON.stringify({ type: "heartbeat" })}ready`);
  assert.deepEqual(pair.controls.map((c) => c.type), ["session_attached", "heartbeat"]);
  assert.equal(pair.output, "ready");
  // Split across socket frames: held, then completed, never half-printed.
  const split = new TerminalFrameDecoder();
  assert.deepEqual(split.push(frame.slice(0, 20)), { controls: [], output: null });
  const completed = split.push(`${frame.slice(20)}$ `);
  assert.equal(completed.controls[0]?.session_id, "pty_1");
  assert.equal(completed.output, "$ ");
  // An id-less session_attached proves nothing but is still consumed.
  const idless = new TerminalFrameDecoder().push(JSON.stringify({ type: "session_attached" }));
  assert.equal(idless.output, null);
  assert.equal(decideAttachMessage("pty_1", idless.controls[0]!).kind, "ignore");
});

test("shell output that merely looks like JSON is preserved exactly", () => {
  const printed = '{"type":"output","data":"hi"}\r\n{"not":"control"}\r\n$ ';
  assert.deepEqual(new TerminalFrameDecoder().push(printed), { controls: [], output: printed });
  assert.deepEqual(new TerminalFrameDecoder().push("{ not json"), { controls: [], output: "{ not json" });
  // Untouched binary output keeps its bytes.
  const bytes = new Uint8Array([0x1b, 0x5b, 0x32, 0x4a, 0xff, 0xfe]);
  assert.deepEqual(new TerminalFrameDecoder().push(bytes).output, bytes);
  // A partial control-looking prefix that turns out to be output is flushed whole.
  const partial = new TerminalFrameDecoder();
  partial.push('{"type":"sess');
  assert.equal(partial.push('ion notes"}\n').output, '{"type":"session notes"}\n');
});

test("terminal header routes by where the shell runs, not the picked lane", () => {
  // Native daemon is local whatever the stale lane says.
  assert.equal(terminalHeaderRoute({ lane: "remote", runtimeTransport: "native" }).kind, "local");
  // A "local" lane opened over hosted transport with no local evidence is remote.
  assert.equal(terminalHeaderRoute({ lane: "local", runtimeTransport: "hosted" }).kind, "remote");
  // Sandbox on this computer stays local; Cloudflare sandbox is remote.
  assert.equal(terminalHeaderRoute({ lane: "sandbox", runtimeTransport: "hosted", executionLocation: "local", runtimeProviderId: "docker_engine" }).kind, "local");
  assert.equal(terminalHeaderRoute({ lane: "local", runtimeTransport: "hosted", runtimeProviderId: "cloudflare_sandbox" }).kind, "remote");
  assert.equal(terminalHeaderRoute({ lane: "remote", executionLocation: "remote" }).label, "Remote");
  assert.equal(terminalHeaderRoute({ lane: "local" }).kind, "local");
});

test("native record body names surface and daemon id; runtime-auto resolves server-side", () => {
  const body = terminalRecordBody({
    surface: "desktop", daemonSessionId: "pty_b710abc", clientId: "term_local_1",
    ptySlot: 0, cols: 120, rows: 40, connectionId: "runtime-auto", cwd: "/home/sam", shell: "zsh",
  });
  assert.equal(body.surface, "desktop");
  assert.equal(body.daemon_session_id, "pty_b710abc");
  assert.equal("connection_id" in body, false);
  const explicit = terminalRecordBody({
    surface: "web", daemonSessionId: "pty_x", clientId: "c", ptySlot: 1, cols: 80, rows: 24, connectionId: "conn_live",
  });
  assert.equal(explicit.connection_id, "conn_live");
  assert.equal(hostedTerminalConnectBody({ lane: "remote", surface: "desktop", clientId: "c", ptySlot: 0, cols: 80, rows: 24 }).surface, "desktop");
});

test("agentsamd frames with sorted keys are consumed, shell JSON is kept", () => {
  // Go marshals maps with sorted keys, so `type` is last.
  const frame = '{"created_at":"2026-12-27T00:16:03Z","cwd":"/home/sam","exit_code":null,"pid":42,"session_id":"pty_1","shell":"/bin/zsh","state":"running","type":"session_attached"}';
  const attached = new TerminalFrameDecoder().push(frame + "$ ");
  assert.deepEqual(attached.controls.map((c) => c.type), ["session_attached"]);
  assert.equal(attached.output, "$ ");
  for (const other of ['{"exit_code":0,"session_id":"pty_1","type":"exit"}', '{"code":"pty_session_closed","message":"closed","type":"error"}']) {
    assert.equal(new TerminalFrameDecoder().push(other).controls.length, 1);
  }
  const printed = '{"name":"x","type":"error"}';
  assert.equal(new TerminalFrameDecoder().push(printed).output, printed);
});

test("terminal selection follows the active application and never borrows another project", () => {
  const projects = [{ id: "chat", kind: "filesystem", workspaceRoot: "/chat" }, { id: "code", kind: "filesystem", workspaceRoot: "/code" }];
  const state = { projects, activeApplication: "code", activeCodeProjectId: "code", activeProjectId: "chat" };
  assert.equal(selectTerminalProject(state)?.id, "code");
  assert.equal(selectTerminalProject({ ...state, activeApplication: "agentsam" })?.id, "chat");
  assert.equal(selectTerminalProject({ ...state, activeCodeProjectId: null }), null);
  assert.equal(selectTerminalProject({ ...state, activeCodeProjectId: "missing" }), null);
  assert.deepEqual(terminalWorkspaceStart(selectTerminalProject(state)), { cwd: "/code", cwdMode: "project" });
  assert.deepEqual(terminalWorkspaceStart(null), { cwd: undefined, cwdMode: "machine" });
  assert.deepEqual(terminalWorkspaceStart(selectTerminalProject(state), "/explicit"), { cwd: "/explicit", cwdMode: "project" });
  assert.deepEqual(terminalWorkspaceStart({ kind: "scratch", workspaceRoot: "/fake" }), { cwd: undefined, cwdMode: "machine" });
});

test("terminal mismatch distinguishes another environment and sibling folder without changing the shell", () => {
  const local = { lane: "local", runtimeTransport: "native" as const };
  assert.equal(terminalWorkspaceMismatch({ ...local, cwd: "/code/src" }, "/code/"), null);
  assert.equal(terminalWorkspaceMismatch({ ...local, cwd: "/code-other" }, "/code"), "folder");
  assert.equal(terminalWorkspaceMismatch({ ...local, cwd: "/code" }, "/code"), null);
  assert.equal(terminalWorkspaceMismatch(local, "/code"), null);
  assert.equal(terminalWorkspaceMismatch({ lane: "remote", cwd: "/code" }, "/code"), "environment");
  assert.equal(terminalWorkspaceMismatch({ ...local, isolationMode: "container", cwd: "/code" }, "/code"), "environment");
});

test("explicit shell requests require runtime evidence, not a silent default", () => {
  assert.equal(terminalShellMatches("nu", "/opt/homebrew/bin/nu"), true);
  assert.equal(terminalShellMatches("/opt/homebrew/bin/fish", "/opt/homebrew/bin/fish"), true);
  assert.equal(terminalShellMatches("/opt/homebrew/bin/nu", "/bin/zsh"), false);
  assert.equal(terminalShellMatches("fish", undefined), false);
  assert.equal(terminalShellMatches(undefined, "/bin/zsh"), true);
});
