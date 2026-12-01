#!/usr/bin/env node
// Snapshots the app's studio_templates registry rows (plus payloads and covers) into
// src/templates.generated.json so the standalone app works offline. Hosted installs
// keep using the live catalog API; this file is only the fallback.
//   node scripts/generate-templates.mjs --db <d1-database-name> [--app design-canvas]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const arg = (name, fallback) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const db = arg('db'); const app = arg('app', 'design-canvas');
if (!db) { console.error('usage: generate-templates.mjs --db <d1-database-name> [--app <app-id>]'); process.exit(2); }
const wrangler = (args, opts = {}) => execFileSync('npx', ['--no-install', 'wrangler', ...args], { encoding: opts.binary ? 'buffer' : 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
const sql = (command) => JSON.parse(wrangler(['d1', 'execute', db, '--remote', '--json', '--command', command]))[0].results;

const rows = sql(`SELECT id, resource_kind, category, title, description, specs_json, payload_bucket_id, payload_r2_key, preview_bucket_id, preview_r2_key, renderer_key, sort_order FROM studio_templates WHERE (app_id='${app.replace(/'/g, '')}' OR compatible_apps_json LIKE '%${app.replace(/[^a-z0-9_-]/gi, '')}%') AND status='active' ORDER BY resource_kind, sort_order`);
const buckets = Object.fromEntries(sql('SELECT id, bucket_name FROM r2_buckets').map(b => [b.id, b.bucket_name]));
const fetchObject = (bucketId, key) => wrangler(['r2', 'object', 'get', `${buckets[bucketId]}/${key}`, '--remote', '--pipe'], { binary: true });
const mime = (key) => key.endsWith('.svg') ? 'image/svg+xml' : key.endsWith('.png') ? 'image/png' : key.endsWith('.webp') ? 'image/webp' : 'image/jpeg';

const payloads = {}, previews = {};
for (const row of rows) {
  if (row.payload_r2_key && !(row.payload_r2_key in payloads)) {
    try { payloads[row.payload_r2_key] = JSON.parse(fetchObject(row.payload_bucket_id, row.payload_r2_key).toString('utf8')); } catch (e) { console.error('payload skipped', row.payload_r2_key); }
  }
  if (row.preview_r2_key && !(row.preview_r2_key in previews)) {
    try { previews[row.preview_r2_key] = `data:${mime(row.preview_r2_key)};base64,` + fetchObject(row.preview_bucket_id, row.preview_r2_key).toString('base64'); } catch (e) { console.error('preview skipped', row.preview_r2_key); }
  }
}
const items = rows.map(r => ({
  id: r.id, kind: r.resource_kind, category: r.category, title: r.title, description: r.description || '',
  specs: (() => { try { return JSON.parse(r.specs_json || '{}'); } catch { return {}; } })(),
  renderer: r.renderer_key || null, sortOrder: Number(r.sort_order || 0),
  payloadKey: r.payload_r2_key in payloads ? r.payload_r2_key : null,
  previewKey: r.preview_r2_key in previews ? r.preview_r2_key : null,
}));
const out = resolve(dirname(fileURLToPath(import.meta.url)), '../frontend/src/templates.generated.json');
writeFileSync(out, JSON.stringify({ schema: 'agentsam.studio-templates-snapshot.v1', app, items, payloads, previews }));
console.log(`${items.length} templates, ${Object.keys(payloads).length} payloads, ${Object.keys(previews).length} covers -> ${out}`);
