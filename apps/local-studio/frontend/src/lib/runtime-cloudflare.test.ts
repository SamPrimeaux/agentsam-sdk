import assert from "node:assert/strict";
import test from "node:test";
import {
  containerStateLabel,
  formatBytes,
  formatCount,
  formatMicroseconds,
  invocationStatusLabel,
  invocationTypeLabel,
} from "./runtime-cloudflare.ts";

test("microsecond durations render in dashboard units", () => {
  assert.equal(formatMicroseconds(953), "1 ms");
  assert.equal(formatMicroseconds(74_000_000), "1.2 min");
  assert.equal(formatMicroseconds(5_100_000_000), "1.4 h");
  assert.equal(formatMicroseconds(null), "—");
});

test("bytes and counts are plain and readable", () => {
  assert.equal(formatBytes(1_581_056), "1.5 MB");
  assert.equal(formatBytes(65_536), "64 KB");
  assert.equal(formatCount(107), "107");
  assert.equal(formatCount(12_345), "12,345");
});

test("invocation labels match the words Sam saw in Cloudflare", () => {
  assert.equal(invocationTypeLabel("http"), "HTTP");
  assert.equal(invocationTypeLabel("alarm"), "Alarm");
  assert.equal(invocationStatusLabel("clientDisconnected"), "Client disconnected");
  assert.equal(containerStateLabel("running"), "Running");
  assert.equal(containerStateLabel("stopped"), "Stopped");
});
