import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const packageRoot = fileURLToPath(new URL("../", import.meta.url));
const output = `${packageRoot}/preview-dist`;

rmSync(output, { recursive: true, force: true });
mkdirSync(`${output}/assets`, { recursive: true });

await build({
  absWorkingDir: packageRoot,
  entryPoints: ["scripts/preview-entry.tsx"],
  outfile: `${output}/assets/work-preview.js`,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  jsx: "automatic",
  sourcemap: true,
  legalComments: "none",
  logLevel: "info",
});

copyFileSync(`${packageRoot}/scripts/preview-index.html`, `${output}/index.html`);
console.log(`Standalone AgentSam Work preview built at ${output}`);
