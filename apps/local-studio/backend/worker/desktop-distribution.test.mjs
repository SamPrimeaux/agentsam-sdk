import assert from 'node:assert/strict';
import test from 'node:test';
import { latestDmgUrl, redirectToMacDownload, serveWebManifest } from './desktop-distribution.js';

const env = { ASSETS: { fetch: async () => Response.json({ name: 'AgentSam', display: 'standalone' }) } };
const manifestFor = async (ua) => (await serveWebManifest(new Request('https://x.test/m', { headers: { 'user-agent': ua } }), env)).json();

test('only Mac Chromium stops being offered a web app', async () => {
  assert.equal((await manifestFor('Mozilla/5.0 (Macintosh) Chrome/140.0 Safari/537.36')).display, 'browser');
  assert.equal((await manifestFor('Mozilla/5.0 (iPhone) CriOS/140.0 Safari/604.1')).display, 'standalone');
  assert.equal((await manifestFor('Mozilla/5.0 (Macintosh) Version/19.0 Safari/605.1')).display, 'standalone');
  assert.equal((await manifestFor('Mozilla/5.0 (Windows NT 10.0) Chrome/140.0')).display, 'standalone');
});

test('download resolves the newest stable dmg, else the releases page', async () => {
  const releases = [
    { tag_name: 'local-studio-v3-rc.1', prerelease: true, assets: [{ name: 'a.dmg', browser_download_url: 'rc' }] },
    { tag_name: 'local-studio-v2', assets: [{ name: 'a.app.tar.gz', browser_download_url: 'tar' }] },
    { tag_name: 'local-studio-v1', assets: [{ name: 'a.dmg', browser_download_url: 'https://x.test/a.dmg' }] },
  ];
  assert.equal(latestDmgUrl(releases), 'https://x.test/a.dmg');
  const hit = await redirectToMacDownload(async () => Response.json(releases));
  assert.equal(hit.headers.get('location'), 'https://x.test/a.dmg');
  const miss = await redirectToMacDownload(async () => { throw new Error('offline'); });
  assert.match(miss.headers.get('location'), /\/releases$/);
});
