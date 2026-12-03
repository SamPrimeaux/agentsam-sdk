import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const base = new URL(".", import.meta.url);
/** @param {string} path */
const read = (path) => readFileSync(new URL(path, base), "utf8");

test("Mobile media controls preserve Upload and source wiring", () => {
  const source = read("MediaLibraryPage.tsx");
  assert.match(source, /className="agentsam-media-btn is-primary agentsam-media-add"/);
  assert.match(source, /source === "cf_images" \|\| source === "r2"/);
  assert.match(source, /fileUploadRef\.current\?\.click\(\)/);
  assert.match(source, /aria-label="Refresh media"/);
  assert.match(source, /setRefreshTick/);
  assert.match(source, /<BucketPicker/);
  assert.match(source, /<ConnectionStatus/);
  assert.match(source, /chooseSource\("local"\)/);
});
test("Mobile grid preserves selection, menus and real media previews", () => {
  const grid = read("MediaGrid.tsx");
  const style = read("media-library.css");
  assert.match(grid, /<MediaAssetMenu/);
  assert.match(grid, /onToggle\(asset\.id\)/);
  assert.match(grid, /previewUrl\(asset\)/);
  assert.match(grid, /agentsam-media-thumb__play/);
  assert.match(grid, /agentsam-media-thumb__duration/);
  assert.match(style, /-webkit-line-clamp: 2/);
  assert.match(style, /repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(style, /agentsam-media-tabs::-webkit-scrollbar/);
  assert.match(style, /agentsam-media-thumb\.is-video img \{ object-fit: cover/);
});

test("Suggested Files is a bounded recent feed with real previews and a useful empty state", () => {
  const home = read("MediaFilesHome.tsx");
  const style = read("media-library.css");
  assert.match(home, /return tab === "suggested" \? rows\.slice\(0, 50\) : rows/);
  assert.match(home, /Recently added and updated/);
  assert.match(home, /PrivateSvgPreview/);
  assert.match(home, /No recent files match these filters/);
  assert.match(home, /Connect storage/);
  assert.match(style, /@container files-workspace \(min-width: 1600px\)[\s\S]*repeat\(5, minmax\(0, 1fr\)\)/);
  assert.doesNotMatch(style, /@container files-workspace \(min-width: 1600px\)[\s\S]*repeat\(6,/);
});

test("Library keeps real creation covers and caps wide-screen artifact grids at five columns", () => {
  const surface = read("../../../../../../packages/agentsam-work/src/frontend/surfaces/ArtifactsSurface.tsx");
  const theme = read("../../../../../../packages/agentsam-work/src/frontend/theme.css");
  assert.match(surface, /CREATIVE_WIDGET_COVERS/);
  assert.match(surface, /<img src={option\.cover}/);
  assert.match(theme, /@container \(min-width:1080px\).*repeat\(5,minmax\(0,1fr\)\)/);
});
