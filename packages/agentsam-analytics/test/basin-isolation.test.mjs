import test from "node:test";
import assert from "node:assert/strict";
import { queryScopedBasinActivity, queryScopedBasinRuntimeProbes } from "../dist/server/index.js";

test("Basin query is fixed, scoped and read-only", async () => {
  let statement;
  const result = await queryScopedBasinActivity({
    accountId: "au_customer2", namespace: "agentsam_runtime", table: "events_v1",
    sinceUnixMs: 123000,
    execute: async (sql) => { statement = sql; return { results: [] }; },
  });
  assert.deepEqual(result, { results: [] });
  assert.match(statement, /^SELECT /);
  assert.match(statement, /WHERE account_id = 'au_customer2' AND occurred_at >= '1970-01-01T00:02:03\.000Z'/);
  assert.doesNotMatch(statement, /INSERT|UPDATE|DELETE|DROP/i);
});

test("Basin refuses spoofed identities, table names and missing credential executors", async () => {
  let called = false;
  const defaults = {
    accountId: "au_customer2", namespace: "agentsam_runtime", table: "events_v1", sinceUnixMs: 0,
    execute: async () => { called = true; },
  };
  await assert.rejects(() => queryScopedBasinActivity({ ...defaults, accountId: "x' OR 1=1 --" }), /authenticated_account_required/);
  await assert.rejects(() => queryScopedBasinActivity({ ...defaults, table: "events_v1;DROP TABLE x" }), /invalid_basin_table_identifier/);
  await assert.rejects(() => queryScopedBasinActivity({ ...defaults, execute: undefined }), /basin_account_credential_required/);
  await assert.rejects(() => queryScopedBasinActivity({ ...defaults, sinceUnixMs: Number.MAX_SAFE_INTEGER }), /invalid_analytics_range/);
  assert.equal(called, false);
});

test("runtime probe query uses account and exact connection with fixed fields", async () => {
  let sql;
  const options = {accountId:"acct_a",namespace:"agentsam_runtime",table:"events_v1",sinceUnixMs:1,connectionId:"conn_a",execute:async value=>{sql=value;return []}};
  await queryScopedBasinRuntimeProbes(options);
  assert.match(sql,/account_id = 'acct_a'/);
  assert.match(sql,/occurred_at >= '1970-01-01T00:00:00\.001Z'/);
  assert.match(sql,/operation = 'runtime.verify'/);
  assert.match(sql,/source_id = 'conn_a'/);
  assert.match(sql,/LIMIT 100/);
  await assert.rejects(()=>queryScopedBasinRuntimeProbes({...options,connectionId:"conn_a' OR 1=1"}),/invalid_runtime_connection/);
});
