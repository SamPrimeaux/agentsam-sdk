import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { independentXcodeAppTargets } from "./desktop-app-target.mjs";

test("the shell rejects an independent Xcode app while permitting extensions and build outputs", () => {
  const fixture = mkdtempSync(path.join(os.tmpdir(), "agentsam-single-app-"));
  try {
    for (const [p,type] of [
      ["swift-native/AgentSamNative.xcodeproj","com.apple.product-type.application"],
      ["swift-widget/Widget.xcodeproj","com.apple.product-type.app-extension"],
      ["mobile/AgentSamiOS.xcodeproj","com.apple.product-type.application"],
      ["src-tauri/target/Generated.xcodeproj","com.apple.product-type.application"],
    ]) {
      const folder = path.join(fixture,p);
      mkdirSync(folder,{recursive:true});
      writeFileSync(path.join(folder,"project.pbxproj"),`{ isa = PBXNativeTarget; productType = "${type}"; ${p.startsWith("mobile/") ? 'SUPPORTED_PLATFORMS = "iphoneos iphonesimulator"; SDKROOT = iphoneos;' : ""} }`);
    }
    assert.deepEqual(independentXcodeAppTargets(fixture),[path.join("swift-native","AgentSamNative.xcodeproj","project.pbxproj")]);
  } finally { rmSync(fixture,{recursive:true,force:true}); }
});

test("actual desktop shell has no second installable Xcode app", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
  assert.deepEqual(independentXcodeAppTargets(root),[]);
});
