import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const main = readFileSync(path.join(root, "src/main.ts"), "utf8");
const templates = readFileSync(path.join(root, "src/templates.ts"), "utf8");
const manifest = JSON.parse(readFileSync(path.join(root, "agentsam.app.json"), "utf8"));

test("SamSketch ships a minimal lazy browser OCCT profile and uses native OCCT in Desktop", () => {
  const cad = readFileSync(path.join(root, "src/cad.ts"), "utf8");
  const packageJson = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  const wasm = path.join(root, "src/vendor/occt/opencascade.samsketch.wasm");
  assert.ok(existsSync(wasm));
  assert.ok(statSync(wasm).size <= 8 * 1024 * 1024);
  assert.equal(packageJson.dependencies["opencascade.js"], undefined);
  assert.match(cad, /cad_engine_request/);
  assert.match(cad, /opencascade\.samsketch\.wasm\?url/);
  assert.match(cad, /createOcctBrowserProvider/);
});


test("SamSketch uses the host-owned AgentSam shell and conversation", () => {
  assert.match(main, /agentsam\.samsketch\.v1/);
  assert.match(main, /assistant\.request/);
  assert.doesNotMatch(main, /mountSharedNavigation|mountAssistantDrawer|mountMiniAgentSam/);
  assert.doesNotMatch(main, /__samsketchAssistant|__samsketchMiniAgentSam/);
});

test("SamSketch Batch 1 ships a gallery entry surface without a competing registry", () => {
  const gallery = readFileSync(path.join(root, "src/gallery.ts"), "utf8");
  assert.match(gallery, /ss-resource-card/);
  assert.match(gallery, /SamSketch/);
  assert.match(main, /mountSketchGallery/);
  assert.match(main, /gallery-home/);
  assert.doesNotMatch(gallery, /createSketchRegistry|new SketchPackage/);
  assert.ok(existsSync(path.join(root, "src/gallery.css")));
});

test("source geometry is delivered losslessly in compressed form", () => {
  const inventory = JSON.parse(readFileSync(path.join(root, "public/source-assets-manifest.json"), "utf8"));
  assert.equal(inventory.sourceParts, 47);
  assert.equal(inventory.parts.length, 47);
  assert.match(templates, /stl\/"\+id\+"\.stl\.gz/);
  assert.ok(existsSync(path.join(root, "public/stl", "bowl.stl.gz")));
});

test("SamSketch is a registered Local Studio included app", () => {
  assert.equal(manifest.id, "samsketch");
  assert.equal(manifest.embed.stage, "samsketch");
  assert.equal(manifest.embed.build.output, "dist");
  assert.ok(manifest.capabilities.includes("scene-authoring"));
});
