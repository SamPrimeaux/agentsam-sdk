import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createBlankWorkflow, simulateWorkflow, slugifyWorkflowKey, validateLocalWorkflow } from "../src/runtime.mjs";

const loadFixture = async (name) => JSON.parse(await readFile(new URL(`../workspaces/${name}.json`, import.meta.url), "utf8"));

test("starter workflow fixtures pass the shared activation structure checks", async () => {
  for (const name of ["content-launch-plan", "request-triage"]) {
    const graph = await loadFixture(name);
    const result = validateLocalWorkflow(graph, { forActivation: true });
    assert.equal(result.ok, true, `${name}: ${result.issues.map((issue) => issue.message).join("; ")}`);
  }
});

test("local graph dry-run traces reachable steps without claiming execution", async () => {
  const graph = await loadFixture("content-launch-plan");
  const result = simulateWorkflow(graph, { brief: "A test brief" });
  assert.equal(result.summary.status, "completed");
  assert.equal(result.summary.triggerKind, "local_simulation");
  assert.deepEqual(result.trace.map((step) => step.nodeKey), ["extract-brief", "draft-plan", "return-plan"]);
  assert.equal(result.steps.length, 3);
  assert.ok(result.steps.every((step) => step.metadata.sideEffects === false));
  assert.match(result.note, /No agent, capability, tool, provider/);
});

test("invalid graphs cannot be dry-run", () => {
  const graph = createBlankWorkflow();
  assert.throws(() => simulateWorkflow(graph, {}), /Workflow structure is not ready/);
});

test("new workflows are empty drafts with a safe stable key", () => {
  const graph = createBlankWorkflow();
  assert.equal(graph.lifecycle, "draft");
  assert.equal(graph.nodes.length, 0);
  assert.match(slugifyWorkflowKey(graph.workflowKey), /^[a-z0-9][a-z0-9-]{0,63}$/);
});

test("workflow key slugification is deterministic and path-safe", () => {
  assert.equal(slugifyWorkflowKey("  Content / Launch Plan  "), "content-launch-plan");
  assert.equal(slugifyWorkflowKey("../../etc/passwd"), "etc-passwd");
});
