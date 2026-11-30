import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("./index.js", import.meta.url), "utf8");
const scoped = source.slice(source.indexOf("function isSiteScopedCmsAdminApi"), source.indexOf("function isLocalStudioCommerceApi"));

test("Product Studio requests are authorized against an explicit site like products and collections", () => {
  assert.match(scoped, /\/api\/admin\/product-studio\//);
});

test("hosted commerce handler configures asset storage before the media library runs", () => {
  const ensure = source.indexOf("ensureAssetStorage(env, request)");
  const handler = source.indexOf("handleEcommerceAdminApi(request, scopedCommerceEnv");
  assert.ok(ensure > 0 && ensure < handler);
});

test("hosted /media only serves keys registered in media_assets", () => {
  assert.match(source, /url\.pathname\.startsWith\("\/media\/"\)/);
  assert.match(source, /FROM media_assets WHERE r2_key = \?/);
});
