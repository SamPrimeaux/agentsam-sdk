import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveLegacyContentMediaPath, STUDIO_ADMIN_MOUNTS, STUDIO_ADMIN_PRERENDERED_ROUTES } from "../shared/studio-admin-routes.mjs";
import { studioNavigationProjection } from "./studio-navigation.mjs";

const read = (file) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");

test("Media Library owns canonical /media; MovieMode owns /admin/moviemode only", () => {
  const media = read("../frontend/src/routes/(apps)/media.tsx");
  const adminMedia = read("../frontend/src/routes/(apps)/admin/media.tsx");
  assert.match(media, /<UnifiedLibraryPage view="media" \/>/);
  assert.match(media, /<Outlet \/>/);
  assert.doesNotMatch(media, /MovieModeSurface/);
  assert.match(adminMedia, /Navigate to="\/media"/);
  assert.match(read("../frontend/src/routes/(apps)/admin/moviemode.tsx"), /MovieModeSurface/);
  assert.match(read("../frontend/src/routes/(apps)/admin/moviemode.edit.tsx"), /screen="editor"/);
  assert.match(read("../frontend/src/routes/(apps)/media.edit.tsx"), /\/admin\/moviemode\/edit/);
  for (const kind of ["images", "videos", "models", "files"]) {
    assert.match(read(`../frontend/src/routes/(apps)/media.${kind}.tsx`), /component: MediaLibraryPage/);
    assert.match(read(`../frontend/src/routes/(apps)/admin/media.${kind}.tsx`), new RegExp(`Navigate to="\/media\/${kind}"`));
  }
  const mediaMount = STUDIO_ADMIN_MOUNTS.find(mount => mount.id === 'media');
  assert.deepEqual(mediaMount && [mediaMount.flat, mediaMount.canonical], ['/admin/media', '/media']);
});

test("MovieMode surface never navigates back onto /media", () => {
  const surface = read("../frontend/src/components/media/MovieModeSurface.tsx");
  assert.match(surface, /\/admin\/moviemode/);
  assert.doesNotMatch(surface, /\/media\/edit|to: '\/media'/);
});

test("Legacy Content paths fold into canonical Media destinations", () => {
  assert.equal(resolveLegacyContentMediaPath("/admin/content", new URLSearchParams()), "/media");
  assert.equal(resolveLegacyContentMediaPath("/admin/content", new URLSearchParams("kind=image")), "/media/images");
  assert.equal(resolveLegacyContentMediaPath("/admin/content", new URLSearchParams("kind=video")), "/media/videos");
  assert.equal(resolveLegacyContentMediaPath("/admin/products", new URLSearchParams()), null);
});

test("Navigation projection points Media at the Library tree and keeps MovieMode as an app", () => {
  const projection = studioNavigationProjection();
  const library = projection.primary.find(item => item.id === 'library');
  assert.deepEqual(library?.children?.map(item => item.href), ['/media/images', '/media/videos', '/media/models', '/media/files']);
  assert.equal(projection.apps.find(item => item.id === 'moviemode')?.href, '/admin/moviemode');
});

test("Studio prerendering includes canonical Media mounts alongside MovieMode", () => {
  for (const route of ['/media', '/media/images', '/media/videos', '/media/models', '/media/files', '/admin/moviemode']) {
    assert.ok(STUDIO_ADMIN_PRERENDERED_ROUTES.includes(route), `${route} is prerendered`);
  }
});

test("Media Library page is a first-party gallery, not a MovieMode wrapper", () => {
  const page = read("../frontend/src/components/media/MediaLibraryPage.tsx");
  assert.match(page, /agentsam-media-library/);
  assert.match(page, /\/api\/connections\/cloudflare\/resources/);
  assert.match(page, /\/api\/admin\/media/);
  assert.doesNotMatch(page, /MovieModeSurface|FIXTURE_PROJECTS/);
});
