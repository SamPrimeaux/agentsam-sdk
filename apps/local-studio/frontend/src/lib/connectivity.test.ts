import test from "node:test";
import assert from "node:assert/strict";

test("a false navigator.onLine is verified before declaring offline", async () => {
  const nav = { onLine: false };
  Object.defineProperty(globalThis, "navigator", { value: nav, configurable: true });
  let fail = false;
  let path = "";
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    path = String(input);
    if (fail) throw new TypeError("network");
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  globalThis.setTimeout = (() => 0) as unknown as typeof setTimeout;
  const { checkConnectivity, isOffline } = await import("./connectivity.ts");
  await checkConnectivity();
  assert.equal(isOffline(), false, "server answered, so not offline");
  assert.equal(path, "/health");
  Object.defineProperty(globalThis, "window", { value: { __AGENTSAM_DESKTOP_API_FETCH_INSTALLED__: true }, configurable: true });
  await checkConnectivity();
  assert.equal(path, "/api/auth/me", "native transport probes the hosted service, not local /health assets");
  fail = true;
  await checkConnectivity();
  assert.equal(isOffline(), true);
  nav.onLine = true;
  await checkConnectivity();
  assert.equal(isOffline(), false);
});
