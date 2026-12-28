import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertArtifactBoundary } from "../../../src/lib/deploy/artifact-boundary.js";
import { planIncludedApps } from "./build-included-apps.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const backend = path.join(root, "backend");
const configPath = path.join(backend, "wrangler.jsonc");
const workerEntry = path.join(backend, "worker", "index.js");
const serverEntry = path.join(root, ".output", "server", "index.mjs");
const assetsDir = path.join(root, ".output", "public");
const siteHome = path.join(assetsDir, "site", "home", "index.html");
const siteHomepage = path.join(assetsDir, "site", "homepage.html");
const localStudioWorkPage = path.join(root, "frontend", "src", "components", "work", "LocalStudioWorkPage.tsx");
const localStudioRootRoute = path.join(root, "frontend", "src", "routes", "__root.tsx");
const localStudioTicketsRoute = path.join(root, "frontend", "src", "routes", "(apps)", "tickets.tsx");

assert.ok(fs.existsSync(configPath), "backend/wrangler.jsonc is required");
assert.ok(fs.existsSync(workerEntry), "backend/worker/index.js is required");
assert.ok(fs.existsSync(serverEntry), ".output/server/index.mjs is required; run npm run build");
assert.ok(fs.statSync(serverEntry).isFile(), "Nitro server entry must be a file");
assert.ok(fs.existsSync(assetsDir) && fs.statSync(assetsDir).isDirectory(), ".output/public is required");
for (const name of ['routes.mjs', 'cms-page-adapter.mjs']) {
  const modulePath = path.join(assetsDir, 'ecommerce-cms-agentsam', 'theme-editor', name);
  assert.ok(fs.existsSync(modulePath) && fs.statSync(modulePath).isFile(),
    `Theme Studio's shared editor module must be present in Cloudflare assets: ${name}`);
}

const retiredServiceWorker = path.join(assetsDir, "sw.js");
assert.ok(fs.existsSync(retiredServiceWorker), "legacy service worker cleanup must be deployed");
const retiredSource = fs.readFileSync(retiredServiceWorker, "utf8");
assert.ok(retiredSource.includes("self.registration.unregister("), "old service worker must unregister");
assert.ok(!retiredSource.includes("addEventListener(\"fetch\""), "no navigation cache on hosted Studio");
const pushServiceWorker = path.join(assetsDir, "push-sw.js");
assert.ok(fs.existsSync(pushServiceWorker), "push service worker must be deployed for device alerts");
const pushSource = fs.readFileSync(pushServiceWorker, "utf8");
assert.ok(pushSource.includes('addEventListener("push"'), "push worker must handle push events");
assert.ok(pushSource.includes("agentsam-shell-"), "app worker must cache the shell for offline launch");
assert.ok(pushSource.includes("agentsam-api-"), "app worker must cache allowlisted account reads for offline use");
assert.ok(pushSource.includes("NEVER_CACHE"), "app worker must never cache auth/push/vault/billing traffic");
assert.ok(pushSource.includes('request.method !== "GET"'), "app worker fetch handler must pass non-GET through");
assert.ok(pushSource.includes('request.mode === "navigate"'), "app worker must serve the cached shell for offline navigations");
assert.ok(pushSource.includes("agentsam:clear-account-data"), "app worker must drop the account cache on sign-out");
assert.ok(pushSource.includes("offlineRecoveryResponse"), "app worker must serve offline recovery only when no shell is cached yet");
assert.ok(fs.existsSync(localStudioWorkPage), "LocalStudioWorkPage.tsx is required");
assert.ok(fs.existsSync(localStudioRootRoute), "Local Studio root route is required");
assert.ok(fs.existsSync(localStudioTicketsRoute), "Local Studio /tickets route is required");
const localStudioRootSource = fs.readFileSync(localStudioRootRoute, "utf8");
assert.ok(
  localStudioRootSource.includes("projects|artifacts|mail|tickets|collaborate|files"),
  "mail, tickets, and collaborate must remain inside the AgentSam application shell",
);
const localStudioWorkSource = fs.readFileSync(localStudioWorkPage, "utf8");
assert.match(
  localStudioWorkSource,
  /presentation\s*=\s*["']embedded["']/,
  "Local Studio console owns the navigation chrome; Work must mount embedded rather than duplicate the outer sidebar",
);
assert.ok(fs.existsSync(siteHome) && fs.statSync(siteHome).size > 20000, ".output/public/site/home/index.html is required (>20KB)");
assert.ok(fs.existsSync(siteHomepage) && fs.statSync(siteHomepage).size > 20000, ".output/public/site/homepage.html is required (>20KB)");
assert.ok(fs.existsSync(path.join(assetsDir, "site", "packages", "sdk", "help", "index.html")), "SDK help page asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "site", "learn", "index.html")), "Learn hub asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "site", "global", "installables.json")), "installables.json asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "brand", "agentsam-mark-on-dark.svg")), "hosted AgentSam dark mark asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "brand", "agentsam-mark-on-light.svg")), "hosted AgentSam light mark asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "brand", "agentsam-local-studio-icon.png")), "hosted AgentSam app icon asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "shared", "app-icon.png")), "auth portal login icon must be shipped with clean production builds");
assert.ok(fs.existsSync(path.join(assetsDir, "favicon.svg")), "hosted AgentSam favicon asset required");
assert.ok(fs.existsSync(path.join(assetsDir, "__agentsam", "pwa", "icon-180.png")), "hosted AgentSam apple-touch icon required");
assert.ok(fs.existsSync(path.join(assetsDir, "__agentsam", "pwa", "icon-192.png")), "hosted AgentSam PWA 192 icon required");
assert.ok(fs.existsSync(path.join(assetsDir, "__agentsam", "pwa", "icon-512.png")), "hosted AgentSam PWA 512 icon required");
assert.match(fs.readFileSync(workerEntry, "utf8"), /public-site\.js/);
for (const file of ["store-start.html", "store-start.css", "store-start.js"]) {
  const merchantAsset = path.join(assetsDir, 'identity/merchant-onboarding', file);
  assert.ok(fs.existsSync(merchantAsset) && fs.statSync(merchantAsset).size > 100,
    `merchant onboarding asset missing from Worker bundle: ${file}`);
}
assert.match(fs.readFileSync(workerEntry, "utf8"), /serveStudioMerchantStart/);


