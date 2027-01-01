import { mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const output = resolve(here, 'build');
const unpacked = join(output, 'unpacked');
await rm(output, { recursive: true, force: true });
await mkdir(unpacked, { recursive: true });
const manifest = JSON.parse(await readFile(join(here, 'manifest.json'), 'utf8'));
const app = JSON.parse(await readFile(join(here, '../agentsam.app.json'), 'utf8'));
const production = app.hosts.filter(h => h.role === 'production');
if (production.length !== 1 || new URL(production[0].origin).protocol !== 'https:') throw new Error('ambiguous production host');
await build({entryPoints: ['popup','sidepanel','background'].map(name => join(here, 'src', name + '.ts')), bundle: true, platform: 'browser', format: 'iife', outdir: unpacked, define: {__AGENTSAM_SERVER_ORIGIN__: JSON.stringify(production[0].origin)}});
for (const file of ['popup.html','popup.css','sidepanel.html','sidepanel.css']) await copyFile(join(here, file), join(unpacked, file));
const icons = join(root, 'packages/agentsam-desktop-shell/src-tauri/icons');
await mkdir(join(unpacked, 'icons'));
for (const size of [16, 32, 48, 128]) {
  // Official icon master; resize with the native image tool on the supported Mac build host.
  const target = join(unpacked, 'icons', size + '.png');
  execFileSync('sips', ['-z', String(size), String(size), join(icons, 'icon-1024-master.png'), '--out', target], {stdio:'ignore'});
}
manifest.host_permissions = [production[0].origin + '/*'];
delete manifest.action.default_popup;
manifest.icons = Object.fromEntries([16,32,48,128].map(size => [size, 'icons/' + size + '.png']));
manifest.action.default_icon = manifest.icons;
await writeFile(join(unpacked, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
execFileSync('zip', ['-q','-r',join(output,'agentsam-tab-handoff-dev.zip'),'.'], { cwd:unpacked });
console.log('Developer handoff package only:', join(output,'agentsam-tab-handoff-dev.zip'));
