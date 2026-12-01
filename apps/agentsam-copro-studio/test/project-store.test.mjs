import test from "node:test";
import assert from "node:assert/strict";
import { createCoProProject } from "@inneranimalmedia/copro-project";
import { createMovieModeProjectStore } from "../src/project-store.ts";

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