const desktopManifestPath = path.resolve(
  root,
  "../../packages/agentsam-desktop-shell/manifests/local-studio.json",
);
const { plans: includedPlans } = planIncludedApps({ manifestPath: desktopManifestPath });
if (includedPlans.length === 0) console.log("No included apps declared (host Local Studio only)");
for (const plan of includedPlans) {
  const html = path.join(assetsDir, plan.stage, "index.html");
  assert.ok(fs.existsSync(html), `${plan.id} frontend index must be staged into Worker assets (/${plan.stage}/)`);
  const assetRef = /(?:src|href)="(\/[^"]+)"/g;
  for (const match of fs.readFileSync(html, "utf8").matchAll(assetRef)) {
    const localUrl = match[1];
    assert.ok(localUrl.startsWith(plan.base), `${plan.id} entry has unscoped asset URL: ${localUrl}`);
    assert.ok(fs.existsSync(path.join(assetsDir, localUrl)), `${plan.id} asset missing: ${localUrl}`);
  }
}


const config = fs.readFileSync(configPath, "utf8");
const worker = fs.readFileSync(workerEntry, "utf8");
assert.match(config, /"name"\s*:\s*"agentsam-sdk"/);
assert.match(config, /"main"\s*:\s*"worker\/index\.js"/);
assert.match(config, /"directory"\s*:\s*"\.\.\/\.output\/public"/);
assert.match(config, /"workers_dev"\s*:\s*false/);
assert.match(config, /"pattern"\s*:\s*"agentsam\.inneranimalmedia\.com"/);
assert.match(config, /"binding"\s*:\s*"EXECOS"/);
assert.match(config, /"service"\s*:\s*"execos"/);
assert.match(config, /"binding"\s*:\s*"PTY_SERVICE"/);
assert.match(config, /"service_id"\s*:\s*"019db639-7c70-7071-8ef3-32ec0392a9ff"/);
assert.match(worker, /from ["']\.\.\/\.\.\/\.output\/server\/index\.mjs["']/);
assert.match(worker, /url\.pathname\.startsWith\(["']\/api\/vault\/["']\)/);
assert.match(worker, /return withStudioWorkerBindings\(env, \(\) => nitroWorker\.fetch\(request, env, context\)\)/);
assert.doesNotMatch(config, /AGENTSAM_WORKER_ROLE/);
assert.doesNotMatch(config, /"OLLAMA_BASE_URL"\s*:/);
// A verified third-party plugin catalog can live on workers.dev; the AgentSam\n// Worker deployment routes themselves must still use the canonical custom domain.\nconst deploymentRoutes = config.match(/"routes"\\s*:\\s*\\[[\\s\\S]*?\\]/)?.[0] || "";\nassert.doesNotMatch(deploymentRoutes, /workers\\.dev/);

const boundary = assertArtifactBoundary(assetsDir);
console.log("Public artifact exposure gate OK:", boundary.checked, "files");
console.log("Local Studio Cloudflare output OK");
console.log(`  worker  ${path.relative(root, workerEntry)}`);
console.log(`  server  ${path.relative(root, serverEntry)}`);
console.log(`  assets  ${path.relative(root, assetsDir)}`);
console.log("  host    agentsam.inneranimalmedia.com");
