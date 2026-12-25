import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

/**
 * Executes the real app worker (frontend/public/push-sw.js) against fake
 * Cache Storage + fetch, proving offline behavior instead of asserting
 * source strings: shell loads offline, allowlisted API reads serve from
 * cache, auth is never intercepted, push still delivers.
 */
const swPath = join(dirname(fileURLToPath(import.meta.url)), "../frontend/public/push-sw.js");
const source = readFileSync(swPath, "utf8");
const ORIGIN = "https://studio.example";

function loadWorker({ online = true, instantTimers = false } = {}) {
  const listeners = new Map();
  const stores = new Map();
  const notifications = [];
  const shown = [];
  const badge = { value: 0, calls: [] };
  const state = { online };

  const cacheFor = (name) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const entries = stores.get(name);
    const keyOf = (request) => (typeof request === "string" ? new URL(request, ORIGIN).href : request.url);
    return {
      async match(request) {
        const hit = entries.get(keyOf(request));
        return hit ? hit.clone() : undefined;
      },
      async put(request, response) { entries.set(keyOf(request), response.clone()); },
      async addAll(urls) {
        for (const url of urls) {
          const response = await sandbox.fetch(new URL(url, ORIGIN).href);
          entries.set(new URL(url, ORIGIN).href, response.clone());
        }
      },
    };
  };

  const sandbox = {
    console,
    URL,
    Headers,
    Response,
    Request,
    setTimeout: instantTimers ? (fn) => { fn(); return 0; } : setTimeout,
    caches: {
      async open(name) { return cacheFor(name); },
      async keys() { return [...stores.keys()]; },
      async delete(name) { return stores.delete(name); },
    },
    fetch: async (input) => {
      if (!state.online) throw new TypeError("fetch failed");
      const url = typeof input === "string" ? input : input.url;
      return new Response(`live:${new URL(url).pathname}`, {
        status: 200,
        headers: { "content-type": "text/html" },
      });
    },
    self: null,
  };
  sandbox.self = {
    location: { origin: ORIGIN },
    registration: {
      async showNotification(title, options) {
        notifications.push({ title, options });
        // A tag replaces the notification already on screen, like a real device.
        const at = options.tag ? shown.findIndex((n) => n.options.tag === options.tag) : -1;
        if (at >= 0) shown[at] = { title, options, close() { shown.splice(shown.indexOf(this), 1); } };
        else shown.push({ title, options, close() { shown.splice(shown.indexOf(this), 1); } });
      },
      async getNotifications({ tag } = {}) { return shown.filter((n) => !tag || n.options.tag === tag); },
    },
    navigator: {
      async setAppBadge(n) { badge.value = n; badge.calls.push(n); },
      async clearAppBadge() { badge.value = 0; badge.calls.push(0); },
    },
    clients: {
      async claim() {},
      async matchAll() { return []; },
      async openWindow() {},
    },
    async skipWaiting() {},
    addEventListener(type, handler) { listeners.set(type, handler); },
  };
  sandbox.self.addEventListener = sandbox.self.addEventListener.bind(sandbox.self);
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);

  async function dispatch(type, event) {
    const handler = listeners.get(type);
    assert.ok(handler, `worker handles ${type}`);
    let waited = Promise.resolve();
    let responded;
    handler({
      ...event,
      waitUntil(promise) { waited = Promise.resolve(promise); },
      respondWith(promise) { responded = Promise.resolve(promise); },
    });
    await waited;
    return responded;
  }

  const request = (path, init = {}) => ({
    url: new URL(path, ORIGIN).href,
    method: init.method ?? "GET",
    mode: init.mode ?? "cors",
    destination: init.destination ?? "",
  });

  return { dispatch, request, notifications, shown, badge, state, stores };
}

test("offline navigation serves the cached shell, not a dead end", async () => {
  const worker = loadWorker();
  await worker.dispatch("install", {});
  const live = await worker.dispatch("fetch", { request: worker.request("/", { mode: "navigate" }) });
  assert.equal(await live.text(), "live:/");

  worker.state.online = false;
  const offline = await worker.dispatch("fetch", { request: worker.request("/", { mode: "navigate" }) });
  assert.equal(offline.headers.get("x-agentsam-offline-cache"), "1");
  assert.equal(await offline.text(), "live:/");
  // Unknown route offline falls back to the cached root shell (SPA).
  const deep = await worker.dispatch("fetch", { request: worker.request("/admin/chats", { mode: "navigate" }) });
  assert.equal(await deep.text(), "live:/");
});

