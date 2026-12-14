import { execFileSync } from "node:child_process";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const appRoot = resolve(fileURLToPath(new URL("../", import.meta.url)));
const repoRoot = resolve(appRoot, "../..");
const workbenchRoot = resolve(repoRoot, "packages/agentsam-workbench");
const distRoot = resolve(appRoot, "dist");

// Build the existing shared editor package first; Workflow Lab consumes its public dist surface.
execFileSync("npm", ["run", "build"], { cwd: workbenchRoot, stdio: "inherit" });
await rm(distRoot, { recursive: true, force: true });
await mkdir(resolve(distRoot, "assets"), { recursive: true });
await copyFile(resolve(appRoot, "index.html"), resolve(distRoot, "index.html"));

await build({
  absWorkingDir: appRoot,
  entryPoints: ["src/main.tsx"],
  outdir: resolve(distRoot, "assets"),
  entryNames: "app",
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  jsx: "automatic",
  sourcemap: true,
  minify: false,
  loader: { ".css": "css" },
  define: { "process.env.NODE_ENV": JSON.stringify("development") },
  logLevel: "info",
});

console.log(`Workflow Lab built at ${distRoot}`);
