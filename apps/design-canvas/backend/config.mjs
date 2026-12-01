// One config source: the `backend` block of agentsam.app.json. No environment-variable overrides;
// the CLI may override host/port/data per run with explicit flags.
import { readFileSync } from 'node:fs';
import { resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';

export const appRoot = resolve(fileURLToPath(new URL('../', import.meta.url)));

export function readManifest() {
  return JSON.parse(readFileSync(resolve(appRoot, 'agentsam.app.json'), 'utf8'));
}

/**
 * @param {{ host?: string, port?: number, data?: string, static?: string }} overrides
 * `data` is resolved against the working directory so an npm-installed copy keeps its documents in the
 * project that runs it, never inside node_modules.
 */
export function resolveConfig(overrides = {}, cwd = process.cwd()) {
  const manifest = readManifest();
  const block = manifest.backend || {};
  const storage = block.storage || {};
  const rel = overrides.data || storage.dir || '.primetech/data';
  const port = Number(overrides.port ?? block.port ?? 4178);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid port: ' + port);
  return {
    name: manifest.name,
    version: manifest.version,
    host: overrides.host || block.host || '127.0.0.1',
    port,
    apiBase: block.api || '/api/work/canvases',
    dataDir: isAbsolute(rel) ? rel : resolve(cwd, rel),
    staticDir: resolve(appRoot, overrides.static || block.static || 'frontend/dist'),
    maxBodyBytes: Number(block.maxBodyBytes || 25 * 1024 * 1024),
  };
}
