import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canonicalStudioPath,
  canonicalMediaDashboardPath,
  isMediaDashboardPath,
  isStudioAdminPath,
  isStudioShellAdminPath,
  resolveLegacyContentMediaPath,
  resolveRetiredStructurePath,
  STUDIO_ADMIN_PRERENDERED_ROUTES,
} from './studio-admin-routes.mjs';

test('Media Library root and category routes stay out of the public R2 asset handler', () => {
  for (const pathname of ['/media', '/media/', '/media/images', '/media/images/', '/media/videos', '/media/videos/', '/media/models', '/media/models/', '/media/files', '/media/files/']) {
    assert.equal(isMediaDashboardPath(pathname), true, pathname);
  }
  assert.equal(canonicalMediaDashboardPath('/media/'), '/media');
  assert.equal(canonicalMediaDashboardPath('/media/images/'), '/media/images');
  assert.equal(canonicalMediaDashboardPath('/media/videos/'), '/media/videos');
  assert.equal(canonicalMediaDashboardPath('/media/models/'), '/media/models');
  assert.equal(canonicalMediaDashboardPath('/media/files/'), '/media/files');
  for (const pathname of ['/media', '/media/images', '/media/images/photo.webp']) {
    assert.equal(canonicalMediaDashboardPath(pathname), null, pathname);
  }
  assert.equal(isMediaDashboardPath('/media/images/photo.webp'), false);
});

test('legacy dashboard aliases canonicalize to their existing canonical destinations', () => {
  const cases = [
    ['/admin', '/admin/home'],
    ['/admin/media', '/media'],
    ['/admin/media/images', '/media/images'],
    ['/admin/media/videos', '/media/videos'],
    ['/admin/media/models', '/media/models'],
    ['/admin/media/files', '/media/files'],
    ['/analytics/overview', '/admin/analytics/overview'],
    ['/chats/chat_123', '/admin/chats/chat_123'],
    ['/forms', '/admin/forms'],
    ['/settings/general', '/admin/settings/general'],
    ['/projects/project_123', '/admin/projects/project_123'],
    ['/artifacts/tickets/ticket_123', '/admin/artifacts/tickets/ticket_123'],
    ['/cad', '/admin/cad'],
    ['/admin/design-canvas', '/admin/canvas'],
    ['/admin/design-canvas/my-document', '/admin/canvas/my-document'],
    ['/agentsam/apps/cad', '/admin/cad'],
    ['/apps/ecommerce-cms-agentsam?page=%2Fadmin%2Fstore', '/admin/apps/ecommerce-cms-agentsam'],
    ['/store', '/admin/themes'],
    ['/themes', '/admin/themes'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(canonicalStudioPath(input.split('?')[0]), expected, input);
  }
});

test('canonical paths and public endpoints are not redirected', () => {
  for (const path of [
    '/admin/home',
    '/media',
    '/media/images',
    '/media/videos',
    '/media/models',
    '/media/files',
    '/admin/settings/general',
    '/admin/projects/project_123',
    '/api/studio/navigation',
    '/api/forms/public/form_123',
    '/forms/embed/form_123',
    '/forms/embed',
  ]) {
    assert.equal(canonicalStudioPath(path), null, path);
  }
});

test('Local Studio owns all admin URLs, while Ecommerce documents render outside the shell', () => {
  for (const pathname of ['/media', '/media/images', '/admin/media/images', '/admin/settings/general', '/admin/chats/chat_123',
    '/admin/analytics', '/admin/analytics/overview', '/admin/products', '/admin/orders', '/admin/pages']) {
    assert.equal(isStudioAdminPath(pathname), true, `host URL authority: ${pathname}`);
  }
  for (const pathname of ['/media', '/media/images', '/admin/media/images', '/admin/settings/general', '/admin/chats/chat_123', '/admin/analytics', '/admin/analytics/overview', '/admin/analytics/finance', '/admin/analytics/health', '/admin/analytics/security', '/admin/pages', '/admin/preferences', '/admin/subscribers']) {
    assert.equal(isStudioShellAdminPath(pathname), true, `Studio shell: ${pathname}`);
  }
  for (const pathname of ['/admin/products', '/admin/orders']) {
    assert.equal(isStudioShellAdminPath(pathname), false, `packaged Ecommerce document: ${pathname}`);
  }
});

test('legacy Content kind redirects remain inside the canonical Media Library', () => {
  assert.equal(resolveLegacyContentMediaPath('/admin/content', new URLSearchParams('kind=images')), '/media/images');
  assert.equal(resolveLegacyContentMediaPath('/admin/content', new URLSearchParams('kind=videos')), '/media/videos');
  assert.equal(resolveLegacyContentMediaPath('/admin/content', new URLSearchParams()), '/media');
});

test('retired Structure bookmarks resolve to existing destinations without a Structure mount', () => {
  assert.equal(resolveRetiredStructurePath('/admin/structure', new URLSearchParams('scope=website&site_id=site_a')), '/admin/preferences?site_id=site_a');
  assert.equal(resolveRetiredStructurePath('/structure', new URLSearchParams('scope=platform')), '/admin/settings/themes?view=navigation');
  assert.equal(resolveRetiredStructurePath('/admin/structure/', new URLSearchParams('site_slug=store-a')), '/admin/preferences?site_slug=store-a');
  assert.equal(resolveRetiredStructurePath('/admin/structure', new URLSearchParams('site_id=https://example.test')), '/admin/preferences');
  assert.equal(resolveRetiredStructurePath('/admin/preferences', new URLSearchParams()), null);
  assert.equal(isStudioShellAdminPath('/admin/structure'), false);
  assert.equal(STUDIO_ADMIN_PRERENDERED_ROUTES.includes('/admin/structure'), false);
});

test('Subscribers opens the Studio audience page and retains its legacy alias', () => {
  assert.equal(canonicalStudioPath('/subscribers'), '/admin/subscribers');
  assert.equal(isStudioShellAdminPath('/admin/subscribers'), true);
  assert.equal(canonicalStudioPath('/admin/subscribers'), null);
});

test('retired Sites pages are unmounted, not redirected; site editors stay put', () => {
  for (const path of ['/sites', '/sites/', '/admin/sites', '/admin/sites/']) {
    assert.equal(isStudioAdminPath(path), false, path);
    assert.equal(isStudioShellAdminPath(path), false, path);
    assert.equal(canonicalStudioPath(path), null, path);
  }
  assert.equal(isStudioAdminPath('/admin/sites/site_a/themes/theme_a/editor/home'), true);
  assert.equal(isStudioShellAdminPath('/admin/sites/site_a/themes/theme_a/editor/home'), false);
});

test('Build and legacy Operations are exact Studio routes, not Ecommerce documents', () => {
  for (const pathname of ['/admin/build', '/admin/operations']) {
    assert.equal(isStudioAdminPath(pathname), true);
    assert.equal(isStudioShellAdminPath(pathname), true);
    assert.equal(canonicalStudioPath(pathname + '/'), pathname);
  }
  assert.equal(isStudioAdminPath('/admin/build/fake'), false);
  assert.equal(isStudioShellAdminPath('/admin/analytics/health'), true);
});
