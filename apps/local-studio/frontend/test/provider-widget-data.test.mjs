import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  loadProviderWidgetConnections,
  loadProviderWidgetData,
} from '../src/lib/widgets/provider-widget-data.ts';

function response(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

test('Cloudflare Resources uses the existing OAuth resource route and returns only safe inventory', async () => {
  const calls = [];
  const result = await loadProviderWidgetData('cloudflare-resources', {}, async (url, init) => {
    calls.push({ url: String(url), init });
    return response({
      ok: true, status: 'connected', checked_at: '2026-11-25T12:00:00Z',
      account: { id: 'cf-account-id' },
      r2: { status: 'connected', count: 2, buckets: [{ name: 'brand-assets', location: 'WNAM' }, { name: 'theme-store', location: 'ENAM' }] },
      images: { status: 'connected', count: 8 }, stream: { status: 'empty', count: 0 },
    });
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.provider, 'cloudflare');
  assert.equal(result.data.r2.count, 2);
  assert.equal(result.data.r2.buckets[0].name, 'brand-assets');
  assert.equal(result.data.images.count, 8);
  assert.match(calls[0].url, /^\/api\/connections\/cloudflare\/resources/);
  assert.match(calls[0].url, /per_page=200/);
  assert.equal(calls[0].init.credentials, 'same-origin');
  assert.equal(JSON.stringify(result).includes('access_token'), false);
});

test('Cloudflare account selection and permission failures are not presented as an empty inventory', async () => {
  const selection = await loadProviderWidgetData('cloudflare-resources', {}, async () =>
    response({ ok: false, status: 'error', error: 'cloudflare_account_selection_required' }, 502));
  assert.equal(selection.status, 'not_connected');
  assert.match(selection.message, /Choose a Cloudflare account/);

  const missingScope = await loadProviderWidgetData('cloudflare-resources', {}, async () =>
    response({ ok: true, status: 'needs_scope', r2: { status: 'needs_scope' }, images: {}, stream: {} }));
  assert.equal(missingScope.status, 'error');

  const partial = await loadProviderWidgetData('cloudflare-resources', {}, async () =>
    response({ ok: true, status: 'partial', r2: { status: 'connected', count: 1, buckets: [{ name: 'artifacts' }] }, images: { status: 'needs_scope' }, stream: { status: 'empty', count: 0 } }));
  assert.equal(partial.status, 'ready');
  assert.match(partial.message, /additional Cloudflare permissions/);
  assert.equal(partial.data.images.count, undefined);
});

test('Cloudflare account choices expose only IDs and labels and preserve the preferred account', async () => {
  const result = await loadProviderWidgetConnections('cloudflare', async () => response({
    ok: true,
    accounts: [
      { connection_id: 'cf-one', account_label: 'InnerAnimalMedia', preferred: true, scopes: ['secret-scope-list'] },
      { connection_id: 'cf-two', account_label: 'Personal Cloudflare', preferred: false },
    ],
  }));
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.connections, [
    { id: 'cf-one', label: 'InnerAnimalMedia', preferred: true },
    { id: 'cf-two', label: 'Personal Cloudflare', preferred: false },
  ]);
  assert.equal(JSON.stringify(result).includes('secret-scope-list'), false);
});

test('GitHub Activity reads the authenticated connection and repository endpoint', async () => {
  const calls = [];
  const result = await loadProviderWidgetData('github-activity', {}, async (url) => {
    calls.push(String(url));
    if (String(url).includes('/status')) return response({ ok: true, connections: [{ id: 'github:sam', accountLabel: 'Sam GitHub', accountIdentifier: 'sam' }] });
    return response({ ok: true, repositories: [{ id: 1, fullName: 'sam/platform', private: true, defaultBranch: 'main', updatedAt: '2026-11-25T11:00:00Z', htmlUrl: 'https://github.com/sam/platform' }], hasMore: false });
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.accountLabel, 'Sam GitHub');
  assert.equal(result.data.repositories[0].fullName, 'sam/platform');
  assert.equal(calls.length, 2);
  assert.match(calls[1], /connection_id=github%3Asam/);
  assert.equal(JSON.stringify(result).includes('access_token'), false);
});

test('GitHub requires an explicit account choice when several connections are present', async () => {
  const calls = [];
  const connections = [
    { id: 'github:first', accountLabel: 'First GitHub' },
    { id: 'github:second', accountLabel: 'Second GitHub' },
  ];
  const unselected = await loadProviderWidgetData('github-activity', {}, async url => {
    calls.push(String(url));
    return response({ ok: true, connections });
  });
  assert.equal(unselected.status, 'not_connected');
  assert.match(unselected.message, /widget settings/);
  assert.equal(calls.length, 1);

  const selected = await loadProviderWidgetData('github-activity', { connectionId: 'github:second' }, async url => {
    calls.push(String(url));
    if (String(url).includes('/status')) return response({ ok: true, connections });
    return response({ ok: true, repositories: [{ id: 2, fullName: 'second/project', htmlUrl: 'https://github.com/second/project' }] });
  });
  assert.equal(selected.status, 'ready');
  assert.equal(selected.accountLabel, 'Second GitHub');
  assert.match(calls.at(-1), /connection_id=github%3Asecond/);
});

test('Google Drive Recent Files reads through the existing account media endpoint', async () => {
  const calls = [];
  const result = await loadProviderWidgetData('google-drive-recent', {}, async (url) => {
    calls.push(String(url));
    if (String(url).includes('/status')) return response({ ok: true, connections: [{ id: 'google_drive:sam@example.com', accountLabel: 'Sam Drive' }] });
    return response({ ok: true, account: { label: 'Sam Drive' }, assets: [{ id: 'file-1', filename: 'Brand guide.pdf', content_type: 'application/pdf', updated_at: '2026-11-25T09:00:00Z', meta: { web_view_url: 'https://drive.google.com/file/d/file-1/view' } }] });
  });
  assert.equal(result.status, 'ready');
  assert.equal(result.provider, 'google_drive');
  assert.equal(result.data.files[0].name, 'Brand guide.pdf');
  assert.match(calls[1], /^\/api\/admin\/media\?source=drive/);
  assert.match(calls[1], /page_size=6/);
  assert.equal(JSON.stringify(result).includes('access_token'), false);
});

test('Google Drive account choices are explicit when multiple identities are connected', async () => {
  const connections = [
    { id: 'google_drive:first@example.com', accountLabel: 'First Drive' },
    { id: 'google_drive:second@example.com', accountLabel: 'Second Drive' },
  ];
  const unselected = await loadProviderWidgetData('google-drive-recent', {}, async () =>
    response({ ok: true, connections }));
  assert.equal(unselected.status, 'not_connected');
  assert.match(unselected.message, /widget settings/);

  const selected = await loadProviderWidgetData('google-drive-recent', { connectionId: 'google_drive:second@example.com' }, async url => {
    if (String(url).includes('/status')) return response({ ok: true, connections });
    assert.match(String(url), /connection_id=google_drive%3Asecond%40example.com/);
    return response({ ok: true, items: [] });
  });
  assert.equal(selected.status, 'ready');
  assert.equal(selected.accountLabel, 'Second Drive');
});

test('provider connection listing handles disconnected and unavailable states', async () => {
  const empty = await loadProviderWidgetConnections('github', async () => response({ ok: true, connections: [] }));
  assert.equal(empty.status, 'not_connected');
  assert.deepEqual(empty.connections, []);

  const failed = await loadProviderWidgetConnections('google_drive', async () => response({ ok: false }, 503));
  assert.equal(failed.status, 'error');
  assert.equal(failed.connections.length, 0);
});

test('provider widget data never falls back to fixture data or exposes raw provider errors', async () => {
  const result = await loadProviderWidgetData('github-activity', {}, async () => { throw new Error('token=secret'); });
  assert.equal(result.status, 'error');
  assert.equal(result.source, 'live');
  assert.equal(JSON.stringify(result).includes('secret'), false);
});

test('New Tab provider loading is restricted to ProviderWidget renderers so Queue Depth keeps its own host data path', async () => {
  const source = await readFile(new URL('../src/components/workbench/new-tab-widgets.tsx', import.meta.url), 'utf8');
  assert.match(source, /widget\.componentKey === 'ProviderWidget' && Boolean\(widget\.requiredProvider\)/);
  assert.match(source, /widget\.componentKey === 'ProviderWidget' && widget\.requiredProvider/);
});

test('provider widget links enforce HTTPS and exact provider hosts', async () => {
  const source = await readFile(new URL('../../../../packages/agentsam-workbench/src/widgets/ProviderWidgets.tsx', import.meta.url), 'utf8');
  assert.match(source, /url\.protocol === 'https:'/);
  assert.match(source, /url\.hostname === 'github\.com'/);
  assert.match(source, /\['drive\.google\.com', 'docs\.google\.com'\]\.includes\(url\.hostname\)/);
  assert.match(source, /!url\.username && !url\.password && !url\.port/);
});
