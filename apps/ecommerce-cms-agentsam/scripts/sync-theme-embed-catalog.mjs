#!/usr/bin/env node
// Generated public UI catalog of installable storefront embed templates.
// Installation persists through /api/admin/cms/pages/:slug/catalog-resources
// into cms_page_sections + cms_section_blocks — not a parallel registry.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// In the monorepo, source manifests are authoritative even when node_modules
// contains an older published package. Packaged deployments fall back to the
// installed @inneranimalmedia/agentsam-embeds manifest.
const sourceEmbedPack = resolve(app, '../../packages/agentsam-embeds/agentsam.embeds.json');
const embedPack = existsSync(sourceEmbedPack)
  ? sourceEmbedPack
  : createRequire(import.meta.url).resolve('@inneranimalmedia/agentsam-embeds/manifest');
const manifests = [
  resolve(app, 'agentsam.app.json'),
  resolve(app, 'apps/resend/agentsam.package.json'),
  embedPack,
];
const apps = [];
for (const file of manifests) {
  const manifest = JSON.parse(await readFile(file, 'utf8'));
  for (const embed of manifest.storefront_embeds || []) {
    if (!Array.isArray(embed.surfaces) || !embed.surfaces.includes('storefront_embed')) continue;
    if (!embed.key || apps.some(entry => entry.key === embed.key)) throw Error('Duplicate or invalid embed: ' + embed.key);
    apps.push({
      key: embed.key, name: embed.name, icon: embed.icon, tagline: embed.tagline,
      category: embed.category, provider: manifest.name || manifest.id || 'core',
      default_config: embed.default_config,
      ...(embed.registry_required ? { registry_required: true } : {}),
      surfaces: embed.surfaces,
      ...(embed.editor_fields ? { editor_fields: embed.editor_fields } : {}),
    });
  }
}
const target = resolve(app, 'frontend/static/theme-editor/embed-catalog.json');
const output = JSON.stringify({ schema:'agentsam.theme-embed-ui-catalog.v1', source:'package-manifests',
  preview_only:false, installable:true, apps }, null, 2) + '\n';
if (process.argv.includes('--check')) {
  if ((await readFile(target, 'utf8')) !== output) {
    console.error('Theme embed UI catalog out of sync with packaged manifests');
    process.exitCode = 1;
  } else console.log('Theme embed catalog matches source manifests (' + apps.length + ')');

} else {
  await mkdir(dirname(target), { recursive:true });
  await writeFile(target, output);
  console.log('Generated ' + apps.length + ' manifest-backed Theme Studio embed UI entries');
}
