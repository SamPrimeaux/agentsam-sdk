import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const out = await build({ entryPoints: [new URL("../src/frontend/agents/routes.ts", import.meta.url).pathname], bundle: true, format: "esm", write: false });
const { parseAgentsHref, agentsHref } = await import("data:text/javascript," + encodeURIComponent(out.outputFiles[0].text));
const base = "/admin/settings/agents";

test("tabs keep navigation state and paginate", () => {
  assert.equal(parseAgentsHref(base).tab, "agents");
  assert.deepEqual(parseAgentsHref(base + "?tab=sessions&page=2&limit=25"), { screen: "tab", tab: "sessions", page: 2, limit: 25 });
  assert.equal(parseAgentsHref(base + "?view=cloud").tab, "environments");
  assert.equal(parseAgentsHref(base + "?tab=nonsense").tab, "agents");
});

test("path segments identify resources", () => {
  assert.equal(parseAgentsHref(base + "/new?template=data-analyst").template, "data-analyst");
  assert.equal(parseAgentsHref(agentsHref.agent("a b")).id, "a b");
  assert.equal(parseAgentsHref(agentsHref.session("run_1")).screen, "session");
  assert.equal(parseAgentsHref(agentsHref.environment("env_1")).screen, "environment");
});
