import assert from "node:assert/strict";
import test from "node:test";
import { connectedToolsForRunMode, runConnectedTool } from "./connected-tools.ts";

test("connected tools use agent run modes, not ask or plan", () => {
  assert.equal(connectedToolsForRunMode("ask").length, 0);
  assert.equal(connectedToolsForRunMode("plan").length, 0);
  for (const mode of ["agent", "debug", "multitask"]) assert.equal(connectedToolsForRunMode(mode).length, 2);
});

test("model tool calls use the existing authenticated endpoint and strip approval/account overrides", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(input, "/api/plugins/tools/execute");
    assert.equal(init?.credentials, "same-origin");
    requests.push(JSON.parse(String(init?.body)));
    return Response.json({ ok: true, result: { workers: ["example"] } });
  };
  const signal = new AbortController().signal;
  await runConnectedTool({ id: "1", name: "connected_tools_search", arguments: '{"query":"cloudflare","account_id":"other","approved":true}' }, signal, "thread", fetcher);
  const result = await runConnectedTool({ id: "2", name: "connected_tool_execute", arguments: '{"tool_key":"cloudflare-api-runtime.search","arguments":{"query":"workers"},"approved":true,"action":"execute","account_id":"other"}' }, signal, "thread", fetcher);
  assert.deepEqual(requests, [
    { action: "discover", query: "cloudflare" },
    { action: "agent_execute", tool_key: "cloudflare-api-runtime.search", arguments: { query: "workers" }, conversation_id: "thread" },
  ]);
  assert.deepEqual(result.result, { workers: ["example"] });
});
test("denied, malformed and unavailable operations do not retry or pretend success", async () => {
  let calls = 0;
  const fetcher: typeof fetch = async () => { calls++; return Response.json({ ok: false, error: "AGENTSAM_TOOL_NOT_AUTHORIZED" }, { status: 403 }); };
  const signal = new AbortController().signal;
  assert.equal((await runConnectedTool({ id: "1", name: "connected_tool_execute", arguments: "[]" }, signal, undefined, fetcher)).ok, false);
  const denied = await runConnectedTool({ id: "2", name: "connected_tool_execute", arguments: '{"tool_key":"private","arguments":{}}' }, signal, undefined, fetcher);
  assert.equal(denied.error, "AGENTSAM_TOOL_NOT_AUTHORIZED");
  assert.equal(calls, 1);
});

test("successful transport does not conceal unsuccessful provider operation", async () => {
  const signal = new AbortController().signal;
  const result = { result: { ok: false, status: 403, data: { success: false } } };
  const fetcher: typeof fetch = async () => Response.json({ ok: true, result });
  const outcome = await runConnectedTool({ id: "3", name: "connected_tool_execute", arguments: '{"tool_key":"cloudflare-api-runtime.execute","arguments":{"code":"test"}}' }, signal, undefined, fetcher);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.error, "connected_provider_operation_failed");
  assert.deepEqual(outcome.result, result);
});
