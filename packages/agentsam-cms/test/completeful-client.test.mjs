import test from "node:test";
import assert from "node:assert/strict";
import { CompletefulApiError as ProviderError } from "@inneranimalmedia/agentsam-provider-completeful/client";
import {
  CompletefulApiError, completefulRequest, completefulApiBase,
  completefulKeyMode, assertCompletefulMutationAllowed,
} from "../src/completeful-client.js";

test("CMS delegates Completeful transport, errors and policy to the portable client", async (t) => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push({url,options});
    return new Response(JSON.stringify({id:"mock-1"}), {
      status: 200,
      headers: {"x-capp-request-id":"receipt", "x-capp-mode":"test", "x-capp-dry-run":"true"},
    });
  });
  const env = { CAPP_KEY: "capp_test_fixture", CAPP_API_URL: "https://completeful.test/", ALLOW_INTEGRATION_ENV_OVERRIDE: "1" };
  assert.equal(CompletefulApiError, ProviderError);
  assert.equal(completefulKeyMode(env), "test");
  assert.equal(await completefulApiBase(env), "https://completeful.test/v1");
  const receipt = await completefulRequest(env, "POST", "mockups/renders", {
    body:{design_id:"d-1"}, query:{limit:1,empty:""}, idempotencyKey:"unique",
  });
  assert.deepEqual(receipt, {data:{id:"mock-1"}, meta:{status:200,request_id:"receipt",mode:"test",dry_run:true}});
  assert.equal(calls[0].url, "https://completeful.test/v1/mockups/renders?limit=1");
  assert.equal(calls[0].options.headers.get("Authorization"), "Bearer capp_test_fixture");
  assert.equal(calls[0].options.headers.get("Idempotency-Key"), "unique");
  assert.equal(calls[0].options.body, '{"design_id":"d-1"}');

  const live = {...env,CAPP_KEY:"capp_live_fixture"};
  assert.throws(() => assertCompletefulMutationAllowed(live), {code:"completeful_live_writes_disabled"});
  await assert.rejects(completefulRequest(live, "POST", "/mockups/renders"), {code:"completeful_live_writes_disabled"});
  await assert.rejects(completefulRequest({}, "GET", "/shops"), {code:"completeful_not_configured"});
  assert.equal(calls.length, 1);
  // Quote and validate endpoints remain read-only POST operations.
  await completefulRequest(live, "POST", "/shops/shop-1/orders/quote", {body:{items:[]}});
  assert.equal(calls.length, 2);
});
