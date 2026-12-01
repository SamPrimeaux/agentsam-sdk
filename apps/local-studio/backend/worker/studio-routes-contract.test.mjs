import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const worker = await readFile(new URL("./index.js", import.meta.url), "utf8");

test("custom MCP workspace policy uses the canonical authenticated plugin route", () => {
  assert.match(worker, /const isMcpWorkspacePolicy = url\.pathname === "\/api\/plugins\/mcp\/workspace-policy"/);
  assert.match(worker, /if \(isMcpWorkspacePolicy\) \{[\s\S]*?handleMcpWorkspacePolicy\(request,env,accountId\)/);
  assert.match(worker, /resolveMcpCliAccount\(request,env,"workspace"\)/);
});

test("Studio hooks management is routed through the authenticated settings handler", () => {
  assert.match(worker, /import \{ handleStudioHooks \} from "\.\/studio-hooks\.js"/);
  assert.match(worker, /const isStudioHooks = url\.pathname === "\/api\/settings\/hooks"/);
  assert.match(worker, /if \(isStudioHooks\) \{[\s\S]*?handleStudioHooks\(request,env,await sessionUser\(\)\)/);
});
