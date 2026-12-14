import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const appRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const serverEntry = resolve(appRoot, "bin/agentsam-workflow-lab.mjs");

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((done) => server.close(done));
  return port;
}

async function waitForServer(baseUrl, child) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`Workflow Lab server exited early (${child.exitCode}).`);
    try {
      const response = await fetch(`${baseUrl}/api/workflows`);
      if (response.ok) return;
    } catch {}
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error("Workflow Lab server did not become ready.");
}

test("local API persists editable workflows without mutating bundled samples", async (t) => {
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [serverEntry, "preview", String(port)], { cwd: appRoot, stdio: "ignore" });
  t.after(() => { if (child.exitCode === null) child.kill("SIGTERM"); });
  await waitForServer(baseUrl, child);

  const listed = await (await fetch(`${baseUrl}/api/workflows`)).json();
  assert.ok(listed.workflows.some((entry) => entry.slug === "content-launch-plan" && entry.source === "sample"));

  const suffix = Date.now().toString(36);
  const slug = `api-test-${suffix}`;
  const graph = {
    id: `wf_${suffix}`,
    workflowKey: slug,
    revision: 0,
    scopeType: "account",
    displayName: "API persistence test",
    lifecycle: "draft",
    entryNodeKey: null,
    nodes: [],
    edges: [],
  };
  const createdResponse = await fetch(`${baseUrl}/api/workflows`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(graph),
  });
  assert.equal(createdResponse.status, 201);

  graph.description = "Updated from the API integration test.";
  const savedResponse = await fetch(`${baseUrl}/api/workflows/${slug}`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(graph),
  });
  assert.equal(savedResponse.status, 200);
  const readback = await (await fetch(`${baseUrl}/api/workflows/${slug}`)).json();
  assert.equal(readback.workflow.description, graph.description);
  assert.equal(readback.source, "local");

  const sampleDelete = await fetch(`${baseUrl}/api/workflows/content-launch-plan`, { method: "DELETE" });
  assert.equal(sampleDelete.status, 409);
  const deleted = await fetch(`${baseUrl}/api/workflows/${slug}`, { method: "DELETE" });
  assert.equal(deleted.status, 200);
});
