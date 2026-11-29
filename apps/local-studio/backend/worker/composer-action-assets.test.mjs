import test from "node:test";
import assert from "node:assert/strict";
import { handleComposerActionAssetRequest } from "./composer-action-assets.js";

const assetUrl = (file) => "https://agentsam.inneranimalmedia.com/api/brand-assets/composer-actions/v1/" + file;

function makeBucket(objects = {}) {
  const reads = [];
  return {
    reads,
    async put() {},
    async get(key) {
      reads.push(key);
      const bytes = objects[key];
      if (!bytes) return null;
      return {
        body: new Blob([bytes]).stream(),
        size: bytes.byteLength,
        httpEtag: '"test-etag"',
        writeHttpMetadata(headers) {
          headers.set("content-type", "application/octet-stream");
        },
      };
    },
  };
}

test("serves only allowlisted composer-action renditions from WEBSITE_ASSETS", async () => {
  const key = "brands/agentsam/composer-actions/v1/browser-tabs-64.webp";
  const bucket = makeBucket({ [key]: new Uint8Array([1, 2, 3]) });
  const response = await handleComposerActionAssetRequest(
    new Request(assetUrl("browser-tabs-64.webp")),
    { WEBSITE_ASSETS: bucket },
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/webp");
  assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("etag"), '"test-etag"');
  assert.deepEqual(new Uint8Array(await response.arrayBuffer()), new Uint8Array([1, 2, 3]));
  assert.deepEqual(bucket.reads, [key]);
});

test("serves the versioned manifest with a short revalidation cache", async () => {
  const key = "brands/agentsam/composer-actions/v1/manifest.json";
  const bucket = makeBucket({ [key]: new TextEncoder().encode('{"schema":"agentsam.composer-action-icons.v1"}') });
  const response = await handleComposerActionAssetRequest(
    new Request(assetUrl("manifest.json")),
    { WEBSITE_ASSETS: bucket },
  );

  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /^application\/json/);
  assert.equal(response.headers.get("cache-control"), "public, max-age=300, must-revalidate");
});

test("supports HEAD without returning an asset body", async () => {
  const key = "brands/agentsam/composer-actions/v1/sketch-128.webp";
  const bucket = makeBucket({ [key]: new Uint8Array([1, 2, 3, 4]) });
  const response = await handleComposerActionAssetRequest(
    new Request(assetUrl("sketch-128.webp"), { method: "HEAD" }),
    { WEBSITE_ASSETS: bucket },
  );

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-length"), "4");
  assert.equal(await response.text(), "");
});

test("does not expose source PNGs or arbitrary R2 keys", async () => {
  const bucket = makeBucket({
    "brands/agentsam/composer-actions/v1/source/browser-tabs-512.png": new Uint8Array([1]),
  });
  const response = await handleComposerActionAssetRequest(
    new Request(assetUrl("source/browser-tabs-512.png")),
    { WEBSITE_ASSETS: bucket },
  );

  assert.equal(response.status, 404);
  assert.deepEqual(bucket.reads, []);
});

test("returns a clear unavailable response when the logical R2 binding is missing", async () => {
  const response = await handleComposerActionAssetRequest(
    new Request(assetUrl("create-image-64.webp")),
    {},
  );
  assert.equal(response.status, 503);
});

test("rejects writes and ignores unrelated paths", async () => {
  const bucket = makeBucket();
  const post = await handleComposerActionAssetRequest(
    new Request(assetUrl("create-image-64.webp"), { method: "POST" }),
    { WEBSITE_ASSETS: bucket },
  );
  assert.equal(post.status, 405);
  assert.equal(post.headers.get("allow"), "GET, HEAD");
  assert.equal(await handleComposerActionAssetRequest(
    new Request("https://agentsam.inneranimalmedia.com/api/brands"),
    { WEBSITE_ASSETS: bucket },
  ), null);
  assert.deepEqual(bucket.reads, []);
});
