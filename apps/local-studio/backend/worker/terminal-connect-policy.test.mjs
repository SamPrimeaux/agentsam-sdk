import test from "node:test";
import assert from "node:assert/strict";
import { terminalWorkloadPolicyFailure, validateTerminalRuntimeTarget } from "./terminal-connect-policy.js";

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

test("hosted terminal connect fails closed on environment constraints without enforcement", () => {
  for (const body of [
    {kind:"sandbox", connection_id:"conn_sandbox",environment_id:"unbound"},
    {kind:"remote",network_policy:{mode:"deny"}},
    {kind:"local",input:{vault_grants:["secret_ref"]}},
  ]) {
    assert.equal(validateTerminalRuntimeTarget(body)?.status,422);
    assert.equal(validateTerminalRuntimeTarget(body)?.error,"runtime_environment_constraints_unsupported");
  }
});

test("direct and hosted terminal workload policy share the account terminal kill switch", async () => {
  const db = terminal_enabled => ({
    prepare: sql => {
      assert.match(sql,/agentsam_account_policy/);
      return {bind: owner => { assert.equal(owner,"acct_owner"); return {first: async()=>({terminal_enabled})}; }};
    },
  });
  assert.equal(await terminalWorkloadPolicyFailure(db(1),"acct_owner"),null);
  assert.equal((await terminalWorkloadPolicyFailure(db(0),"acct_owner")).status,403);
  assert.equal((await terminalWorkloadPolicyFailure(null,"acct_owner")).status,503);
});
