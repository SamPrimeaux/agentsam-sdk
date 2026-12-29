import assert from "node:assert/strict";
import test from "node:test";
import { approvalAction, browserPasskeyError, changeReason, fetchWithPasskey, needsDeviceKeySetup, passkeyActionFromSyncError, securityErrorCode, securityResponseError } from "./passkey-flow.ts";

const init = { method: "POST", credentials: "same-origin" as const, headers: { "content-type": "application/json" } };
const path = "/api/agent-control/v1/approvals/test/decision";

test("browser cancellation and wrapped timeout are actionable, not raw browser messages", () => {
  const raw = new DOMException("The operation either timed out or was not allowed. https://www.w3.org/TR/webauthn-2/", "NotAllowedError");
  for (const error of [raw, Object.assign(new Error("library wrapper"), { cause: raw })]) {
    const message = browserPasskeyError(error).message;
    assert.match(message, /cancelled, timed out/);
    assert.match(message, /Try again/);
    assert.match(message, /Apple, Google/);
    assert.doesNotMatch(message, /https:\/\//);
  }
  assert.match(browserPasskeyError(new DOMException("", "SecurityError")).message, /signed-in address/);
});

test("recover from approval-specific API errors and distinguish missing desktop key", async () => {
  const cases = [
    ["approval_expired", /submit a new request/],
    ["approval_not_pending", /Refresh approvals/],
    ["passkey_challenge_used", /Try again/],
    ["passkey_not_registered", /AgentSam.app/],
    ["device_key_not_enrolled", /no AgentSam approval key/],
    ["local_device_key_missing", /local approval key/],
  ] as const;
  for (const [code, message] of cases) {
    const response = Response.json({ error: { code } }, { status: 409 });
    const error = await securityResponseError(response, "Unknown error");
    assert.match(error.message, message);
    assert.equal(needsDeviceKeySetup(error.message), code === "device_key_not_enrolled" || code === "local_device_key_missing");
  }
  assert.equal(securityErrorCode({ error: "passkey_required" }), "passkey_required");
  assert.match((await securityResponseError(new Response("", { status: 401 }), "error")).message, /Sign in again/);
});

test("cancelled approval sends no assertion; explicit retry obtains fresh proof; denial never prompts", async () => {
  const saved = globalThis.fetch;
  const sent: Array<Record<string, unknown>> = [];
  let prompts = 0;
  globalThis.fetch = async (_url, request) => {
    const body = JSON.parse(String(request?.body));
    sent.push(body);
    if (body.decision === "denied") return Response.json({ status: "denied" });
    if (!body.passkey) return Response.json({ error: { code: "passkey_required" } }, { status: 409 });
    return Response.json({ status: "approved" });
  };
  try {
    const prove = async () => {
      if (++prompts === 1) throw browserPasskeyError(new DOMException("", "NotAllowedError"));
      return { id: "registered", challenge: "fresh-challenge" };
    };
    await assert.rejects(fetchWithPasskey(path, init, { decision: "approved" }, prove), /Try again/);
    assert.deepEqual(sent, [{ decision: "approved" }]);
    assert.equal((await fetchWithPasskey(path, init, { decision: "approved" }, prove)).status, 200);
    assert.deepEqual(sent.slice(1), [
      { decision: "approved" },
      { decision: "approved", passkey: { id: "registered", challenge: "fresh-challenge" } },
    ]);
    assert.equal((await fetchWithPasskey(path, init, { decision: "denied" }, prove)).status, 200);
    assert.deepEqual(sent.at(-1), { decision: "denied" });
    assert.equal(prompts, 2);
  } finally { globalThis.fetch = saved; }
});

test("unrelated conflict or expired action is never treated as a new step-up prompt", async () => {
  const saved = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ error: "approval_expired" }, { status: 409 });
  try {
    const response = await fetchWithPasskey(path, init, { decision: "approved" }, async () => {
      assert.fail("expired action must not trigger a new ceremony");
    });
    assert.equal(response.status, 409);
  } finally { globalThis.fetch = saved; }
});

test("approval labels reflect browser passkeys and native Touch ID without pretending either is interchangeable", () => {
  const web = { passkeys: [{ kind: "webauthn" as const }], level: "high" as const };
  const mac = { passkeys: [{ kind: "device" as const }], level: "high" as const };
  assert.equal(approvalAction(false, web, "high"), "passkey");
  assert.equal(approvalAction(true, web, "high"), "setup");
  assert.equal(approvalAction(false, mac, "high"), "desktop");
  assert.equal(approvalAction(true, mac, "high"), "touch-id");
  assert.equal(approvalAction(false, mac, "low"), "approve");
  assert.equal(approvalAction(false, { ...mac, level: "all" }, "low"), "desktop");
  assert.equal(approvalAction(false, null, "high"), "approve"); // server still decides
});

test("a saved-key change is confirmed for the action the server names", async () => {
  const original = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (_url: string, request: RequestInit) => {
    sent.push(String(request.body));
    return sent.length === 1
      ? Response.json({ ok: false, error: "passkey_required", action: "vault:delete:usec_1" }, { status: 409 })
      : Response.json({ ok: true });
  }) as typeof fetch;
  try {
    const asked: Array<string | undefined> = [];
    const response = await fetchWithPasskey("/api/vault/secrets/usec_1", { method: "DELETE" }, {},
      async action => { asked.push(action); return "proof"; });
    assert.equal(response.ok, true);
    assert.deepEqual(asked, ["vault:delete:usec_1"]);
    assert.deepEqual(sent, ["{}", '{"passkey":"proof"}']);
  } finally { globalThis.fetch = original; }
  assert.equal(changeReason("vault:delete:usec_1"), "delete a saved key");
  assert.equal(changeReason("policy:auto"), "change your security settings");
});

test("a native key sync only confirms when the account asked for it", () => {
  assert.equal(passkeyActionFromSyncError("vault_sync_service_error:409:passkey_required:vault:reveal:usec_1"), "vault:reveal:usec_1");
  assert.equal(passkeyActionFromSyncError("vault_sync_service_error:401:unauthorized"), null);
  assert.equal(passkeyActionFromSyncError(new Error("vault_sync_service_error:409:passkey_required")), null);
});
