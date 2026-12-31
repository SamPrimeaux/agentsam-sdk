import assert from "node:assert/strict";
import test from "node:test";
import { runApprovalBoundTool } from "./approval-continuation.ts";
import type { UiToolCall, UiToolResult } from "./ui-tools.ts";

const machine: UiToolCall = { id: "call-1", name: "machine_run", arguments: '{"command":"pwd","cwd":"/tmp","timeout_ms":5000}' };
const connector: UiToolCall = { id: "call-2", name: "connected_tool_execute", arguments: '{"tool_key":"example.write","arguments":{"path":"/somewhere","content":"unchanged"}}' };

function fixture(states: Array<string | Response>, options: { kind?: "machine" | "connected"; controller?: AbortController; waitMs?: number; expiresAt?: number; accountId?: string; id?: string } = {}) {
  const controller = options.controller ?? new AbortController();
  const dispatched: UiToolCall[] = [];
  const checks: string[] = [];
  const waits: number[] = [];
  const kind = options.kind ?? "machine";
  let clock = 100_000;
  let waiting = 0;
  const initial: UiToolResult = { ok: false, error: "approval_required", approval_id: "appr_1", ...(kind === "machine" ? { connection_id: "conn_original" } : {}) };
  const execute = async (call: UiToolCall) => {
    dispatched.push(call);
    return dispatched.length === 1 ? initial : { ok: true, result: "actual receipt" };
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    checks.push(String(input));
    assert.equal(input, "/api/agent-control/v1/approvals/appr_1");
    assert.equal(init?.method, "GET");
    assert.equal(init?.credentials, "same-origin");
    assert.equal(init?.cache, "no-store");
    assert.equal(init?.signal, controller.signal);
    const state = states.shift() ?? "pending";
    return state instanceof Response ? state : Response.json({
      id: options.id ?? "appr_1", accountId: options.accountId ?? "acct_1", status: state,
      expiresAt: options.expiresAt ?? 400_000,
    });
  };
  return {
    dispatched, checks, waits, initial, execute, controller,
    get waiting() { return waiting; },
    config: {
      kind, signal: controller.signal, accountId: "acct_1", fetchImpl, now: () => clock,
      onWaiting: () => { waiting++; },
      wait: async (ms: number) => { waits.push(ms); clock += options.waitMs ?? ms; },
    },
  };
}

test("approval after the original server request window resumes the exact machine operation once, on the same selected target", async () => {
  const f = fixture(["pending", "pending", "approved"], { waitMs: 20_000 });
  const result = await runApprovalBoundTool(machine, f.execute, f.config);
  assert.deepEqual(result, { ok: true, result: "actual receipt" });
  assert.deepEqual(f.dispatched, [machine, { ...machine, arguments: JSON.stringify({ ...JSON.parse(machine.arguments), connection_id: "conn_original", approval_id: "appr_1" }) }]);
  assert.equal(f.waiting, 1);
  assert.equal(f.waits.length, 2);
  assert.equal(f.checks.length, 3);
});

test("connector continuation leaves exact nested arguments, call identity and tool name unchanged", async () => {
  const f = fixture(["approved"], { kind: "connected" });
  await runApprovalBoundTool(connector, f.execute, f.config);
  assert.deepEqual(f.dispatched, [connector, { ...connector, arguments: JSON.stringify({ ...JSON.parse(connector.arguments), approval_id: "appr_1" }) }]);
});

test("denied, cancelled, expired, mismatched or unreadable decisions never dispatch a second call", async () => {
  for (const [state, options, expected] of [
    ["denied", {}, "approval_denied"],
    ["cancelled", {}, "approval_cancelled"],
    ["expired", {}, "approval_expired"],
    ["approved", { expiresAt: 99_999 }, "approval_expired"],
    ["approved", { accountId: "other" }, "approval_request_mismatch"],
    ["approved", { id: "appr_other" }, "approval_request_mismatch"],
    ["other", {}, "approval_invalid_state"],
    [new Response("", { status: 401 }), {}, "approval_status_unavailable"],
    [new Response("not JSON"), {}, "approval_status_unavailable"],
  ] as const) {
    const f = fixture([state], options);
    const result = await runApprovalBoundTool(machine, f.execute, f.config);
    assert.equal(result.error, expected);
    assert.equal(f.dispatched.length, 1);
  }
});

test("abort while waiting prevents even an approved action from being dispatched", async () => {
  const f = fixture(["pending", "approved"]);
  await assert.rejects(runApprovalBoundTool(machine, f.execute, {
    ...f.config, wait: async () => { f.controller.abort(); },
  }), { name: "AbortError" });
  assert.equal(f.dispatched.length, 1);
  assert.equal(f.checks.length, 1);
});

test("receipt is bounded by its expiration; no infinite wait and no blind retry", async () => {
  const f = fixture(["pending", "pending"], { expiresAt: 102_000 });
  const result = await runApprovalBoundTool(machine, f.execute, f.config);
  assert.equal(result.error, "approval_expired");
  assert.equal(f.dispatched.length, 1);
  assert.deepEqual(f.waits, [2000]);
});

test("a network or provider failure after receipt claim is not automatically replayed", async () => {
  const f = fixture(["approved"]);
  const result = await runApprovalBoundTool(machine, async call => {
    const receipt = await f.execute(call);
    return receipt.ok ? { ok: false, error: "machine_unreachable" } : receipt;
  }, f.config);
  assert.equal(result.error, "machine_unreachable");
  assert.equal(f.dispatched.length, 2);
});

test("no approval, untrusted account context, missing host or a conflicting explicit approval ID does not poll", async () => {
  const f = fixture([]);
  const result = await runApprovalBoundTool(machine, async () => ({ ok: false, error: "machine_unreachable" }), f.config);
  assert.equal(result.error, "machine_unreachable");
  const noAccount = await runApprovalBoundTool(machine, f.execute, { ...f.config, accountId: "" });
  assert.equal(noAccount.error, "approval_context_unavailable");
  const missingHost = await runApprovalBoundTool(machine, async () => ({ ok: false, error: "approval_required", approval_id: "appr_1" }), f.config);
  assert.equal(missingHost.error, "approval_context_unavailable");
  const wrong = await runApprovalBoundTool({ ...machine, arguments: '{"command":"pwd","approval_id":"other"}' }, async () => f.initial, f.config);
  assert.equal(wrong.error, "approval_request_mismatch");
  assert.equal(f.checks.length, 0);
});
