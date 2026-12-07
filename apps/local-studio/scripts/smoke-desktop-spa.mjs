import { createServer } from "node:http";
import { createReadStream, existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { extname, join, resolve } from "node:path";
import { spawn, spawnSync } from "node:child_process";

const root = resolve(import.meta.dirname, "..", "desktop-dist");
const indexPath = join(root, "index.html");
if (!existsSync(indexPath)) {
  console.error("[desktop-smoke] desktop-dist missing; run build:desktop first");
  process.exit(2);
}
const desktopIndexHtml = readFileSync(indexPath, "utf8");
const apiBootstrapSrc = desktopIndexHtml.match(/<script\b[^>]*\bsrc=["']([^"']*desktop-api-fetch\.js)["'][^>]*><\/script>/i)?.[1];
const apiBootstrapPath = apiBootstrapSrc
  ? (apiBootstrapSrc.startsWith("/") ? join(root, apiBootstrapSrc.slice(1)) : resolve(root, apiBootstrapSrc))
  : null;
if (!apiBootstrapPath || !existsSync(apiBootstrapPath)) {
  console.error("[desktop-smoke] authenticated desktop API bootstrap is missing from the host entrypoint");
  process.exit(2);
}

const assetsDir = join(root, "assets");
const cssText = readdirSync(assetsDir)
  .filter((name) => name.endsWith(".css"))
  .map((name) => readFileSync(join(assetsDir, name), "utf8"))
  .join("\n");
const requiredUtilitySelectors = [
  // Keep this list tied to utilities the current packaged Work/Settings UI really uses.
  // Stale class names make the smoke test fail even when the current UI is styled correctly.
  ".w-80",
  ".max-w-40",
  ".min-h-11",
  ".rounded-full",
  ".bg-popover",
  ".text-popover-foreground",
  ".text-xs",
  ".z-50",
];
const missingUtilitySelectors = requiredUtilitySelectors.filter((selector) => !cssText.includes(selector));
if (missingUtilitySelectors.length) {
  console.error(
    "[desktop-smoke] packaged CSS is missing workbench utilities:",
    missingUtilitySelectors.join(", "),
  );
  process.exit(2);
}

function browserCandidates() {
  const candidates = [process.env.CHROME_BIN].filter(Boolean);
  if (process.platform === "darwin") {
    candidates.push(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    );
  } else if (process.platform === "win32") {
    for (const base of [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA]) {
      if (!base) continue;
      candidates.push(
        join(base, "Google", "Chrome", "Application", "chrome.exe"),
        join(base, "Microsoft", "Edge", "Application", "msedge.exe"),
      );
    }
  } else {
    for (const name of ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"]) {
      const found = spawnSync("which", [name], { encoding: "utf8" });
      if (found.status === 0 && found.stdout.trim()) candidates.push(found.stdout.trim());
    }
  }
  return [...new Set(candidates)].find((candidate) => candidate && existsSync(candidate));
}

const browser = browserCandidates();
if (!browser) {
  console.error("[desktop-smoke] Chrome/Chromium/Edge unavailable; set CHROME_BIN");
  process.exit(3);
}

const mime = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".json", "application/json"],
]);

const server = createServer((req, res) => {
  const pathname = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
  // Desktop uses SPA navigation for these paths. The smoke server must
  // implement that route fallback instead of giving the offline shell a 404.
  const spaRoutes = new Set(["/", "/chats", "/agentsam", "/projects", "/artifacts", "/files", "/ship"]);
  const relative = spaRoutes.has(pathname) ? "index.html" : pathname.replace(/^\/+/, "");
  const file = resolve(root, relative);
  if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
    res.writeHead(404).end("not found");
    return;
  }
  res.setHeader("content-type", mime.get(extname(file)) ?? "application/octet-stream");
  createReadStream(file).pipe(res);
});

