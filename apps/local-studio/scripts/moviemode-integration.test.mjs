import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const read = (file) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");

test("MovieMode mounts only under /admin/moviemode; /admin/media owns the unified library", () => {
  assert.match(read("../frontend/src/routes/(apps)/admin/moviemode.tsx"), /MovieModeSurface/);
  const legacyMedia = read("../frontend/src/routes/(apps)/media.tsx");
  assert.match(legacyMedia, /Navigate to="\/admin\/media"/);
  assert.doesNotMatch(legacyMedia, /MediaLibraryPage|MovieModeSurface/);
  assert.match(read("../frontend/src/routes/(apps)/admin/media.tsx"), /UnifiedLibraryPage view="media"/);
  assert.match(read("../frontend/src/routes/(apps)/media.edit.tsx"), /createFileRoute\("\/\(apps\)\/media\/edit"\)/);
  assert.match(read("../frontend/src/routeTree.gen.ts"), /'\/media\/edit'/);
});

test("MovieMode remains one runnable application with a reusable Work host", () => {
  assert.match(read("../../agentsam-copro-studio/src/main.tsx"), /MovieModeApp standalone/);
  assert.match(read("../frontend/src/components/media/MovieModeSurface.tsx"), /lazy\(\(\)\s*=>/);
  assert.match(read("../frontend/src/components/media/MovieModeSurface.tsx"), /\.\.\/\.\.\/\.\.\/\.\.\/\.\.\/agentsam-copro-studio/);
  assert.doesNotMatch(read("../frontend/src/components/media/MovieModeSurface.tsx"), /iframe|127\.0\.0\.1/);
});

test("Media replaces Content while Work can still focus MovieMode", () => {
  const shell = read("../frontend/agentsam/AgentSamShell.tsx");
  assert.ok(read("../scripts/studio-navigation.mjs").includes('id: "library", label: "Library", href: "/library"'));
  assert.doesNotMatch(shell, /id: 'utilities'/);
  assert.match(read("../frontend/agentsam/side-stage-actions.ts"), /"media", "database", "terminal"/);
  assert.match(read("../frontend/src/components/workbench/side-stage.tsx"), /MovieModeSurface workPane/);
  assert.match(read("../frontend/agentsam/AgentSamPage.tsx"), /workFocused/);
  assert.match(read("../frontend/src/routes/(apps)/widgets.tsx"), /Navigate to="\/admin\/agentsam"/);
});

test("Full-height editors scroll within their Work container instead of viewport overflow", () => {
  const css = read("../frontend/src/components/media/moviemode-surface.css");
  assert.match(css, /\.agentsam-moviemode \.copro-projects \{/);
  assert.match(css, /overflow-y:auto/);
  assert.match(css, /\.agentsam-moviemode \.copro-studio/);
  assert.match(css, /@container \(max-width: 820px\)/);
});

test("Local Studio bundles MovieMode from the active SDK worktree, not a linked checkout", () => {
  const vite = read("../vite.config.ts");
  assert.match(vite, /copro-ui\/src\/index\.ts/);
  assert.match(vite, /copro-ui\/styles\/copro\.css/);
  assert.match(vite, /copro-editor\/src\/index\.js/);
  assert.match(vite, /copro-storage\/src\/index\.js/);
  assert.match(vite, /copro-media\/src\/index\.js/);
  assert.match(vite, /replacement: coproUiSource/);
  assert.match(vite, /replacement: coproEditorSource/);
  assert.match(vite, /replacement: coproStorageSource/);
  assert.match(vite, /replacement: coproMediaSource/);
  const tsconfig = read("../frontend/tsconfig.json");
  assert.match(tsconfig, /"@inneranimalmedia\/copro-ui"/);
  assert.match(tsconfig, /"@inneranimalmedia\/copro-editor"/);
});

test("Embedded MovieMode does not render desktop home columns at narrow panel widths", () => {
  const host = read("../frontend/src/components/media/moviemode-surface.css");
  const editor = read("../../../packages/copro-ui/src/studio.tsx");
  assert.match(host, /\.agentsam-moviemode \.mm-home \{/);
  assert.match(host, /is-work-pane \.mm-home-sidebar \{ display:none/);
  assert.match(host, /@container \(max-width: 760px\)/);
  assert.match(host, /mm-home-quick-grid \{ grid-template-columns:minmax\(0,1fr\)/);
  assert.match(editor, /data-handset=\{isHandset\}/);
  assert.match(editor, /setHandsetPanel\("browser"\)/);
});

test("MovieMode project browser identifies its app boundary from Media Library", () => {
  const projects = read("../../../packages/copro-ui/src/projects.tsx");
  assert.doesNotMatch(projects, /Browser-local editing/);
  assert.doesNotMatch(projects, /Open an existing prototype/);
  assert.match(projects, /Apps · independent from Media Library/);
});
