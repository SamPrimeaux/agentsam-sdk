import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

// This package hosts one installable desktop app, owned by the Tauri manifest.
// Swift libraries, sidecars and app extensions are welcome; a second Xcode
// macOS application product inside this package is not a desktop integration.
// Explicitly iOS-only Xcode projects and app extensions remain valid.
const EXCLUDED = new Set([".git", ".build", ".swiftpm", "node_modules", "target", "dist", "binaries", "generated", "DerivedData", "icons"]);

export function independentXcodeAppTargets(shellRoot) {
  const errors = [];
  function walk(directory) {
    for (const entry of readdirSync(directory, {withFileTypes:true})) {
      if (entry.isDirectory() && !EXCLUDED.has(entry.name)) {
        walk(path.join(directory, entry.name));
      } else if (entry.isFile() && entry.name === "project.pbxproj") {
        const project = path.join(directory, entry.name);
        const source = readFileSync(project, "utf8");
        if (/\bproductType\s*=\s*"?com\.apple\.product-type\.application"?\s*;/.test(source)) {
          const platforms = [...source.matchAll(/\bSUPPORTED_PLATFORMS\s*=\s*"?([^";]+)"?\s*;/g)].map((match) => match[1].trim());
          const sdkRoots = [...source.matchAll(/\bSDKROOT\s*=\s*"?([^";]+)"?\s*;/g)].map((match) => match[1].trim());
          const knownMobile = (value) => value.split(/\s+/).every((token) => /^(iphoneos|iphonesimulator)$/.test(token));
          const mobileOnly = (platforms.length > 0 || sdkRoots.length > 0) && [...platforms, ...sdkRoots].every(knownMobile) && !/\bMACOSX_DEPLOYMENT_TARGET\s*=|\bSUPPORTS_MACCATALYST\s*=\s*YES\b/.test(source);
          if (!mobileOnly) errors.push(path.relative(shellRoot, project));
        }
      }
    }
  }
  walk(shellRoot);
  return errors.sort();
}
