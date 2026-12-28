/**
 * One Mac app: the native AgentSam.app. The web must not offer a second one,
 * and `/download/mac` is the stable link to the newest published .dmg.
 */
export const PWA_MANIFEST_PATH = '/__agentsam/pwa/manifest.webmanifest';
export const MAC_DOWNLOAD_PATH = '/download/mac';
const RELEASES_API = 'https://api.github.com/repos/SamPrimeaux/agentsam-sdk/releases?per_page=50';
const RELEASES_PAGE = 'https://github.com/SamPrimeaux/agentsam-sdk/releases';

/** Chromium on macOS. iPad/iPhone browsers never send "Chrome/" with "Macintosh". */
export function isMacChromium(userAgent) {
  const ua = String(userAgent || '');
  return ua.includes('Macintosh') && ua.includes('Chrome/');
}

/** On Mac Chromium, serve display=browser so no web-app install is promoted. */
export async function serveWebManifest(request, env) {
  const asset = await env.ASSETS.fetch(request);
  if (!asset.ok) return asset;
  const headers = new Headers(asset.headers);
  headers.set('vary', 'user-agent');
  headers.set('cache-control', 'private, no-cache');
  if (!isMacChromium(request.headers.get('user-agent'))) {
    return new Response(asset.body, { status: asset.status, headers });
  }
  const manifest = await asset.json();
  headers.delete('etag');
  headers.delete('content-length');
  return new Response(JSON.stringify({ ...manifest, display: 'browser' }, null, 2), { headers });
}

/** Newest stable Local Studio release that carries a .dmg. */
export function latestDmgUrl(releases) {
  for (const release of Array.isArray(releases) ? releases : []) {
    if (release.draft || release.prerelease || !String(release.tag_name).startsWith('local-studio-v')) continue;
    const dmg = (release.assets || []).find((asset) => String(asset.name).endsWith('.dmg'));
    if (dmg) return dmg.browser_download_url;
  }
  return null;
}

export async function redirectToMacDownload(fetchImpl = fetch) {
  let url = null;
  try {
    const response = await fetchImpl(RELEASES_API, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'agentsam-download' },
      cf: { cacheTtl: 300, cacheEverything: true },
    });
    if (response.ok) url = latestDmgUrl(await response.json());
  } catch {
    /* GitHub unreachable: fall through to the releases page */
  }
  return new Response(null, { status: 302, headers: { location: url || RELEASES_PAGE, 'cache-control': 'no-store' } });
}