await new Promise((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
const address = server.address();
if (!address || typeof address === "string") throw new Error("desktop_smoke_server_failed");
const url = `http://127.0.0.1:${address.port}/#/agentsam`;
const profile = join(process.env.TMPDIR || "/tmp", `agentsam-desktop-smoke-${process.pid}`);

const args = [
  "--headless=new",
  "--disable-gpu",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-background-networking",
  "--disable-component-update",
  "--disable-sync",
  `--user-data-dir=${profile}`,
  "--enable-logging=stderr",
  "--v=0",
  "--virtual-time-budget=17000",
  "--dump-dom",
  url,
];

const child = spawn(browser, args, { stdio: ["ignore", "pipe", "pipe"] });
let stdout = "";
let stderr = "";
child.stdout.on("data", (chunk) => { stdout += chunk; });
child.stderr.on("data", (chunk) => { stderr += chunk; });
const timeout = setTimeout(() => child.kill("SIGTERM"), 15000);
await new Promise((resolveExit) => child.once("exit", resolveExit));
clearTimeout(timeout);
server.close();

const consoleErrors = stderr
  .split(/\r?\n/)
  .filter((line) => /CONSOLE:|Uncaught|ReferenceError|TypeError|SyntaxError|ERR_/i.test(line));

const rootStart = stdout.indexOf('id="root"');
const scriptStart = rootStart >= 0 ? stdout.indexOf("<script", rootStart) : -1;
const rootHtml = rootStart >= 0
  ? stdout.slice(rootStart, scriptStart > rootStart ? scriptStart : rootStart + 12000)
  : "";

const failures = [];
// The desktop installer must carry the real Ecommerce CMS theme editor and
// the same first-party Companion Studio that the hosted shell exposes.
const requiredCmsEditorFiles = [
  "admin/theme-editor.html",
  "admin/theme-project-editor.html",
  "admin/js/theme-editor.js",
  "admin/js/theme-editor-generation-bootstrap.mjs",
  "admin/js/theme-studio-bootstrap.mjs",
  "admin/js/theme-editor-entry-resolution.mjs",
  "ecommerce-cms-agentsam/theme-editor/cms-page-adapter.mjs",
  "ecommerce-cms-agentsam/theme-editor/routes.mjs",
  "theme-editor/project.mjs",
  "theme-editor/bridge.mjs",
  "theme-editor/mount.mjs",
  "theme-editor/starter-project.mjs",
  "theme-editor/system-template-registry.mjs",
];
for (const relative of requiredCmsEditorFiles) {
  if (!existsSync(join(root, relative))) failures.push("desktop_cms_editor_missing:" + relative);
}
const projectEditorHtml = existsSync(join(root, "admin/theme-project-editor.html"))
  ? readFileSync(join(root, "admin/theme-project-editor.html"), "utf8") : "";
if (!projectEditorHtml.includes('location.replace') ||
    projectEditorHtml.includes('theme-project-editor-bootstrap') ||
    projectEditorHtml.includes('theme-studio-bootstrap')) {
  failures.push("desktop_cms_project_editor_must_be_legacy_redirect");
}
const themeEditorHtml = existsSync(join(root, "admin/theme-editor.html"))
  ? readFileSync(join(root, "admin/theme-editor.html"), "utf8") : "";
if (!themeEditorHtml.includes('js/theme-studio-bootstrap.mjs') ||
    themeEditorHtml.includes('theme-project-editor-bootstrap') ||
    themeEditorHtml.includes('theme-editor-entry.js')) {
  failures.push("desktop_cms_unified_theme_studio_entry_unlinked");
}
const companionCatalogPath = join(root, "brand/inneranimal-companions/v1/catalog.json");
if (!existsSync(companionCatalogPath)) {
  failures.push("desktop_companion_catalog_missing");
} else {
  const catalog = JSON.parse(readFileSync(companionCatalogPath, "utf8"));
  const ids = ["geaux", "meaux", "coder", "architect", "engineer", "py"];
  const availableIds = new Set((catalog.companions || []).map((item) => item.id));
  if (catalog.defaultCompanionId !== "geaux" || ids.some((id) => !availableIds.has(id))) {
    failures.push("desktop_companion_catalog_incomplete");
  }
  for (const id of ids) {
    const manifestPath = join(root, "brand/inneranimal-companions/v1", id, "companion.json");
    if (!existsSync(manifestPath)) { failures.push("desktop_companion_manifest_missing:" + id); continue; }
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    for (const state of Object.keys(manifest.states || {})) {
      const asset = join(root, "brand/inneranimal-companions/v1", id, manifest.states[state].src);
      if (!existsSync(asset)) failures.push("desktop_companion_animation_missing:" + id + ":" + state);
    }
  }
}
const applicationBundle = readdirSync(assetsDir).filter((name) => name.endsWith(".js"))
  .map((name) => readFileSync(join(assetsDir, name), "utf8")).join("\n");
for (const marker of ["Companion Studio", "/settings/customize", "ecommerce-cms-agentsam"]) {
  if (!applicationBundle.includes(marker)) failures.push("desktop_product_surface_missing:" + marker);
}
if (rootStart < 0 || /id="root"><\/div>/.test(rootHtml)) failures.push("desktop_root_empty");
if (/Something went wrong/.test(rootHtml)) failures.push("desktop_error_boundary");
// The boot overlay is a sibling of #root, not part of its markup.
const renderedHtml = stdout.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "");
if (/id="agentsam-desktop-boot"(?:\s|>)/.test(renderedHtml)) failures.push("desktop_boot_overlay_not_removed");
if (/class="[^"]*agentsam-desktop-boot-error[^"]*"/.test(renderedHtml)) failures.push("desktop_boot_failed");
if (!/data-agentsam-app-shell="local-studio"/.test(rootHtml)) failures.push("desktop_shell_missing");
if (!/What should we work on\?/.test(rootHtml)) failures.push("desktop_workspace_missing");
if (consoleErrors.length) failures.push("desktop_console_error");

if (failures.length) {
  console.error("[desktop-smoke] FAIL", failures.join(", "));
  if (consoleErrors.length) console.error(consoleErrors.join("\n"));
  console.error(rootHtml.slice(0, 4000));
  process.exit(4);
}

console.log(`[desktop-smoke] PASS browser=${browser}`);
console.log("[desktop-smoke] shell mounted: local-studio / What should we work on?");
