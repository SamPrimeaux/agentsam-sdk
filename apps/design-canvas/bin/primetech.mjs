#!/usr/bin/env node
// PrimeTech CLI. `primetech start` serves the app and its document API; `doctor` verifies an install.
import { stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { resolveConfig } from '../backend/config.mjs';
import { createPrimeTech } from '../backend/server.mjs';

const [command = 'start', ...rest] = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[++i];
  else positional.push(rest[i]);
}
const overrides = { host: flags.host, data: flags.data, port: flags.port !== undefined ? Number(flags.port) : positional[0] ? Number(positional[0]) : undefined };
const usage = 'Usage: primetech [start|preview|doctor|info] [--port 4178] [--host 127.0.0.1] [--data .primetech/data]';

if (command === 'info') {
  const config = resolveConfig(overrides);
  console.log(JSON.stringify({ id: 'design-canvas', name: config.name, version: config.version, frontend: config.staticDir, data: config.dataDir, api: config.apiBase, surfaces: ['web', 'side-stage'], auth: 'host-controlled' }, null, 2));
  process.exit(0);
}
if (command === 'doctor') {
  const config = resolveConfig(overrides);
  try {
    await stat(resolve(config.staticDir, 'index.html'));
    await stat(resolve(config.staticDir, 'sources/manifest.json'));
    await stat(resolve(config.staticDir, 'brand/primetech/icons/p-prime-spectrum-tile.svg'));
    const app = createPrimeTech(config);
    await app.store.ready();
    console.log('ready: frontend built, brand assets present, storage writable at ' + config.dataDir);
    process.exit(0);
  } catch (error) {
    console.error('not ready: ' + (error.code === 'ENOENT' ? 'built frontend or brand assets missing (run npm run build)' : error.message));
    process.exit(1);
  }
}
if (command !== 'start' && command !== 'preview') { console.error(usage); process.exit(2); }

const app = createPrimeTech(resolveConfig(overrides));
const server = await app.listen();
console.log('PrimeTech: http://' + app.config.host + ':' + app.config.port + '/  (documents: ' + app.config.dataDir + ')');
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
