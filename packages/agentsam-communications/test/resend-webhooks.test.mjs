import test from "node:test";
import assert from "node:assert/strict";
import { verifyResendWebhook, verifyResendWebhookPayload } from "../src/resend-webhooks.js";

async function signatureFor(raw, id, timestamp, secret) {
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const bytes = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${raw}`));
  return Buffer.from(new Uint8Array(bytes)).toString("base64");
}

function encodedSecret(secret) {
  return `whsec_${Buffer.from(secret).toString("base64")}`;
}

test("Resend/Svix verifier accepts a current valid signature and returns parsed event data", async () => {
  const secret = "account-specific-resend-webhook-secret";
  const raw = JSON.stringify({ type: "email.received", data: { email_id: "re_123" } });
  const id = "msg_123";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signatureFor(raw, id, timestamp, secret);
  const event = await verifyResendWebhookPayload(raw, new Headers({
    "svix-id": id,
    "svix-timestamp": timestamp,
    "svix-signature": `v1,${signature}`,
  }), encodedSecret(secret));
  assert.deepEqual(event, { type: "email.received", data: { email_id: "re_123" } });
});

test("Resend/Svix verifier rejects a modified payload", async () => {
  const secret = "account-specific-resend-webhook-secret";
  const raw = JSON.stringify({ type: "email.received", data: { email_id: "re_123" } });
  const id = "msg_123";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signatureFor(raw, id, timestamp, secret);
  await assert.rejects(
    verifyResendWebhookPayload(raw + " ", new Headers({
      "svix-id": id,
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    }), encodedSecret(secret)),
    error => error?.code === "resend_webhook_signature_invalid",
  );
});

test("Resend/Svix verifier enforces the replay window", async () => {
  await assert.rejects(
    verifyResendWebhookPayload("{}", new Headers({
      "svix-id": "msg_old",
      "svix-timestamp": "1",
      "svix-signature": "v1,unused",
    }), encodedSecret("account-specific-resend-webhook-secret"), { now: () => 1_000_000 }),
    error => error?.code === "resend_webhook_timestamp_expired",
  );
});

test("Request verifier reads the raw body and uses the shared signature contract", async () => {
  const secret = "account-specific-resend-webhook-secret";
  const raw = JSON.stringify({ type: "email.delivered", data: { email_id: "re_456" } });
  const id = "msg_456";
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signatureFor(raw, id, timestamp, secret);
  const request = new Request("https://example.test/webhook", {
    method: "POST",
    headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` },
    body: raw,
  });
  const event = await verifyResendWebhook(request, encodedSecret(secret));
  assert.equal(event.type, "email.delivered");
});
