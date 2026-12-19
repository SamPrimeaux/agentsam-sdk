import test from "node:test";
import assert from "node:assert/strict";
import { AGENTSAMD_TOKEN_KEY, ensureAgentsamdToken, agentsamdFetch, agentsamdExec, agentsamdRequest } from "./agentsamd-client.ts";

const oldToken = "a".repeat(64);
const freshToken = "b".repeat(64);
function fixture(native?: (command: string) => Promise<unknown>, desktop = false) {
  const data = new Map([[AGENTSAMD_TOKEN_KEY, oldToken]]);
  const store = {getItem: (k: string) => data.get(k) ?? null, setItem: (k: string,v: string) => {data.set(k,v);}, removeItem: (k: string) => {data.delete(k);}};
  Object.defineProperty(globalThis, "window", {configurable:true, value:{localStorage:store, __AGENTSAM_DESKTOP__:desktop, __TAURI__:native ? {core:{invoke:native}} : undefined}});
  return {store, data};
}
const native = async (command: string) => command === "ensure_agentsamd" ? {ok:true} : freshToken;
test("native pairing replaces stale cached pairing", async () => {
  const {store} = fixture(native);
  assert.equal(await ensureAgentsamdToken({store}), freshToken);
  assert.equal(store.getItem(AGENTSAMD_TOKEN_KEY), freshToken);
});
test("native pairing works without browser storage", async () => {
  fixture(native);
  assert.equal(await ensureAgentsamdToken({store:null}), freshToken);
});
test("native handshake failure cannot use stale browser pairing", async () => {
  const {store} = fixture(async () => ({ok:false}));
  assert.equal(await ensureAgentsamdToken({store}), null);
  assert.equal(store.getItem(AGENTSAMD_TOKEN_KEY), null);
});
test("desktop bridge unavailable cannot use browser pairing", async () => {
  const {store} = fixture(undefined, true);
  assert.equal(await ensureAgentsamdToken({store}), null);
});
test("normal browser retains its explicitly paired machine token", async () => {
  const {store} = fixture();
  assert.equal(await ensureAgentsamdToken({store}), oldToken);
});
test("all implicit daemon requests use current native token, reject redirects", async () => {
  const {store} = fixture(native);
  let requests = 0;
  const fetchImpl = async (_url: string, init?: RequestInit) => {
    assert.equal(new Headers(init?.headers).get("X-Agentsamd-Token"), freshToken);
    assert.equal(init?.redirect, "error");
    requests++;
    return Response.json({ok:true,exit_code:0});
  };
  await agentsamdFetch("/v1/test", {}, {store,fetchImpl});
  await agentsamdExec("test", [], {store,fetchImpl});
  await agentsamdRequest("/v1/test", {}, {store,fetchImpl});
  assert.equal(requests,3);
});
test("permission denial is not treated as an expired pairing", async () => {
  const {store} = fixture();
  const response = await agentsamdFetch("/v1/test", {}, {store, fetchImpl:async () => new Response(null,{status:403})});
  assert.equal(response.status,403);
  assert.equal(store.getItem(AGENTSAMD_TOKEN_KEY),oldToken);
});
