import test from "node:test";
import assert from "node:assert/strict";
import { pluginHealthFeedback } from "../src/frontend/plugin-health-feedback.ts";

test("discovery-only success is not failed execution or healthy", () => {
  assert.deepEqual(pluginHealthFeedback({status: "unknown", toolCount: 15, discoveryVerified: true, executionVerified: false}), {
    message: "Connection verified · 15 tools discovered. Execution not yet verified.", tone: "neutral",
  });
});
test("unverified, degraded and failed health are never green notices", () => {
  assert.equal(pluginHealthFeedback({status: "unknown", toolCount: null}).tone, "warning");
  assert.equal(pluginHealthFeedback({status: "degraded", toolCount: 3, expectedToolCount: 15, missingScopes: ["foo"]}).tone, "warning");
  const denied = pluginHealthFeedback({status: "unavailable", toolCount: null, errorCode: "expired_token"});
  assert.equal(denied.tone, "error");
  assert.match(denied.message, /expired_token.*retry/);
});
test("healthy evidence doesn't invent a missing tool count", () => {
  assert.deepEqual(pluginHealthFeedback({status: "healthy", toolCount: 4}), {message: "Healthy · 4 tools", tone: "success"});
  assert.match(pluginHealthFeedback({status: "healthy", toolCount: null}).message, /unavailable/);
});