test("allowlisted API read serves from cache offline; auth never intercepted", async () => {
  const worker = loadWorker();
  await worker.dispatch("install", {});
  await worker.dispatch("fetch", { request: worker.request("/api/studio/chats") });
  worker.state.online = false;
  const cached = await worker.dispatch("fetch", { request: worker.request("/api/studio/chats") });
  assert.equal(cached.headers.get("x-agentsam-offline-cache"), "1");
  assert.equal(await cached.text(), "live:/api/studio/chats");

  const auth = await worker.dispatch("fetch", { request: worker.request("/api/auth/me") });
  assert.equal(auth, undefined, "auth traffic passes through untouched");
  const mutation = await worker.dispatch("fetch", {
    request: worker.request("/api/studio/chats/c1", { method: "PATCH" }),
  });
  assert.equal(mutation, undefined, "non-GET passes through (page outbox owns queueing)");
});

test("static assets are stale-while-revalidate and available offline", async () => {
  const worker = loadWorker();
  await worker.dispatch("install", {});
  const asset = () => worker.request("/assets/index-abc123.js", { destination: "script" });
  const live = await worker.dispatch("fetch", { request: asset() });
  assert.equal(await live.text(), "live:/assets/index-abc123.js");
  worker.state.online = false;
  const offline = await worker.dispatch("fetch", { request: asset() });
  assert.equal(await offline.text(), "live:/assets/index-abc123.js");
});

test("sign-out message drops the account API cache but keeps the shell", async () => {
  const worker = loadWorker();
  await worker.dispatch("install", {});
  await worker.dispatch("fetch", { request: worker.request("/", { mode: "navigate" }) });
  await worker.dispatch("fetch", { request: worker.request("/api/notifications") });
  await worker.dispatch("message", { data: { type: "agentsam:clear-account-data" } });
  const names = [...worker.stores.keys()];
  assert.ok(!names.some((n) => n.startsWith("agentsam-api-")), "api cache cleared");
  assert.ok(names.some((n) => n.startsWith("agentsam-shell-")), "shell kept for offline launch");
});

test("push still delivers a notification with same-origin routing data", async () => {
  const worker = loadWorker();
  await worker.dispatch("push", {
    data: { json: () => ({ title: "Agent run finished", body: "Done", url: "/admin/chats" }) },
  });
  assert.equal(worker.notifications.length, 1);
  assert.equal(worker.notifications[0].title, "Agent run finished");
  assert.equal(worker.notifications[0].options.data.url, "/admin/chats");
});

test("a tagged push replaces in place, stays until acted on when sticky, and carries icon + badge", async () => {
  const worker = loadWorker();
  const push = (m) => worker.dispatch("push", { data: { json: () => m } });
  await push({ title: "Approval needed", body: "Deploy?", url: "/a", tag: "approval_needed:r1", sticky: true });
  await push({ title: "Approval needed", body: "Deploy? (reminder)", url: "/a", tag: "approval_needed:r1", sticky: true });
  assert.equal(worker.shown.length, 1, "same tag never stacks");
  const o = worker.notifications[0].options;
  assert.equal(o.tag, "approval_needed:r1");
  assert.equal(o.renotify, true);
  assert.equal(o.requireInteraction, true);
  assert.equal(o.silent, false);
  assert.match(o.icon, /icon-192\.png$/);
  assert.match(o.badge, /icon-192\.png$/);
});

test("app badge equals the notifications still on screen and clears at zero", async () => {
  const worker = loadWorker();
  const push = (m) => worker.dispatch("push", { data: { json: () => m } });
  await push({ title: "A", body: "a", tag: "t1" });
  await push({ title: "B", body: "b", tag: "t2" });
  assert.equal(worker.badge.value, 2);
  const first = worker.shown[0];
  await worker.dispatch("notificationclick", { notification: { data: { url: "/" }, close: () => first.close() } });
  assert.equal(worker.badge.value, 1, "click closes one, badge follows");
  worker.shown[0].close();
  await worker.dispatch("notificationclose", {});
  assert.equal(worker.badge.value, 0);
});

test("resolved replaces the pending notification quietly, then clears it (never an invisible push)", async () => {
  const worker = loadWorker({ instantTimers: true });
  const push = (m) => worker.dispatch("push", { data: { json: () => m } });
  await push({ title: "Approval needed", body: "Deploy?", tag: "approval_needed:r2", sticky: true });
  await push({ title: "Approved", body: "Deploy approved", tag: "approval_needed:r2", resolved: true });
  const last = worker.notifications.at(-1).options;
  assert.equal(last.silent, true);
  assert.equal(last.renotify, false);
  assert.equal(last.requireInteraction, false, "a resolved item must not demand interaction");
  assert.equal(worker.shown.length, 0, "the replaced notification is gone");
  assert.equal(worker.badge.value, 0);
});

test("an untagged push is unchanged: no tag, no renotify", async () => {
  const worker = loadWorker();
  await worker.dispatch("push", { data: { json: () => ({ title: "Hi", body: "x" }) } });
  const o = worker.notifications[0].options;
  assert.equal(o.tag, undefined);
  assert.equal(o.renotify, false);
});
