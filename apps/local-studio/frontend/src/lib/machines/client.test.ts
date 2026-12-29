import test from "node:test";
import assert from "node:assert/strict";
import { MachineProbeError, machineProbeMessage, verifyMachineRuntime, runMachineAction, issueControllerPairing, redeemControllerPairing } from "./client.ts";

function stubFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  const original = globalThis.fetch;
  globalThis.fetch = ((url: string, init: RequestInit) => handler(url, init)) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test("verifyMachineRuntime probes runtime.verify and requires execution evidence", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const restore = stubFetch(async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json({
      ok: true,
      result: { connection_id: "conn_mac", runtime_adapter: "agentsamd", checked_at: 123, execution: { ok: true } },
    });
  });
  try {
    assert.deepEqual(await verifyMachineRuntime("conn_mac", "local"), { connectionId: "conn_mac", checkedAt: 123, report: { connection_id: "conn_mac", runtime_adapter: "agentsamd", checked_at: 123, execution: { ok: true } }, analytics: undefined });
  } finally { restore(); }
  assert.deepEqual(calls, [{
    url: "/api/work/ide/runtime/operation",
    body: { lane: "local", connection_id: "conn_mac", operation: "runtime.verify", input: {} },
  }]);
});

test("verifyMachineRuntime rejects a transport success without execution evidence", async () => {
  const restore = stubFetch(async () => Response.json({
    ok: true, result: { connection_id: "conn_mac", execution: { ok: false } },
  }));
  try {
    await assert.rejects(() => verifyMachineRuntime("conn_mac", "local"), (error: unknown) => {
      assert.ok(error instanceof MachineProbeError);
      assert.equal(error.reason, "daemon_error");
      assert.equal(error.retryable, true);
      return true;
    });
  } finally { restore(); }
});

test("typed error envelope maps to plain English with retryable and remediation intact", async () => {
  const restore = stubFetch(async () => Response.json({
    ok: false,
    error: {
      code: "transport_error", reason: "endpoint_unreachable", retryable: true,
      remediation: "check_device_online", connection_id: "conn_mac", checked_at: 456,
    },
  }, { status: 502 }));
  try {
    await assert.rejects(() => verifyMachineRuntime("conn_mac", "local"), (error: unknown) => {
      assert.ok(error instanceof MachineProbeError);
      assert.equal(error.code, "transport_error");
      assert.equal(error.reason, "endpoint_unreachable");
      assert.equal(error.retryable, true);
      assert.equal(error.remediation, "check_device_online");
      assert.equal(error.connectionId, "conn_mac");
      assert.equal(error.checkedAt, 456);
      assert.equal(error.status, 502);
      assert.match(error.message, /could not reach the device/);
      assert.doesNotMatch(error.message, /That didn't work/);
      return true;
    });
  } finally { restore(); }
  assert.match(machineProbeMessage("device_credential_invalid"), /rejected the credential/);
  assert.match(machineProbeMessage("session_expired"), /sign-in expired/);
});


test("machine actions preserve the exact pending approval for resume", async () => {
  const bodies: unknown[] = [];
  const restore = stubFetch(async (_url, init) => {
    bodies.push(JSON.parse(String(init.body)));
    if (bodies.length === 1) return Response.json({ ok: false, error: "approval_required", approval_id: "appr_original" }, { status: 400 });
    if (bodies.length === 2) return Response.json({ ok: true });
    return Response.json({ ok: false, error: "approval_expired" }, { status: 400 });
  });
  try {
    assert.deepEqual(await runMachineAction("conn_mac", "mute"), { status: "approval_required", approvalId: "appr_original" });
    assert.deepEqual(await runMachineAction("conn_mac", "mute", "appr_original"), { status: "completed" });
    assert.deepEqual(await runMachineAction("conn_mac", "mute", "appr_original"), { status: "approval_closed", error: "approval_expired" });
    assert.deepEqual(bodies[1], { connection_id: "conn_mac", action: "mute", approval_id: "appr_original" });
  } finally { restore(); }
});
test("controller linking sends only the selected connection or entered code", async () => {
  const calls: unknown[] = [];
  const target = { accountId: "acct_a", instanceId: "host_a", connectionId: "conn_a", name: "Mac" };
  const restore = stubFetch(async (url, init) => {
    calls.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json(url.endsWith("/issue") ? { ...target, code: "00001234", expiresAt: 500 } : target);
  });
  try {
    assert.equal((await issueControllerPairing("conn_a")).code, "00001234");
    assert.deepEqual(await redeemControllerPairing("0000-1234"), target);
    assert.deepEqual(calls, [
      { url: "/api/machines/controller/issue", body: { connectionId: "conn_a" } },
      { url: "/api/machines/controller/redeem", body: { code: "0000-1234" } },
    ]);
  } finally { restore(); }
});
