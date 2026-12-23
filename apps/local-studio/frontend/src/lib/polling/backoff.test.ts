import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { pollDelayMs, retryAfterMsFromHeader } from "./backoff.ts";

describe("pollDelayMs", () => {
  it("healthy cadence jitters around the base instead of synchronizing tabs", () => {
    assert.equal(pollDelayMs({ baseMs: 30_000, random: () => 0 }), 22_500);
    assert.equal(pollDelayMs({ baseMs: 30_000, random: () => 1 }), 37_500);
    assert.equal(pollDelayMs({ baseMs: 30_000, random: () => 0.5 }), 30_000);
  });

  it("failures back off exponentially with a ceiling", () => {
    const atCeiling = (failures: number) =>
      pollDelayMs({ baseMs: 1_500, failures, maxMs: 30_000, random: () => 1 });
    assert.equal(atCeiling(1), 3_000);
    assert.equal(atCeiling(2), 6_000);
    assert.equal(atCeiling(4), 24_000);
    assert.equal(atCeiling(5), 30_000);
    assert.equal(atCeiling(50), 30_000);
  });

  it("full jitter spreads a recovering herd across the backoff window", () => {
    const delays = new Set(Array.from({ length: 200 }, () =>
      pollDelayMs({ baseMs: 2_000, failures: 4, maxMs: 60_000 })));
    assert.ok(delays.size > 150, `expected spread, saw ${delays.size} distinct delays`);
    for (const delay of delays) assert.ok(delay >= 2_000 && delay <= 32_000);
  });

  it("Retry-After is a floor that jitter never shortens", () => {
    assert.equal(pollDelayMs({ baseMs: 30_000, retryAfterMs: 120_000, random: () => 0 }), 120_000);
    assert.equal(
      pollDelayMs({ baseMs: 400, failures: 3, retryAfterMs: 10_000, random: () => 0 }),
      10_000,
    );
  });
});

describe("retryAfterMsFromHeader", () => {
  it("parses seconds and HTTP-date forms, rejects garbage", () => {
    assert.equal(retryAfterMsFromHeader("2"), 2_000);
    assert.equal(retryAfterMsFromHeader(null), null);
    assert.equal(retryAfterMsFromHeader("soon"), null);
    const future = new Date(Date.now() + 5_000).toUTCString();
    const parsed = retryAfterMsFromHeader(future);
    assert.ok(parsed != null && parsed > 3_000 && parsed <= 5_000);
  });
});
