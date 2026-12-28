import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { buildSync } from "esbuild";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const compiled = buildSync({
  entryPoints: [fileURLToPath(new URL("../../../packages/agentsam-analytics/src/server/index.ts", import.meta.url))],
  bundle: true, write: false, platform: "node", format: "cjs", packages: "external",
}).outputFiles[0].text;
const mod = { exports: {} };
new Function("require", "module", "exports", compiled)(createRequire(import.meta.url), mod, mod.exports);
const { queryAgentSamToolUsage } = mod.exports;
import { normalizeVerifiedToolUsage } from "../../../packages/agentsam-settings/src/contracts/tool-usage.ts";

test("real account tool ledger receipts with mixed cost coverage appear in Settings without billing estimates", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE TABLE agentsam_tool_call_log (
    id TEXT, account_id TEXT, tool_key TEXT, status TEXT, error_code TEXT, failure_origin TEXT,
    duration_ms INTEGER, cost_usd REAL, cost_basis TEXT, created_at_unix INTEGER
  )`);
  const insert = db.prepare("INSERT INTO agentsam_tool_call_log VALUES (?, ?, ?, 'success', NULL, NULL, 100, ?, ?, ?)");
  const now = Math.floor(Date.now() / 1000);
  insert.run("a", "owner-a", "cloud", 0.43, "api_metered", now - 1);
  insert.run("b", "owner-a", "native", null, "unknown", now - 1);
  insert.run("c", "owner-b", "private", 900, "api_metered", now - 1);
  const env = { DB: { prepare(sql) {
    return { bind(...args) { return {
      async first() { return db.prepare(sql).get(...args) || null; },
      async all() { return { results: db.prepare(sql).all(...args) }; },
    }; } };
  } } };
  const queryAccountToolUsage = (accountId) => queryAgentSamToolUsage({ db: env.DB, accountId }, "30d");
  try {
    const receipt = await queryAccountToolUsage("owner-a");
    assert.equal(receipt.coverage.measured_calls, 1);
    assert.equal(receipt.coverage.unpriced_calls, 1);
    const report = normalizeVerifiedToolUsage(receipt);
    assert.equal(report.length, 2);
    assert.equal(report[1].value, "2");
    assert.match(report[0].detail, /1 of 2/);
    assert.match(report[0].value, /0.43/);
    const empty = normalizeVerifiedToolUsage(await queryAccountToolUsage("owner-c"));
    assert.equal(empty[0].value, "Not recorded");
    assert.equal(empty[1].value, "0");
    await assert.rejects(queryAccountToolUsage(""), /authenticated_account_required/);
  } finally { db.close(); }
});
