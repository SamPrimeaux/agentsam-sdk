import test from "node:test";
import assert from "node:assert/strict";

test("a false navigator.onLine is verified before declaring offline", async () => {
  const nav = { onLine: false };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  let fail = false;
  globalThis.fetch = (async () => {
    if (fail) throw new TypeError("network");
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
  const { checkConnectivity, isOffline } = await import("./connectivity.ts");
  await checkConnectivity();
  assert.equal(isOffline(), false, "server answered, so not offline");
  fail = true;
  await checkConnectivity();
  assert.equal(isOffline(), true);
  nav.onLine = true;
  await checkConnectivity();
  assert.equal(isOffline(), false);
});
