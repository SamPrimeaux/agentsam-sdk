import test from "node:test";
import assert from "node:assert/strict";
import {
  createCloudflareEmailPreviewState,
  filterCloudflareEmailPreviewActivity,
  cloudflareEmailPreviewSendingRecords,
} from "./cloudflare-email-preview.ts";

test("local Email Routing preview seeds a connected demo account with domains and activity", () => {
  const state = createCloudflareEmailPreviewState();
  assert.equal(state.overview.connection.status, "connected");
  assert.equal(state.overview.connection.accountLabel, "InnerAnimalMedia");
  assert.ok(state.overview.connection.capabilities?.includes("cloudflare.email.routing.activity"));
  assert.ok(state.overview.domains.length >= 5);

  const primary = state.overview.domains.find(domain => domain.domain === "inneranimalmedia.com");
  if (!primary) throw new Error("preview primary domain missing");
  const detail = state.details[primary.zoneId];
  assert.equal(detail.routing.status, "ready");
  assert.equal(detail.rules.length, 11);
  assert.equal(detail.destinations.filter(item => item.verified).length, 3);
  assert.equal(state.activity[primary.zoneId].length, 6);
});

test("local Email Routing preview filters activity ranges and provides sending DNS examples", () => {
  const state = createCloudflareEmailPreviewState();
  const primary = state.overview.domains.find(domain => domain.domain === "inneranimalmedia.com");
  if (!primary) throw new Error("preview primary domain missing");
  const events = state.activity[primary.zoneId];
  assert.equal(filterCloudflareEmailPreviewActivity(events, "24h").length, 6);
  assert.equal(filterCloudflareEmailPreviewActivity(events, "30m").length, 0);

  const sending = cloudflareEmailPreviewSendingRecords(primary.domain);
  assert.equal(sending.records.length, 3);
  assert.deepEqual(sending.errors, []);
});
