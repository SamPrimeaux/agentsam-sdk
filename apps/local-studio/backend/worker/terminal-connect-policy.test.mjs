import test from "node:test";
import assert from "node:assert/strict";
import { validateTerminalRuntimeTarget } from "./terminal-connect-policy.js";

test("sandbox lane requires an explicit provider or registered connection", () => {
  assert.equal(validateTerminalRuntimeTarget({ kind: "sandbox", connection_id: "runtime-auto" })?.error, "sandbox_provider_required");
  assert.equal(validateTerminalRuntimeTarget({ kind: "sandbox", connection_id: "conn_cf_sandbox" }), null);
  assert.equal(validateTerminalRuntimeTarget({ kind: "sandbox", runtime_provider_id: "cloudflare_sandbox", isolation_mode: "sandbox", execution_location: "remote" }), null);
});

test("local machine execution does not silently become Docker", () => {
  assert.equal(validateTerminalRuntimeTarget({ kind: "local", runtime_provider_id: "docker_engine", connection_id: "runtime-auto" })?.error, "docker_connection_required");
  assert.equal(validateTerminalRuntimeTarget({ kind: "local", runtime_provider_id: "docker_engine", connection_id: "conn_docker_local", execution_location: "local", isolation_mode: "container" }), null);
  assert.equal(validateTerminalRuntimeTarget({ kind: "local", runtime_provider_id: "agentsamd", execution_location: "local", isolation_mode: "none" }), null);
});

test("provider isolation and location cannot contradict the selected runtime", () => {
  assert.equal(validateTerminalRuntimeTarget({ kind: "sandbox", runtime_provider_id: "cloudflare_container", isolation_mode: "sandbox", execution_location: "remote" })?.error, "runtime_isolation_mismatch");
  assert.equal(validateTerminalRuntimeTarget({ kind: "sandbox", runtime_provider_id: "cloudflare_sandbox", isolation_mode: "sandbox", execution_location: "local" })?.error, "runtime_location_mismatch");
  assert.equal(validateTerminalRuntimeTarget({ kind: "remote", runtime_provider_id: "google_cloud", execution_location: "remote" }), null);
});

test("reconnect session identity is carried and validated", () => {
  assert.equal(validateTerminalRuntimeTarget({ kind: "local", session_id: "pty_abc123", terminal_session_id: "term_abc123" }), null);
  assert.equal(validateTerminalRuntimeTarget({ kind: "local", session_id: "../escape" })?.error, "invalid_terminal_session_id");
  assert.equal(validateTerminalRuntimeTarget({ kind: "local", terminal_session_id: "x".repeat(200) })?.error, "invalid_terminal_session_id");
});
