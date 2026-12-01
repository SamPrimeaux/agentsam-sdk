import test from "node:test";
import assert from "node:assert/strict";
import { createCoProProject } from "@inneranimalmedia/copro-project";
import { createMovieModeProjectStore, getInitialProjectId } from "../src/project-store.ts";

class TestStorage {
  values = new Map();
  get length() { return this.values.size; }
  key(index) { return [...this.values.keys()][index] ?? null; }
  getItem(key) { return this.values.get(key) ?? null; }
  setItem(key, value) { this.values.set(key, String(value)); }
  removeItem(key) { this.values.delete(key); }
}

function project(id) {
  return createCoProProject({ id, title: "Storage test", now: "2026-12-01T00:00:00.000Z" });
}

test("MovieMode SSR uses an in-memory project store without touching localStorage", async () => {
  const store = createMovieModeProjectStore({ isBrowser: false });
  assert.equal(store.constructor.name, "MemoryProjectStore");
  const saved = await store.save(project("project:ssr-storage-test"));
  assert.equal(saved.id, "project:ssr-storage-test");
  assert.equal((await store.load(saved.id))?.id, saved.id);
  assert.equal((await store.loadRecent())?.id, saved.id);
});

test("MovieMode browser sessions retain the localStorage-backed project store", async () => {
  const storage = new TestStorage();
  const store = createMovieModeProjectStore({ isBrowser: true, storage });
  assert.equal(store.constructor.name, "BrowserLocalStorageProjectStore");
  const saved = await store.save(project("project:browser-storage-test"));
  assert.equal(saved.id, "project:browser-storage-test");
  assert.equal((await store.loadRecent())?.id, saved.id);
  assert.equal((await store.list()).length, 1);
});


test("MovieMode project deep-link lookup is safe during server rendering", () => {
  assert.equal(typeof globalThis.window, "undefined");
  assert.equal(getInitialProjectId(), null);
});

test("MovieMode project deep-link lookup preserves browser query parameters", () => {
  const previousWindow = globalThis.window;
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { search: "?tab=editor&project=project%3Anew%3A123" } },
  });
  try {
    assert.equal(getInitialProjectId(), "project:new:123");
    assert.equal(getInitialProjectId("?project=project%3Asaved%3A456"), "project:saved:456");
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else Object.defineProperty(globalThis, "window", { configurable: true, value: previousWindow });
  }
});
