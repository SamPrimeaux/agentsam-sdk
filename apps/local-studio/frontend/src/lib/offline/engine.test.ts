import test from "node:test";
import assert from "node:assert/strict";
import {
  createMemoryStore,
  createOfflineEngine,
  isCacheableRead,
  isQueueableMutation,
  nextBackoffMs,
} from "./engine.ts";

function harness(handler: (url: string, init?: RequestInit) => Promise<Response>) {
  const store = createMemoryStore();
  let tick = 1_000;
  let seq = 0;
  const engine = createOfflineEngine({
    store,
    fetchImpl: handler,
    now: () => tick++,
    newId: () => `id-${++seq}`,
  });
  return { store, engine };
}

const offline = async (): Promise<Response> => { throw new TypeError("fetch failed"); };

test("allowlist: account reads cache, auth/push/vault/billing never do", () => {
  assert.equal(isCacheableRead("/api/studio/chats?limit=20"), true);
  assert.equal(isCacheableRead("/api/notifications?limit=20"), true);
  assert.equal(isCacheableRead("/api/settings/notifications"), true);
  assert.equal(isCacheableRead("/api/auth/me"), false);
  assert.equal(isCacheableRead("/api/push/devices"), false);
  assert.equal(isCacheableRead("/api/vault/secrets"), false);
  assert.equal(isCacheableRead("/api/billing/invoices"), false);
  assert.equal(isQueueableMutation("PATCH", "/api/studio/chats/abc"), true);
  assert.equal(isQueueableMutation("PUT", "/api/settings/notifications"), true);
  assert.equal(isQueueableMutation("POST", "/api/auth/logout"), false);
  assert.equal(isQueueableMutation("POST", "/api/push/subscribe"), false);
  assert.equal(isQueueableMutation("GET", "/api/studio/chats"), false);
});

test("cached read is served offline with a truth header", async () => {
  let online = true;
  const { engine } = harness(async () => {
    if (!online) throw new TypeError("fetch failed");
    return Response.json({ chats: [{ id: "c1" }] });
  });
  const first = await engine.offlineFetch("/api/studio/chats");
  assert.equal(first.headers.get("x-agentsam-offline-cache"), null);
  online = false;
  const second = await engine.offlineFetch("/api/studio/chats");
  assert.equal(second.status, 200);
  assert.equal(second.headers.get("x-agentsam-offline-cache"), "1");
  assert.deepEqual(await second.json(), { chats: [{ id: "c1" }] });
});

test("offline mutation queues (202) and replays FIFO with idempotency keys", async () => {
  const calls: Array<{ url: string; method: string; key: string | null }> = [];
  let online = false;
  const { engine, store } = harness(async (url, init) => {
    if (!online) throw new TypeError("fetch failed");
    calls.push({
      url,
      method: init?.method ?? "GET",
      key: new Headers(init?.headers).get("idempotency-key"),
    });
    return Response.json({ ok: true });
  });
  const queued = await engine.offlineFetch("/api/studio/chats/c1", {
    method: "PATCH",
    body: JSON.stringify({ title: "Renamed offline" }),
  });
  assert.equal(queued.status, 202);
  assert.equal((await queued.json()).queued, true);
  await engine.offlineFetch("/api/settings/notifications", {
    method: "PUT",
    body: JSON.stringify({ channels: { push: true } }),
  });
  assert.equal(engine.getStatus().pending, 2);

  online = true;
  const status = await engine.flush();
  assert.equal(status.pending, 0);
  assert.deepEqual(calls.map((c) => `${c.method} ${c.url}`), [
    "PATCH /api/studio/chats/c1",
    "PUT /api/settings/notifications",
  ]);
  assert.ok(calls.every((c) => c.key), "every replay carries an idempotency key");
  assert.equal((await store.listOutbox()).length, 0);
});

test("repeated PUT to the same URL coalesces to the latest body", async () => {
  const bodies: Array<string | null> = [];
  let online = false;
  const { engine } = harness(async (_url, init) => {
    if (!online) throw new TypeError("fetch failed");
    bodies.push(typeof init?.body === "string" ? init.body : null);
    return Response.json({ ok: true });
  });
  for (const title of ["draft 1", "draft 2", "final"]) {
    await engine.offlineFetch("/api/studio/chats/c1/messages", {
      method: "PUT",
      body: JSON.stringify({ title }),
    });
  }
  assert.equal(engine.getStatus().pending, 1);
  online = true;
  await engine.flush();
  assert.deepEqual(bodies, [JSON.stringify({ title: "final" })]);
});

test("conflict (409) is kept and surfaced, never dropped or retried", async () => {
  let online = false;
  const { engine, store } = harness(async () => {
    if (!online) throw new TypeError("fetch failed");
    return Response.json({ ok: false, error: "version_conflict" }, { status: 409 });
  });
  await engine.offlineFetch("/api/studio/chats/c1", {
    method: "PATCH",
    body: JSON.stringify({ title: "Mine" }),
  });
  online = true;
  const status = await engine.flush();
  assert.equal(status.pending, 0);
  assert.equal(status.conflicts, 1);
  const [entry] = await store.listOutbox();
  assert.equal(entry.status, "conflict");
  // A second flush must not retry the conflicted entry.
  await engine.flush();
  assert.equal((await store.listOutbox())[0].attempts, 1);
});

test("401 and 5xx keep the queue intact for later replay", async () => {
  let mode: "offline" | "unauthorized" | "error" | "ok" = "offline";
  const { engine } = harness(async () => {
    if (mode === "offline") throw new TypeError("fetch failed");
    if (mode === "unauthorized") return Response.json({ ok: false }, { status: 401 });
    if (mode === "error") return Response.json({ ok: false }, { status: 503 });
    return Response.json({ ok: true });
  });
  await engine.offlineFetch("/api/studio/chats/c1", { method: "DELETE" });
  mode = "unauthorized";
  assert.equal((await engine.flush()).pending, 1);
  assert.equal(engine.getStatus().lastError, "sign_in_required");
  mode = "error";
  assert.equal((await engine.flush()).pending, 1);
  mode = "ok";
  assert.equal((await engine.flush()).pending, 0);
});

test("non-allowlisted traffic passes through and fails loudly offline", async () => {
  const { engine } = harness(offline);
  await assert.rejects(engine.offlineFetch("/api/auth/me"));
  await assert.rejects(
    engine.offlineFetch("/api/push/subscribe", { method: "POST", body: "{}" }),
  );
  assert.equal(engine.getStatus().pending, 0);
});

test("sign-out clears cached reads and the outbox", async () => {
  let online = true;
  const { engine, store } = harness(async () => {
    if (!online) throw new TypeError("fetch failed");
    return Response.json({ ok: true });
  });
  await engine.offlineFetch("/api/notifications");
  online = false;
  await engine.offlineFetch("/api/studio/chats/c1", { method: "DELETE" });
  await engine.clearAccountData();
  assert.equal((await store.listOutbox()).length, 0);
  assert.equal(await store.getRead("/api/notifications"), null);
  await assert.rejects(engine.offlineFetch("/api/notifications"));
});

test("backoff doubles and caps at 60s", () => {
  assert.equal(nextBackoffMs(1), 1_000);
  assert.equal(nextBackoffMs(2), 2_000);
  assert.equal(nextBackoffMs(3), 4_000);
  assert.equal(nextBackoffMs(20), 60_000);
});
