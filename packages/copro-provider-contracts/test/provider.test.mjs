import test from "node:test";
import assert from "node:assert/strict";
import {
  COPRO_PROVIDER_CAPABILITIES,
  defineProviderAdapter,
  supportsCapability,
  invokeCapability,
  createSamMediaProviderAdapter,
  createSamMediaCapabilityHandlers,
} from "../src/index.js";

test("provider contracts use product capabilities rather than vendor names", () => {
  assert.ok(COPRO_PROVIDER_CAPABILITIES.includes("render.video"));
  assert.ok(COPRO_PROVIDER_CAPABILITIES.includes("media.transcribe"));
  assert.ok(COPRO_PROVIDER_CAPABILITIES.includes("media.ocr"));
  assert.ok(COPRO_PROVIDER_CAPABILITIES.includes("media.image.analyze"));
  assert.ok(!COPRO_PROVIDER_CAPABILITIES.some((name) => /cloudflare|gemini|veo|whisper/i.test(name)));
});

test("adapter invocation is capability gated", async () => {
  const adapter = defineProviderAdapter({
    id: "example",
    capabilities: ["media.transcribe"],
    invoke: async (capability, input) => ({ capability, input }),
  });
  assert.equal(supportsCapability(adapter, "media.transcribe"), true);
  assert.equal(supportsCapability(adapter, "media.ocr"), true);
  assert.deepEqual(
    await invokeCapability(adapter, "media.transcribe", { assetId: "asset:1" }),
    { capability: "media.transcribe", input: { assetId: "asset:1" } }
  );
  await assert.rejects(
    invokeCapability(adapter, "video.generate", {}),
    /copro_provider_capability_unsupported/
  );
});

test("creative provider vocabulary is broad but capability support remains explicit", async () => {
  for (const name of ["voice.synthesize", "image.edit", "audio.denoise", "speech.align", "scene.render", "video.upscale", "render.audio"]) {
    assert.ok(COPRO_PROVIDER_CAPABILITIES.includes(name), name);
  }
  const adapter = defineProviderAdapter({
    id: "speech-example",
    capabilities: ["voice.synthesize"],
    invoke: async (capability, input) => ({ capability, input }),
  });
  assert.equal(supportsCapability(adapter, "voice.synthesize"), true);
  assert.equal(supportsCapability(adapter, "audio.mix"), false);
  await assert.rejects(invokeCapability(adapter, "audio.mix", {}), /unsupported/);
  assert.deepEqual(await invokeCapability(adapter, "voice.synthesize", { text: "Original narration" }), {
    capability: "voice.synthesize",
    input: { text: "Original narration" },
  });
});

test("SAM media adapter exposes only installed operations and preserves host authorization", async () => {
  const calls = [];
  const operations = new Set(["media.audio.transcribe", "media.video.analyze", "media.image.ocr"]);
  const samAdapter = {
    canInvoke: operation => operations.has(operation),
    invoke: async (operation, input) => {
      calls.push({ operation, input });
      return { ok: true, data: { operation, assetId: input.assetId } };
    },
  };
  const adapter = createSamMediaProviderAdapter({ samAdapter });
  assert.equal(supportsCapability(adapter, "media.transcribe"), true);
  assert.equal(supportsCapability(adapter, "video.analyze"), true);
  assert.equal(supportsCapability(adapter, "media.inspect"), true);
  assert.equal(supportsCapability(adapter, "media.search"), false);
  assert.deepEqual(await invokeCapability(adapter, "media.transcribe", { assetId: "audio:1" }), {
    operation: "media.audio.transcribe", assetId: "audio:1",
  });
  assert.deepEqual(await invokeCapability(adapter, "media.inspect", { assetId: "image:1", mediaType: "image" }), {
    operation: "media.image.ocr", assetId: "image:1",
  });
  await assert.rejects(invokeCapability(adapter, "media.inspect", { assetId: "unknown:1" }), /supported_media_kind/);
  assert.equal(calls.length, 2);
});

test("SAM media adapter refuses to advertise absent operations", () => {
  assert.throws(() => createSamMediaProviderAdapter({
    samAdapter: { canInvoke: () => false, invoke: async () => ({ ok: true }) },
  }), /copro_sam_media_capabilities_unavailable/);
});

test("SAM media capability handlers map MovieMode IDs to installed, authorized operations", async () => {
  const calls = [];
  const samAdapter = {
    canInvoke: operation => ["media.image.ocr", "media.image.analyze", "media.video.analyze", "media.audio.transcribe"].includes(operation),
    invoke: async (operation, input) => { calls.push({ operation, input }); return { ok: true, data: { operation, input } }; },
  };
  const adapter = createSamMediaProviderAdapter({ samAdapter });
  const handlers = createSamMediaCapabilityHandlers({ adapter });
  assert.deepEqual(Object.keys(handlers).sort(), [
    "generation.audio.transcribe", "media.image.analyze", "media.image.ocr", "media.video.analyze",
  ]);
  await handlers["media.image.ocr"]({ assetId: "img:1", mediaType: "image" });
  await handlers["media.image.analyze"]({ assetId: "img:2", mediaType: "image", prompt: "Describe" });
  await handlers["media.video.analyze"]({ assetId: "vid:1", sampleCount: 6 });
  await handlers["generation.audio.transcribe"]({ assetId: "aud:1", language: "en" });
  assert.deepEqual(calls.map(row => row.operation), [
    "media.image.ocr", "media.image.analyze", "media.video.analyze", "media.audio.transcribe",
  ]);
  assert.equal("mediaType" in calls[0].input, false);
});
