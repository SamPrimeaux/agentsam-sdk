import test from "node:test";
import assert from "node:assert/strict";
import {
  buildCloudflareRoutingRulePayload,
  classifyCloudflareMx,
  CLOUDFLARE_EMAIL_READ_SCOPES,
  CLOUDFLARE_EMAIL_WRITE_SCOPES,
} from "./cloudflare-email-admin.js";

test("Cloudflare MX classification distinguishes active routing, external providers, and no MX", () => {
  assert.deepEqual(classifyCloudflareMx([
    "14 route3.mx.cloudflare.net.",
    "60 route2.mx.cloudflare.net.",
    "90 route1.mx.cloudflare.net.",
  ]), {
    state: "cloudflare",
    records: [
      "14 route3.mx.cloudflare.net",
      "60 route2.mx.cloudflare.net",
      "90 route1.mx.cloudflare.net",
    ],
  });
  assert.equal(classifyCloudflareMx(["10 inbound-smtp.us-east-1.amazonaws.com."]).state, "external");
  assert.equal(classifyCloudflareMx([]).state, "none");
});

test("Cloudflare Email permissions include only the required routing and sending read/write scopes", () => {
  assert.deepEqual(CLOUDFLARE_EMAIL_READ_SCOPES, [
    "zone-settings.read", "email-routing-address.read", "email-routing-rule.read", "email-sending.read",
  ]);
  assert.deepEqual(CLOUDFLARE_EMAIL_WRITE_SCOPES, [
    "zone-settings.write", "email-routing-address.write", "email-routing-rule.write", "email-sending.write",
  ]);
});

test("AgentSam Worker routing rule payload is zone-scoped and API-managed", () => {
  const result = buildCloudflareRoutingRulePayload({
    domain: "inneranimalmedia.com", localPart: "agent-inbox", action: "worker",
  });
  assert.equal(result.address, "agent-inbox@inneranimalmedia.com");
  assert.deepEqual(result.payload, {
    actions: [{ type: "worker", value: ["agentsam-sdk"] }],
    matchers: [{ type: "literal", field: "to", value: "agent-inbox@inneranimalmedia.com" }],
    enabled: true,
    name: "AgentSam · agent-inbox@inneranimalmedia.com",
    source: "api",
  });
});

test("forward and drop rules have the correct Cloudflare action contract", () => {
  assert.deepEqual(buildCloudflareRoutingRulePayload({
    domain: "inneranimalmedia.com", localPart: "support", action: "forward", destination: "help@example.net",
  }).payload.actions, [{ type: "forward", value: ["help@example.net"] }]);
  assert.deepEqual(buildCloudflareRoutingRulePayload({
    domain: "inneranimalmedia.com", localPart: "discard", action: "drop",
  }).payload.actions, [{ type: "drop" }]);
});

test("routing rule builder rejects malformed local parts, external destinations, and arbitrary workers", () => {
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "inneranimalmedia.com", localPart: "a@evil.com", action: "worker" }), /invalid_email_local_part/);
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "inneranimalmedia.com", localPart: "support", action: "forward", destination: "not-an-email" }), /verified_destination_required/);
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "inneranimalmedia.com", localPart: "support", action: "worker", workerName: "other-worker" }), /unsupported_email_worker/);
  assert.throws(() => buildCloudflareRoutingRulePayload({ domain: "not_a_domain", localPart: "support", action: "worker" }), /invalid_email_domain/);
});
