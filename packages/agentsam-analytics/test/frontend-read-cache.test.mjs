import assert from "node:assert/strict";
import test from "node:test";
import { rememberAnalyticsModel, forgetAnalyticsModel } from "../src/frontend/request.ts";

test("dashboard reads retain only exact view matches", () => {
  const first = new Map();
  const overview = 'host|overview|24h';
  const cached = rememberAnalyticsModel(first, overview, {queries: 384000});
  assert.equal(first.size, 0);
  assert.deepEqual(cached.get(overview), {queries: 384000});
  assert.equal(cached.get('host|overview|7d'), undefined);
  assert.equal(cached.get('other|overview|24h'), undefined);
  assert.equal(cached.get('host|health|24h'), undefined);
});
test("cache bounded, refresh replaces matching value, failures evict it", () => {
  let cache = new Map();
  cache = rememberAnalyticsModel(cache, "overview", {queries: 12}, 2);
  cache = rememberAnalyticsModel(cache, "usage", {queries: 20}, 2);
  cache = rememberAnalyticsModel(cache, "overview", {queries: 99}, 2);
  cache = rememberAnalyticsModel(cache, "health", {rows: 2}, 2);
  assert.deepEqual([...cache.keys()], ["overview", "health"]);
  assert.deepEqual(cache.get("overview"), {queries: 99});
  const evicted = forgetAnalyticsModel(cache, "overview");
  assert.equal(evicted.has("overview"), false);
  assert.equal(evicted.has("health"), true);
});
