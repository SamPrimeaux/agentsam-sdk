import assert from "node:assert/strict";
import test from "node:test";
import { machineToolsForRunMode, trimWireHistory } from "./ui-tools.ts";

test("run mode decides which machine tools are offered", () => {
  assert.equal(machineToolsForRunMode("ask").length, 0);
  assert.equal(machineToolsForRunMode("plan").some(tool => tool.name === "machine_run"), false);
  assert.equal(machineToolsForRunMode("agent").some(tool => tool.name === "machine_run"), true);
});

test("trimming never orphans a tool result and keeps the request", () => {
  const wire: Array<{ role: string; id?: number }> = [{ role: "user" }];
  for (let round = 0; round < 20; round += 1) wire.push({ role: "assistant", id: round }, { role: "tool", id: round }, { role: "tool", id: round });
  const out = trimWireHistory(wire);
  assert.ok(out.length <= 24);
  assert.equal(out[0].role, "user");
  assert.equal(out[1].role, "assistant");
  assert.equal(out.at(-1)?.id, 19);
});


test("shell blocks preserve multiline snippets and do not interpret CLI transcripts", async () => {
  const { shellBlockCommand } = await import("./machine-tools.ts");
  const { execFileSync } = await import("node:child_process");
  const script = "name='Sam'\ncat <<'EOF'\n$literal\nEOF\nprintf '%s\\n' \"$name\"";
  const command = shellBlockCommand("bash", script);
  assert.ok(command);
  assert.equal(execFileSync("sh", ["-c", command], { encoding: "utf8" }), "$literal\nSam\n");
  assert.equal(shellBlockCommand("console", "$ ls"), null);
  assert.equal(shellBlockCommand("cli", "ls"), null);
  assert.equal(shellBlockCommand("bash", ""), null);
});

test("cloud repository attachment transfer only offers explicit machine selection, not general local writes", () => {
  assert.deepEqual(machineToolsForRunMode("agent", true).map(tool=>tool.name), ["machine_attachment_materialize", "machine_list"]);
  assert.deepEqual(machineToolsForRunMode("plan", true).map(tool=>tool.name), ["machine_list"]);
  assert.deepEqual(machineToolsForRunMode("ask", true), []);
});
