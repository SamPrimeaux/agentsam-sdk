import test from "node:test";
import assert from "node:assert/strict";
import { getCompletefulCounts } from "../src/completeful-catalog.js";
import { withLocalStudioCmsContext } from "../src/account-context.js";

test("catalog status keeps account authorization and only treats absent optional table as empty", async () => {
  const bindings = [];
  const env = {DB:{prepare(sql) {return {
    bind(...values) {bindings.push(values); return this;},
    async first() {
      if (sql.includes("FROM agentsam_webhooks")) throw new Error("D1_ERROR: no such table: agentsam_webhooks: SQLITE_ERROR");
      return {catalog_products:2,webhook_events:1};
    },
  };}}};
  await assert.rejects(getCompletefulCounts(env), /application_account_not_initialized/);
  await assert.rejects(withLocalStudioCmsContext("acct-a",null,
    () => getCompletefulCounts(env,"acct-b")), /application_account_scope_mismatch/);
  assert.equal(bindings.length, 0);
  assert.deepEqual(await withLocalStudioCmsContext("acct-a",null, () => getCompletefulCounts(env)),
    {catalog_products:2,webhook_events:1,webhook_subscriptions:0});
  assert.deepEqual(bindings, [["acct-a"],["acct-a"]]);
  const broken = {DB:{prepare() {return {bind(){return this;},async first(){throw new Error("database offline");}};}}};
  await assert.rejects(withLocalStudioCmsContext("acct-a", null, () => getCompletefulCounts(broken)), /database offline/);
});
