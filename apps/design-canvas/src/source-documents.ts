// Design source documents are static files next to the app (dist/sources/<family>/<file>).
// They are fetched when a design is first needed and cached, instead of being
// inlined into app.js. Only keys that the packaged manifest lists can be loaded.
import manifest from '../public/sources/manifest.json';

type ManifestBoard = { family: string; filename: string };

/** Every packaged document key, "family/filename". Small: names only, no bodies. */
export const packagedSourceKeys: string[] = (manifest.boards as ManifestBoard[]).map((board) => board.family + '/' + board.filename);
const packaged = new Set(packagedSourceKeys);
const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string | undefined>>();

export const isPackagedSource = (key: string): boolean => packaged.has(key);

/** The document if it has already been loaded, otherwise undefined. */
export const cachedSourceDocument = (key: string): string | undefined => cache.get(key);

export const sourceDocumentUrl = (base: string, key: string): string =>
  base.replace(/\/$/, '') + '/' + key.split('/').map(encodeURIComponent).join('/');

/** Fetch one packaged document once; a failed load is retried on the next call. */
export function loadSourceDocument(base: string, key: string, fetcher: typeof fetch = fetch): Promise<string | undefined> {
  if (!packaged.has(key)) return Promise.resolve(undefined);
  const hit = cache.get(key);
  if (hit !== undefined) return Promise.resolve(hit);
  const pending = inflight.get(key);
  if (pending) return pending;
  const request = fetcher(sourceDocumentUrl(base, key))
    .then((response) => (response.ok ? response.text() : undefined))
    .then((body) => { if (body !== undefined) cache.set(key, body); return body; })
    .catch(() => undefined)
    .finally(() => { inflight.delete(key); });
  inflight.set(key, request);
  return request;
}
