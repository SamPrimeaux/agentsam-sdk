import test from "node:test";
import assert from "node:assert/strict";
import {
  attachFallbackPatch,
  decideAttachMessage,
  hostedTerminalConnectBody,
  terminalCloseRequest,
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
    connectionId: "conn_vm", runtimeSessionId: "pty_abc", terminalSessionRecordId: "term_row1",
  });
  assert.equal(body.session_id, "pty_abc");
  assert.equal(body.terminal_session_id, "term_row1");
  assert.equal(body.connection_id, "conn_vm");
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
    { kind: "native_daemon", path: "/v1/pty/sessions/pty_2", method: "DELETE" },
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
