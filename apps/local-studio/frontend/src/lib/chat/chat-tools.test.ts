import assert from "node:assert/strict";
import test from "node:test";
import { createToolCallCollector, toProviderMessages, uiToolsForProvider, providerSupportsUiTools } from "./chat-tools.ts";
import { createToolFrameParser, shouldAttachUiTools, UI_TOOLS } from "../../lib/work/ui-tools.ts";

test("tool schemas match each provider's shape", () => {
  const openai = uiToolsForProvider("openai") as Array<{ type: string; function: { name: string } }>;
  assert.equal(openai[0].type, "function");
  assert.deepEqual(openai.map(t => t.function.name), UI_TOOLS.map(t => t.name));
  const anthropic = uiToolsForProvider("anthropic") as Array<{ name: string; input_schema: unknown }>;
  assert.ok(anthropic[0].input_schema);
  assert.equal(providerSupportsUiTools("gemini"), false);
});

test("openai tool call fragments are collected and survive chunked framing", () => {
  const collector = createToolCallCollector();
  collector.ingest({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "file_open", arguments: "{\"na" } }] } }] });
  collector.ingest({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: "me\":\"a.zip\"}" } }] } }] });
  const [frame] = collector.frames();
  const parser = createToolFrameParser();
  const a = parser.push("Opening it. " + frame.slice(0, 9));
  const b = parser.push(frame.slice(9) + " tail");
  assert.equal(a.text + b.text + parser.flush(), "Opening it.  tail");
  assert.deepEqual(b.calls, [{ id: "call_1", name: "file_open", arguments: "{\"name\":\"a.zip\"}" }]);
});

test("anthropic tool_use blocks are collected", () => {
  const collector = createToolCallCollector();
  collector.ingest({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_1", name: "archive_inspect" } });
  collector.ingest({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: "{\"name\":\"x.zip\"}" } });
  const parser = createToolFrameParser();
  assert.equal(parser.push(collector.frames()[0]).calls[0].name, "archive_inspect");
});

test("history converts to provider tool messages", () => {
  const history = [
    { role: "user", content: "open it" },
    { role: "assistant", content: "", tool_calls: [{ id: "c1", name: "file_open", arguments: "{\"name\":\"a.zip\"}" }, { id: "c2", name: "archive_inspect", arguments: "{}" }] },
    { role: "tool", content: "{\"ok\":true}", tool_call_id: "c1" },
    { role: "tool", content: "{\"ok\":true}", tool_call_id: "c2" },
  ];
  const openai = toProviderMessages("openai", history);
  assert.equal(openai[1].tool_calls instanceof Array, true);
  assert.equal(openai[2].role, "tool");
  const anthropic = toProviderMessages("anthropic", history);
  assert.equal(anthropic.length, 3);
  assert.equal((anthropic[2].content as unknown[]).length, 2);
});


test("conversation attachments remain accessible in follow-up turns, while project-only viewer tools remain relevant", () => {
  const old = { role: "user", content: "Here is a file", attachments: [{ name: "plan.ifc" }] };
  const greeting = { role: "user", content: "hey" };
  assert.equal(shouldAttachUiTools([greeting]), false);
  assert.equal(shouldAttachUiTools([old, greeting]), true);
  assert.equal(shouldAttachUiTools([greeting], undefined, [{ path: "main.rs" }]), false);
  assert.equal(shouldAttachUiTools([{ ...greeting, attachments: [{ name: "photo.png" }] }]), true);
  assert.equal(shouldAttachUiTools([old, { role: "user", content: "Open the attachment" }]), true);
  assert.equal(shouldAttachUiTools([{ role: "user", content: "View main.rs" }], undefined, [{ path: "main.rs" }]), true);
  assert.equal(shouldAttachUiTools([{ role: "user", content: "Show me the weather" }], undefined, [{ path: "main.rs" }]), false);
  assert.equal(shouldAttachUiTools([greeting], [{ path: "main.rs" }]), true);
});
