import test from "node:test";
import assert from "node:assert/strict";
import { handleMediaServe } from "../backend/assets/media-serve.js";

const object = { body: "bytes", httpEtag: '"e"', writeHttpMetadata: h => h.set("content-type", "image/png") };
const env = { WEBSITE_ASSETS: { get: async key => (key === "products/a.png" || key === "private/secret.png" ? object : null) } };
const req = path => new Request("https://studio.test/media/" + path);

test("standalone serving is unchanged when no authorizer is supplied", async () => {
  const res = await handleMediaServe(req("products/a.png"), env, "products/a.png");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("cache-control"), /immutable/);
});

test("a hosted bucket only serves keys the authorizer registers", async () => {
  const allow = async key => key === "products/a.png";
  assert.equal((await handleMediaServe(req("products/a.png"), env, "products/a.png", allow)).status, 200);
  assert.equal((await handleMediaServe(req("private/secret.png"), env, "private/secret.png", allow)).status, 404);
});

test("unknown keys and unsupported methods are rejected", async () => {
  assert.equal((await handleMediaServe(req("nope.png"), env, "nope.png")).status, 404);
  const post = new Request("https://studio.test/media/x", { method: "POST" });
  assert.equal((await handleMediaServe(post, env, "x")).status, 405);
});
