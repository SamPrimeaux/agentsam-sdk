import assert from "node:assert/strict";
import test from "node:test";
import { selectMetricsRead, startMetricsRead, sameMetricsScope } from "../src/ui/metrics-read.ts";

test("missing initial metrics are pending and not measurements", () => {
  const scope = {client: {}, sourceId: "db-a", range: "24h"};
  const pending = startMetricsRead(null, scope);
  assert.equal(pending.status, "loading");
  assert.equal(pending.data, null);
});
test("same source/range refresh retains last measurement, other scopes never see it", () => {
  const scope = {client: {}, sourceId: "db-a", range: "24h"};
  const data = {queries: 384000};
  const ready = {scope, status: "ready", data};
  assert.deepEqual(startMetricsRead(ready, scope), {scope, status: "loading", data});
  for (const changed of [{...scope, sourceId: "db-b"}, {...scope, range: "7d"}, {...scope, client: {}}]) {
    assert.equal(sameMetricsScope(scope, changed), false);
    assert.equal(selectMetricsRead(ready, changed), null);
    assert.equal(startMetricsRead(ready, changed).data, null);
  }
});
test("failed metrics neither retain an unauthorized result nor invent zero", () => {
  const scope = {client: {}, sourceId: "db-a", range: "24h"};
  const failure = {scope, status: "failed", data: null, error: "denied"};
  assert.equal(selectMetricsRead(failure, scope).data, null);
  assert.deepEqual(startMetricsRead(failure, scope), {scope, status: "loading", data: null});
});
