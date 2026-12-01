// PrimeTech backend: serves the built frontend and the document API from one process.
// Standalone: `primetech start`. Shared/installed: mount `handle` inside any Node host, or point the
// frontend at a host that implements the same /api/work/canvases contract.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { createStore, StoreError } from './store.mjs';
import { resolveConfig } from './config.mjs';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.ico': 'image/x-icon', '.avif': 'image/avif', '.webp': 'image/webp', '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.woff2': 'font/woff2', '.woff': 'font/woff', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.map': 'application/json',
};
const SECURITY = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'same-origin' };

export function createPrimeTech(config = resolveConfig()) {
  const store = createStore(config.dataDir);
  const send = (res, status, body, headers = {}) => {
    const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    res.writeHead(status, { ...SECURITY, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    res.end(payload);
  };
  const readJson = (req) => new Promise((resolveBody, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (chunk) => { size += chunk.length; if (size > config.maxBodyBytes) { reject(new StoreError(413, 'Document is too large')); req.destroy(); } else chunks.push(chunk); });
    req.on('end', () => { try { resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')); } catch { reject(new StoreError(400, 'Body must be valid JSON')); } });
    req.on('error', reject);
  });
  const etag = (canvas) => ({ etag: '"' + canvas.contentHash + '"' });

  async function api(req, res, url) {
    if (url.pathname === '/api/primetech/health') {
      return send(res, 200, { ok: true, name: config.name, version: config.version, storage: 'file', api: config.apiBase });
    }
    if (!url.pathname.startsWith(config.apiBase)) return send(res, 404, { ok: false, error: 'Not found' });
    const rest = url.pathname.slice(config.apiBase.length).replace(/^\/+|\/+$/g, '');
    const id = rest ? decodeURIComponent(rest) : '';
    const ifMatch = req.headers['if-match'];
    if (!id && req.method === 'GET') return send(res, 200, { ok: true, canvases: await store.list() });
    if (!id && req.method === 'POST') {
      const body = await readJson(req);
      const canvas = await store.create(String(body.id || ''), body.document);
      return send(res, 201, { ok: true, canvas }, etag(canvas));
    }
    if (id && req.method === 'GET') { const found = await store.get(id); return send(res, 200, { ok: true, ...found }, etag(found.canvas)); }
    if (id && req.method === 'PUT') { const body = await readJson(req); const canvas = await store.update(id, body.document, ifMatch); return send(res, 200, { ok: true, canvas }, etag(canvas)); }
    if (id && req.method === 'DELETE') { await store.archive(id, ifMatch); return send(res, 200, { ok: true }); }
    return send(res, 405, { ok: false, error: 'Method not allowed' }, { allow: 'GET, POST, PUT, DELETE' });
  }

  async function serveStatic(req, res, url) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed', { 'content-type': 'text/plain' });
    const pathname = decodeURIComponent(url.pathname);
    let target = resolve(config.staticDir, '.' + pathname);
    if (!(target === config.staticDir || target.startsWith(config.staticDir + sep))) return send(res, 403, 'Forbidden', { 'content-type': 'text/plain' });
    let info = await stat(target).catch(() => null);
    if (info?.isDirectory()) { target = resolve(target, 'index.html'); info = await stat(target).catch(() => null); }
    if (!info?.isFile()) {
      // Single-page app: any extensionless path falls back to the shell; missing assets stay 404.
      if (extname(pathname)) return send(res, 404, 'Not found', { 'content-type': 'text/plain' });
      target = resolve(config.staticDir, 'index.html');
    }
    const body = await readFile(target);
    res.writeHead(200, { ...SECURITY, 'content-type': TYPES[extname(target)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  async function handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://localhost');
      if (url.pathname.startsWith('/api/')) return await api(req, res, url);
      return await serveStatic(req, res, url);
    } catch (error) {
      const status = error instanceof StoreError ? error.status : 500;
      if (status === 500) console.error('[primetech]', error);
      if (!res.headersSent) send(res, status, { ok: false, error: status === 500 ? 'Internal error' : error.message });
    }
  }

  return {
    config, store, handle,
    async listen() {
      await store.ready();
      const server = createServer(handle);
      await new Promise((ok, fail) => { server.once('error', fail); server.listen(config.port, config.host, ok); });
      return server;
    },
  };
}
