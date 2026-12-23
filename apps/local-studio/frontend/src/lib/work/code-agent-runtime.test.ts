import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Regression: Code probed the daemon without the selected workspace root,
// so the probe listed the daemon default folder, cwd never matched the
// workspace, and every Code run dead-ended as "not authorized on this
// device" even for a paired, authorized workspace (live 2026-12-22).
test("Code probes the selected workspace root, not the daemon default", () => {
  const source = readFileSync(new URL("./code-agent-runtime.ts", import.meta.url), "utf8");
  assert.match(source, /probeLocalRuntime\(project\.runtimeBaseUrl,project\.workspaceRoot\)/);
  // probeLocalRuntime always reports workspace_id: null; comparing a stored
  // workspaceId against it would fail every authorized workspace.
  assert.doesNotMatch(source, /project\.workspaceId!==live\.workspace_id/);
});
