import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import test from "node:test";

// A bad merge or search-and-replace once left grep output inside a Worker module,
// which would have failed to load in production. Every Worker module must parse.
const dir = new URL("./", import.meta.url);
const modules = readdirSync(dir).filter((name) => /\.(js|mjs)$/.test(name) && !name.endsWith(".test.mjs"));

test("every Worker module parses", () => {
  assert.ok(modules.length > 20);
  const broken = [];
  for (const name of modules) {
    const result = spawnSync(process.execPath, ["--check", new URL(name, dir).pathname], { encoding: "utf8" });
    if (result.status !== 0) broken.push(name + ": " + result.stderr.split("\n").find((line) => /Error/.test(line)));
  }
  assert.deepEqual(broken, []);
});

test('request-scoped session helpers are declared before their first use', () => {
  const source = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
  const declared = source.indexOf('let sessionAccountId');
  const firstUse = source.indexOf('sessionAccount()');
  assert.ok(declared !== -1 && firstUse !== -1);
  assert.ok(declared < firstUse, '`let sessionAccountId` must precede the first sessionAccount() call (temporal dead zone)');
});
