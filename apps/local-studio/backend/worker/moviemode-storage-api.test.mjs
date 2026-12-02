import test from "node:test";
import assert from "node:assert/strict";
import { handleMovieModeStorageApi } from "./moviemode-storage-api.js";

function localEnv(preferences = []) {
  return {
    DB: {
      prepare() {
        return {
          bind() {
            return {
              first: async () => null,
              all: async () => ({ results: preferences }),
            };
          },
        };
      },
    },
  };
}

test("MovieMode storage resolves to account-isolated local disk when no cloud provider is selected", async () => {
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage"),
    localEnv(),
    "user:one",
  );
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.provider, "local");
  assert.equal(result.status, "local");
  assert.equal(typeof result.localNamespace, "string");
  assert.equal(result.localNamespace.length, 24);
  assert.equal("accessToken" in result, false);
  assert.equal("client" in result, false);
});

test("MovieMode storage rejects anonymous access", async () => {
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage"),
    localEnv(),
    null,
  );
  assert.equal(response.status, 401);
});

test("MovieMode storage rejects cross-origin writes", async () => {
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage/projects/project%3Atest", {
      method: "PUT",
      headers: {
        Origin: "https://attacker.test",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ id: "project:test" }),
    }),
    localEnv(),
    "user:one",
  );
  assert.equal(response.status, 403);
});

test("remote project routes do not silently write when only local storage is available", async () => {
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage/projects"),
    localEnv(),
    "user:one",
  );
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, "moviemode_remote_storage_not_ready");
});


test("one enabled storage provider is selected automatically for that account", async () => {
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage"),
    localEnv([{ provider: "opfs", preferences_json: "{}", is_default: 0 }]),
    "user:one",
  );
  const result = await response.json();
  assert.equal(result.provider, "local");
  assert.equal(result.status, "local");
  assert.equal(result.requestedProvider, "opfs");
});

test("multiple enabled providers require an explicit default and safely use local storage meanwhile", async () => {
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage"),
    localEnv([
      { provider: "google_drive", preferences_json: "{}", is_default: 0 },
      { provider: "artifacts_r2", preferences_json: "{}", is_default: 0 },
    ]),
    "user:one",
  );
  const result = await response.json();
  assert.equal(result.provider, "local");
  assert.equal(result.status, "fallback_local");
  assert.equal(result.reason, "storage_default_selection_required");
  assert.match(result.warning, /Choose a default/);
});

test("unavailable cloud-storage preferences never block account-scoped local storage", async () => {
  const env = {
    DB: {
      prepare() {
        return {
          bind() {
            return { all: async () => { throw new Error("missing_preferences_table"); } };
          },
        };
      },
    },
  };
  const response = await handleMovieModeStorageApi(
    new Request("https://agentsam.test/api/admin/moviemode/storage"),
    env,
    "user:one",
  );
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.provider, "local");
  assert.equal(result.status, "fallback_local");
  assert.equal(result.reason, "storage_preferences_unavailable");
  assert.equal(typeof result.localNamespace, "string");
});
