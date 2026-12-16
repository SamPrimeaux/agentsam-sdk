import test from "node:test";
import assert from "node:assert/strict";
import {
  handleResendInboundWebhook,
  handleResendOutboundWebhook,
  handleResendWebhookLegacy,
} from "./resend.js";

test("legacy CMS Resend endpoints forward raw signed requests to the canonical AgentSam Worker", async () => {
  const raw = JSON.stringify({ type: "email.received", data: { email_id: "re_1", to: ["inbox@example.net"] } });
  const request = new Request("https://company.example/api/webhooks/resend/inbound", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "svix-id": "msg_test",
      "svix-timestamp": "1234567890",
      "svix-signature": "v1,original-signature",
    },
    body: raw,
  });
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url: String(url), init });
    return new Response(JSON.stringify({ ok: true, queued: true }), { status: 202 });
  };
  const env = { AGENTSAM_PUBLIC_URL: "https://agentsam.example" };
  const inbound = await handleResendInboundWebhook(request.clone(), env, { fetchImpl });
  const outbound = await handleResendOutboundWebhook(request.clone(), env, { fetchImpl });
  const legacy = await handleResendWebhookLegacy(request.clone(), env, { fetchImpl });
  assert.deepEqual([inbound.status, outbound.status, legacy.status], [202, 202, 202]);
  assert.deepEqual(seen.map(item => item.url), [
    "https://agentsam.example/api/webhooks/resend/inbound",
    "https://agentsam.example/api/webhooks/resend/outbound",
    "https://agentsam.example/api/webhooks/resend/outbound",
  ]);
  for (const item of seen) {
    assert.equal(new TextDecoder().decode(item.init.body), raw);
    assert.equal(item.init.headers.get("svix-id"), "msg_test");
    assert.equal(item.init.headers.get("svix-signature"), "v1,original-signature");
  }
});
