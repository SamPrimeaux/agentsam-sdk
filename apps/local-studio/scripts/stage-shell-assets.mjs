import { cp, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.join(root, "frontend", "public");
const output = path.join(root, ".output", "public");

async function requireFile(relative) {
  const file = path.join(source, relative);
  const info = await stat(file);
  if (!info.isFile() || info.size === 0) {
    throw new Error("required shell asset is empty: " + relative);
  }
}

for (const relative of [
  "brand/agentsam-mark-on-dark.svg",
  "brand/agentsam-mark-on-light.svg",
  "brand/agentsam-mark.svg",
  "brand/agentsam-local-studio-icon.png",
  "favicon.svg",
  "sw.js",
  "push-sw.js",
  "studio-cms-source-host.js",
  "studio-cms-source-host.css",
  "__agentsam/pwa/icon-180.png",
  "__agentsam/pwa/icon-192.png",
  "__agentsam/pwa/icon-512.png",
]) {
  await requireFile(relative);
}

await mkdir(output, { recursive: true });
await cp(path.join(source, "brand"), path.join(output, "brand"), { recursive: true });
await cp(path.join(source, "favicon.svg"), path.join(output, "favicon.svg"));
await cp(path.join(source, "sw.js"), path.join(output, "sw.js"));
await cp(path.join(source, "push-sw.js"), path.join(output, "push-sw.js"));
for (const name of ["studio-cms-source-host.js", "studio-cms-source-host.css"]) {
  await cp(path.join(source, name), path.join(output, name));
}
await mkdir(path.join(output, "__agentsam", "pwa"), { recursive: true });
for (const name of ["icon-180.png", "icon-192.png", "icon-512.png"]) {
  await cp(
    path.join(source, "__agentsam", "pwa", name),
    path.join(output, "__agentsam", "pwa", name),
  );
}

// Identity owns the portable merchant first-run onboarding UI. This host only packages its
// reusable static assets, which the host route adapter mounts at /start/*.
const merchantSource = path.resolve(root, '../../packages/identity/src/frontend/merchant-onboarding');
const merchantOutput = path.join(output, 'identity/merchant-onboarding');
await mkdir(merchantOutput, {recursive:true});
for (const name of ['store-start.html','store-start.js','store-start.css']) {
  const file = path.join(merchantSource,name);
  if (!(await stat(file)).isFile()) throw new Error('missing portable merchant onboarding asset: '+name);
  await cp(file,path.join(merchantOutput,name));
}
console.log('[merchant-onboarding] staged reusable Identity onboarding assets');
console.log("[shell-assets] staged canonical AgentSam brand + favicon + PWA icons");
